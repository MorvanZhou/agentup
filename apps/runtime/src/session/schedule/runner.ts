import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import type { AgentSessionEvent, SessionManager } from "@earendil-works/pi-coding-agent";

import type { ModelConfig } from "../../config/load.js";
import {
  loadModelConfigFromRef,
  tryEnabledModelRef,
  type ModelRef,
} from "../../config/provider/index.js";
import type { Visit } from "../../package/sync.js";
import { HttpPackageSource } from "../../control/client.js";
import { t, type UiLocale } from "../../i18n/index.js";
import { isLocalAgentId, localAgentVisit } from "../../local/agents/local-agent.js";
import {
  PERSONAL_ASSISTANT_ID,
  personalAssistantVisit,
} from "../../local/assistant/personal-assistant.js";
import { Runtime } from "../../package/sync.js";
import { detectHostEnvironment, spawnArgsForCommand } from "../environment.js";
import { openProfiledSession } from "../core/session-factory.js";
import type { GroupStore } from "../group/store.js";
import { ApprovalBroker } from "../hitl/approval/index.js";
import { killProcessTree } from "../hitl/shell-hang/process-kill.js";
import { compactTurnOptions, maybeCompactApiSession } from "../model/agent-sdk.js";
import { peekVisitModelRef } from "../model/session-model.js";
import { resolveEmptyAssistantError } from "../output-length.js";
import { AskUserBroker } from "../tools/index.js";
import { runExternalSessionTurn } from "../turn/external-turn.js";
import type { PromptSession } from "../turn/types.js";
import { shouldWindowsHideChild } from "../windows-hide.js";
import {
  ScheduleError,
  type ScheduleFileEntry,
  type ScheduleRecord,
} from "./types.js";
import {
  createUnattendedApprovalExtension,
  createUnattendedShellExtension,
} from "./unattended-policy.js";

export type ScheduleRunExecutionInput = {
  schedule: ScheduleRecord;
  visit: Visit;
  model: ModelConfig;
  modelRef: ModelRef;
  runId: string;
  workspaceDir: string;
  sessionDir: string;
  bundledFiles?: ScheduleFileEntry[];
  signal?: AbortSignal;
  locale?: UiLocale;
};

export type ScheduleRunExecutionResult = {
  summary: string;
  error?: string;
  modelRef?: ModelRef | null;
  /** 进程非零退出但已有 stdout：结果要人看，不是框架失败。 */
  needsAttention?: boolean;
};

export type ScheduleVisitResolverDeps = {
  userDataRoot: string;
  backendUrl: string;
  tokens: Map<string, string>;
  groupStore: GroupStore;
};

/**
 * 隔离模型跑的空宿主。目录在 `users/<uid>/task-host`。
 * kind=personal 只为让 userDataRootFromVisit 走对层数；这里没有 .pi，
 * 也不会打开私人助理或任何 Agent 包。
 */
export function platformTaskHostVisit(userDataRoot: string, userId: string): Visit {
  if (!userId || userId === "." || userId === ".." || /[/\\\u0000]/.test(userId)) {
    throw new ScheduleError("请求无效", 400);
  }
  const root = path.join(userDataRoot, "users", userId, "task-host");
  fs.mkdirSync(root, { recursive: true });
  return {
    kind: "personal",
    userId,
    agentId: "task-host",
    root,
    packageVersion: 0,
    packageDigest: "task-host",
    tools: [],
    modelCapabilities: ["tools"],
    projectTrust: "granted",
  };
}

/**
 * 隔离模型跑只接受固定 Provider。跟随会话（inherit）在这里直接失败。
 */
export function resolveScheduleFixedModel(
  deps: { userDataRoot: string },
  schedule: ScheduleRecord,
  locale: UiLocale = "zh",
): { ref: ModelRef; config: ModelConfig } {
  const model = schedule.model;
  if (model.mode !== "fixed" || !model.ref.templateId?.trim() || !model.ref.modelId?.trim()) {
    throw new ScheduleError(t("schedule.fixedProviderRequired", locale), 400);
  }
  const resolvedRef = tryEnabledModelRef(deps.userDataRoot, model.ref);
  if (!resolvedRef) {
    throw new ScheduleError(t("schedule.modelUnavailable", locale), 400);
  }
  return { ref: resolvedRef, config: loadModelConfigFromRef(deps.userDataRoot, resolvedRef) };
}

/**
 * 手动投递到 Agent 会话时，用展示挂靠里的 Agent 打开 Visit。
 * 没有 Agent 挂靠则用私人助理。群挂靠不挑选群成员当执行者。
 */
export async function resolveScheduleExecutorVisit(
  deps: ScheduleVisitResolverDeps,
  schedule: ScheduleRecord,
  locale: UiLocale = "zh",
): Promise<Visit> {
  const agentSurface = schedule.linkedSurfaces.find((surface) => surface.type === "agent");
  const agentId = agentSurface?.type === "agent" ? agentSurface.agentId : PERSONAL_ASSISTANT_ID;

  if (agentId === PERSONAL_ASSISTANT_ID) {
    return personalAssistantVisit(deps.userDataRoot, schedule.userId);
  }
  if (isLocalAgentId(agentId)) {
    try {
      return localAgentVisit(deps.userDataRoot, schedule.userId, agentId);
    } catch {
      throw new ScheduleError(t("schedule.agentUnavailable", locale), 400);
    }
  }
  const token = deps.tokens.get(schedule.userId);
  if (token) {
    try {
      return await new Runtime(
        new HttpPackageSource(deps.backendUrl, token),
        deps.userDataRoot,
      ).sync(schedule.userId, agentId);
    } catch {
      const disk = Runtime.openDiskVisit(deps.userDataRoot, schedule.userId, agentId);
      if (disk) return disk;
      throw new ScheduleError(t("schedule.agentUnavailable", locale), 400);
    }
  }
  const disk = Runtime.openDiskVisit(deps.userDataRoot, schedule.userId, agentId);
  if (!disk) {
    throw new ScheduleError(t("schedule.agentUnavailable", locale), 400);
  }
  return disk;
}

/**
 * 解析定时任务本次 run 使用的 `ModelRef` 与 `ModelConfig`（只读，不修改全局 `activeModel` 或日常会话 sidecar）。
 */
export function resolveScheduleModel(
  deps: { userDataRoot: string; groupStore: GroupStore },
  schedule: ScheduleRecord,
  visit: Visit,
  locale: UiLocale = "zh",
): { ref: ModelRef; config: ModelConfig } {
  let resolvedRef: ModelRef | null = null;

  if (schedule.model.mode === "fixed") {
    resolvedRef = tryEnabledModelRef(deps.userDataRoot, schedule.model.ref);
    if (!resolvedRef) {
      throw new ScheduleError(t("schedule.modelUnavailable", locale), 400);
    }
  } else {
    // inherit：宿主壳（通常为私人助理）会话。群展示挂靠仍可读该群统一模型，但不跟某个成员。
    const groupSurface = schedule.linkedSurfaces.find((surface) => surface.type === "group");
    if (groupSurface?.type === "group") {
      try {
        const room = deps.groupStore.get(schedule.userId, groupSurface.groupId, "current");
        if (room.modelMode !== "perAgent" && room.model) {
          resolvedRef = tryEnabledModelRef(deps.userDataRoot, room.model);
        }
      } catch {
        /* ignore */
      }
    }
    if (!resolvedRef) {
      resolvedRef = peekVisitModelRef(deps.userDataRoot, path.join(visit.root, "sessions"));
    }
  }

  if (!resolvedRef) {
    throw new ScheduleError(t("schedule.noModelConfigured", locale), 400);
  }
  const config = loadModelConfigFromRef(deps.userDataRoot, resolvedRef);
  return { ref: resolvedRef, config };
}

export function formatScheduledPrompt(
  taskTitle: string,
  prompt: string,
  runWorkspaceRoot: string,
  bundledFiles?: readonly ScheduleFileEntry[],
): string {
  const ws = runWorkspaceRoot.replace(/\\/g, "/");
  const lines = [
    `# Scheduled Task: ${taskTitle}`,
    "",
    `Unattended isolated workspace: ${ws}`,
    "- Put intermediate scratch files in `WORK/` and final deliverable files in `ARTIFACT/`.",
    "- Do NOT attempt to ask the user questions or modify directories outside this run workspace.",
    "- Conclude with a concise, structured summary of what was accomplished and any files saved under `ARTIFACT/`.",
  ];
  if (bundledFiles && bundledFiles.length > 0) {
    lines.push(
      "",
      "## Task home files",
      "Dependency files are projected into this run workspace with the same relative paths as task home/. Prefer those relative paths; put deliverables under `ARTIFACT/`.",
      ...bundledFiles.map((f) => `- \`${f.path}\` (${f.size} bytes)`),
    );
  }
  // 旧任务 prompt 可能仍写 ATTACHMENTS/；运行时已投影到工作区根，剥前缀与 home 模式对齐。
  const normalizedPrompt = rewriteLegacyAttachmentsCommand(prompt.trim());
  lines.push("", "## Instructions", normalizedPrompt);
  return lines.join("\n");
}

/**
 * 执行一次独立的无人值守定时任务回合：
 * - 独立全新 Pi session（`sessions/` 在 `runs/<runId>/sessions`）
 * - 独立空白 `runs/<runId>/workspace`（`surface: "task-runner"`，不物化 Agent .pi）
 * - 平台宿主工具；visit 只作空 task-host，不加载挂靠 Agent 包
 * - 无人值守审批闸门（自动放行常规工具、硬拒 computer takeover、禁 projectMount）
 * - 无人值守命令超时（不挂人审 shell-hang、不挂 checkpoint）
 */
export async function executeScheduledRun(
  deps: {
    userDataRoot: string;
    shellIdleMs?: number;
    shellMaxMs?: number;
  },
  input: ScheduleRunExecutionInput,
): Promise<ScheduleRunExecutionResult> {
  const { visit, model, modelRef: ref } = input;

  // 使用临时内存态空 broker（schedule profile 不会写盘到全局 ApprovalBroker）
  const isolatedApprovals = new ApprovalBroker(path.join(input.sessionDir, ".ephemeral-approvals"));
  const isolatedAskUser = new AskUserBroker();

  const hostEnv = detectHostEnvironment();
  const groupSurface = input.schedule.linkedSurfaces.find((surface) => surface.type === "group");
  const opened = await openProfiledSession({
    kind: "schedule",
    visit,
    model,
    approvals: isolatedApprovals,
    askUser: isolatedAskUser,
    scheduleId: input.schedule.id,
    runId: input.runId,
    ...(groupSurface?.type === "group" ? { groupId: groupSurface.groupId } : {}),
    scheduleRun: {
      workspaceDir: input.workspaceDir,
      sessionDir: input.sessionDir,
    },
    approvalExtension: createUnattendedApprovalExtension(),
    shellExtension: createUnattendedShellExtension({
      cwd: input.workspaceDir,
      shellTools: hostEnv.shellTools,
      idleMs: deps.shellIdleMs,
      maxDurationMs: deps.shellMaxMs,
    }),
  });

  const session = opened.result.session;
  const sessionManager = opened.sessionManager;
  const texts: string[] = [];
  const unsubscribe = session.subscribe((event: AgentSessionEvent) => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      const delta = event.assistantMessageEvent.delta;
      if (typeof delta === "string") texts.push(delta);
    }
  });

  const signal = input.signal;
  const onAbort = () => {
    void session.abort().catch(() => undefined);
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    const promptText = formatScheduledPrompt(
      input.schedule.title,
      input.schedule.prompt,
      input.workspaceDir,
      input.bundledFiles,
    );
    const isExternal = Boolean((session as PromptSession).externalQuery);
    const compact = isExternal
      ? compactTurnOptions({
          userDataRoot: deps.userDataRoot,
          prefer: model,
          ...(signal ? { signal } : {}),
        })
      : undefined;

    const externalResult = await runExternalSessionTurn({
      session,
      text: promptText,
      userText: promptText,
      ...(signal ? { signal } : {}),
      write: () => undefined,
      errorPolicy: "propagate",
      model,
      userDataRoot: deps.userDataRoot,
      ...(compact ?? {}),
    });

    if (!externalResult) {
      await maybeCompactApiSession({
        session: session as PromptSession,
        userText: promptText,
        userDataRoot: deps.userDataRoot,
        model,
        ...(signal ? { signal } : {}),
      });
      await session.prompt(promptText, { expandPromptTemplates: false });
    }

    const summary =
      externalResult?.visibleText.trim() ||
      texts.join("").trim() ||
      collectBranchText(sessionManager);

    if (!summary) {
      return {
        summary: "",
        error: resolveEmptyAssistantError(sessionManager),
        modelRef: ref,
      };
    }
    return {
      summary,
      modelRef: ref,
    };
  } catch (err) {
    const message =
      err instanceof Error && err.message ? err.message : "定时任务执行失败";
    const partial = texts.join("").trim() || collectBranchText(sessionManager);
    return {
      summary: partial,
      error: message,
      modelRef: ref,
    };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    unsubscribe();
    session.dispose();
  }
}

function collectBranchText(manager: SessionManager): string {
  const chunks: string[] = [];
  for (const entry of manager.getBranch()) {
    if (entry.type !== "message") continue;
    const message = entry.message as { role?: string; content?: unknown };
    if (message.role !== "assistant") continue;
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part && typeof part === "object" && (part as { type?: string }).type === "text") {
        const text = (part as { text?: unknown }).text;
        if (typeof text === "string" && text.trim()) chunks.push(text.trim());
      }
    }
  }
  return chunks.join("\n\n").trim();
}

export const DEFAULT_SCRIPT_MAX_DURATION_MS = 10 * 60_000;
export const DEFAULT_SCRIPT_MAX_OUTPUT_BYTES = 128 * 1024;

export type ScheduleScriptExecutionInput = {
  schedule: ScheduleRecord;
  runId: string;
  workspaceDir: string;
  /** 任务的常驻源码与运行目录。 */
  homeDir: string;
  bundledFiles?: ScheduleFileEntry[];
  signal?: AbortSignal;
  locale?: UiLocale;
  maxDurationMs?: number;
  maxOutputBytes?: number;
};

/**
 * 纯脚本直跑模式（`executionMode === "script"`）：
 * - 零 LLM 调用、无需配置任何模型供应商
 * - 在任务常驻 `home/` 下直接执行 `schedule.command`
 * - 旧 files/ 任务会在 home 仍为空时投影进来；旧 `ATTACHMENTS/` 命令自动改为 home 相对路径
 * - stdout 直接作为本次 run 的 `summary`，`ARTIFACT/` 产物同样自动收集归档，非 0 退出码或超时计入 `error`
 */
export async function executeScheduledScriptRun(
  input: ScheduleScriptExecutionInput,
): Promise<ScheduleRunExecutionResult> {
  const locale = input.locale ?? "zh";
  const command = (input.schedule.command ?? "").trim();
  if (!command) {
    return {
      summary: "",
      error: t("schedule.commandRequired", locale),
      modelRef: null,
    };
  }
  if (input.signal?.aborted) {
    return {
      summary: "",
      error: t("chat.turnCancelled", locale),
      modelRef: null,
    };
  }

  for (const sub of ["WORK", "ARTIFACT"]) {
    fs.mkdirSync(path.join(input.workspaceDir, sub), { recursive: true });
  }
  fs.mkdirSync(input.homeDir, { recursive: true });
  const homeWasEmpty = isDirectoryEmpty(input.homeDir);
  // 兼容现有脚本的相对 ARTIFACT/ 输出；结束时会投影回本次 run 的产物目录。
  fs.mkdirSync(path.join(input.homeDir, "ARTIFACT"), { recursive: true });
  if (homeWasEmpty && input.bundledFiles?.length) {
    for (const file of input.bundledFiles) {
      const dest = path.resolve(input.homeDir, file.path);
      if (!isInsideDirectory(input.homeDir, dest) || dest === input.homeDir) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(file.fullPath, dest);
    }
  }

  const maxDurationMs = input.maxDurationMs ?? DEFAULT_SCRIPT_MAX_DURATION_MS;
  const maxOutputBytes = input.maxOutputBytes ?? DEFAULT_SCRIPT_MAX_OUTPUT_BYTES;
  const normalizedCommand = rewriteLegacyAttachmentsCommand(command);
  // 脚本 cwd=home/，不会物化 Agent 的 .pi；给用户可读错误而不是 Node MODULE_NOT_FOUND
  if (/(^|[\s"'`])(?:\.\/)?\.pi\//.test(normalizedCommand) || normalizedCommand.includes("/.pi/")) {
    return {
      summary: "",
      modelRef: null,
      error:
        "脚本任务的工作目录是任务 home/，不会加载 Agent 包内的 `.pi/skills`。请把脚本同步进任务 home（对话里用 WORK/<slug>/ + staging_dir），命令改为相对 home 的路径（例如 `node check-weather.mjs`）。",
    };
  }
  const missingEntry = findMissingHomeRelativeEntry(input.homeDir, normalizedCommand);
  if (missingEntry) {
    return {
      summary: "",
      modelRef: null,
      error: `任务 home 中找不到脚本入口：${missingEntry}。请先用 staging_dir 把文件同步进任务后再运行。`,
    };
  }
  const spawnSpec = spawnArgsForCommand(normalizedCommand);

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let stdoutTruncated = false;
  let stderrTruncated = false;

  const appendCapped = (
    chunk: Buffer,
    target: Buffer[],
    currentBytes: number,
  ): { bytes: number; truncated: boolean } => {
    if (currentBytes >= maxOutputBytes) {
      return { bytes: currentBytes, truncated: true };
    }
    const remaining = maxOutputBytes - currentBytes;
    if (chunk.length <= remaining) {
      target.push(chunk);
      return { bytes: currentBytes + chunk.length, truncated: false };
    }
    target.push(chunk.subarray(0, remaining));
    return { bytes: maxOutputBytes, truncated: true };
  };

  return new Promise<ScheduleRunExecutionResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;

    const child = spawn(spawnSpec.file, spawnSpec.args, {
      cwd: input.homeDir,
      detached: process.platform !== "win32",
      env: {
        ...process.env,
        AGENTUP_SCHEDULE_ID: input.schedule.id,
        AGENTUP_RUN_ID: input.runId,
        AGENTUP_WORKSPACE: input.workspaceDir,
        AGENTUP_TASK_HOME: input.homeDir,
      },
      stdio: [spawnSpec.stdinCommand != null ? "pipe" : "ignore", "pipe", "pipe"],
      windowsHide: shouldWindowsHideChild(),
    });

    if (spawnSpec.stdinCommand != null) {
      child.stdin?.on("error", () => {});
      child.stdin?.end(spawnSpec.stdinCommand);
    }

    const formatStream = (chunks: Buffer[], truncated: boolean): string => {
      const body = Buffer.concat(chunks).toString("utf8").trim();
      if (!truncated) return body;
      return body ? `${body}\n\n...[output truncated]` : "...[output truncated]";
    };

    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      if (child.pid) killProcessTree(child.pid);
    }, maxDurationMs);

    const onAbort = () => {
      if (settled) return;
      aborted = true;
      if (child.pid) killProcessTree(child.pid);
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => {
      const res = appendCapped(chunk, stdoutChunks, stdoutBytes);
      stdoutBytes = res.bytes;
      if (res.truncated) stdoutTruncated = true;
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const res = appendCapped(chunk, stderrChunks, stderrBytes);
      stderrBytes = res.bytes;
      if (res.truncated) stderrTruncated = true;
    });

    const finish = (code: number | null, exitSignal: NodeJS.Signals | null, spawnErr?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
      copyScriptArtifactsToRunWorkspace(input.homeDir, input.workspaceDir);

      const stdoutText = formatStream(stdoutChunks, stdoutTruncated);
      const stderrText = formatStream(stderrChunks, stderrTruncated);

      if (aborted) {
        resolve({
          summary: stdoutText,
          error: t("chat.turnCancelled", locale),
          modelRef: null,
        });
        return;
      }
      if (timedOut) {
        resolve({
          summary: stdoutText,
          error: t("schedule.scriptTimedOut", locale),
          modelRef: null,
        });
        return;
      }
      if (spawnErr) {
        resolve({
          summary: stdoutText,
          error: spawnErr.message || "Failed to execute script",
          modelRef: null,
        });
        return;
      }
      if (exitSignal != null || code !== 0) {
        const fallbackErr = exitSignal
          ? `Script terminated by signal (${exitSignal})`
          : locale === "en"
            ? `Script exited with code ${code ?? 1}`
            : `脚本退出码 ${code ?? 1}`;
        // 有标准输出的非零退出要人看；超时、信号、空输出仍算失败
        const needsAttention = exitSignal == null && Boolean(stdoutText);
        resolve({
          summary: stdoutText,
          error: stderrText || fallbackErr,
          modelRef: null,
          ...(needsAttention ? { needsAttention: true } : {}),
        });
        return;
      }

      resolve({
        summary: stdoutText,
        modelRef: null,
      });
    };

    child.once("error", (err) => finish(1, null, err));
    child.once("close", (code, exitSignal) => finish(code, exitSignal));
  });
}

/** 将旧 `ATTACHMENTS/foo` 引用改为 home 内的 `foo`，保留其它命令文本。 */
export function rewriteLegacyAttachmentsCommand(command: string): string {
  return command.replace(/(^|[^A-Za-z0-9_-])(?:\.\/)?ATTACHMENTS\//g, "$1");
}

/** 从 command 里抠出相对路径脚本入口，检查是否已在 home/ 中。 */
function findMissingHomeRelativeEntry(homeDir: string, command: string): string | null {
  const candidates = command.match(
    /(?:^|[\s"'`])(?:\.\/)?((?:[\w.-]+\/)*[\w.-]+\.(?:mjs|js|cjs|py|sh|ts))\b/g,
  );
  if (!candidates) return null;
  for (const raw of candidates) {
    const rel = raw.replace(/^[\s"'`]+/, "").replace(/^\.\//, "");
    if (!rel || rel.startsWith("/") || rel.includes("..")) continue;
    const abs = path.resolve(homeDir, rel);
    if (!isInsideDirectory(homeDir, abs) && abs !== path.resolve(homeDir)) continue;
    if (!fs.existsSync(abs)) return rel;
  }
  return null;
}

function isDirectoryEmpty(dir: string): boolean {
  try {
    return fs.readdirSync(dir).length === 0;
  } catch {
    return true;
  }
}

function isInsideDirectory(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel !== "" && !rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel);
}

function copyScriptArtifactsToRunWorkspace(homeDir: string, workspaceDir: string): void {
  const source = path.join(homeDir, "ARTIFACT");
  const destination = path.join(workspaceDir, "ARTIFACT");
  if (!fs.existsSync(source)) return;
  try {
    fs.cpSync(source, destination, { recursive: true, force: true });
  } catch {
    // 产物投影失败不应覆盖原脚本的退出结果。
  }
}
