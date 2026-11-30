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
import { HttpPackageSource } from "../../control/client.js";
import { t, type UiLocale } from "../../i18n/index.js";
import { isLocalAgentId, localAgentVisit } from "../../local/agents/local-agent.js";
import {
  PERSONAL_ASSISTANT_ID,
  personalAssistantVisit,
} from "../../local/assistant/personal-assistant.js";
import { Runtime, type Visit } from "../../package/sync.js";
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
};

export type ScheduleVisitResolverDeps = {
  userDataRoot: string;
  backendUrl: string;
  tokens: Map<string, string>;
  groupStore: GroupStore;
};

/** 解析定时任务执行方的 Visit（支持私人助理、本地 Agent、已同步/可同步市场 Agent、群成员）。 */
export async function resolveScheduleExecutorVisit(
  deps: ScheduleVisitResolverDeps,
  schedule: ScheduleRecord,
  locale: UiLocale = "zh",
): Promise<Visit> {
  let agentId: string;
  const scope = schedule.scope;
  if (scope.type === "group") {
    let room;
    try {
      room = deps.groupStore.get(schedule.userId, scope.groupId, "current");
    } catch {
      throw new ScheduleError(t("schedule.groupUnavailable", locale), 400);
    }
    const isMember = room.members.some((m) => m.agentId === scope.executorAgentId);
    if (!isMember) {
      throw new ScheduleError(t("schedule.groupUnavailable", locale), 400);
    }
    agentId = scope.executorAgentId;
  } else {
    agentId = scope.agentId;
  }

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
  } else if (schedule.scope.type === "group") {
    const room = deps.groupStore.get(schedule.userId, schedule.scope.groupId, "current");
    if (room.modelMode !== "perAgent" && room.model) {
      resolvedRef = tryEnabledModelRef(deps.userDataRoot, room.model);
    }
    if (!resolvedRef) {
      resolvedRef = peekVisitModelRef(deps.userDataRoot, path.join(visit.root, "sessions"));
    }
  } else {
    resolvedRef = peekVisitModelRef(deps.userDataRoot, path.join(visit.root, "sessions"));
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
      "## Bundled Task Files (staged in `ATTACHMENTS/`)",
      "The following task dependency files are available in `ATTACHMENTS/` for this run (treat as read-only inputs; copy into `WORK/` if you need to edit them):",
      ...bundledFiles.map((f) => `- \`ATTACHMENTS/${f.path}\` (${f.size} bytes)`),
    );
  }
  lines.push("", "## Instructions", prompt.trim());
  return lines.join("\n");
}

/**
 * 执行一次独立的无人值守定时任务回合：
 * - 独立全新 Pi session（`sessions/` 在 `runs/<runId>/sessions`）
 * - 独立空白 `runs/<runId>/workspace`（`surface: "materialize-run"`）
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
  const opened = await openProfiledSession({
    kind: "schedule",
    visit,
    model,
    approvals: isolatedApprovals,
    askUser: isolatedAskUser,
    scheduleId: input.schedule.id,
    runId: input.runId,
    ...(input.schedule.scope.type === "group" ? { groupId: input.schedule.scope.groupId } : {}),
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
  bundledFiles?: ScheduleFileEntry[];
  signal?: AbortSignal;
  locale?: UiLocale;
  maxDurationMs?: number;
  maxOutputBytes?: number;
};

/**
 * 纯脚本直跑模式（`executionMode === "script"`）：
 * - 零 LLM 调用、无需配置任何模型供应商
 * - 在本次 run 独立隔离目录 `runs/<runId>/workspace`（含 `WORK/`、`ARTIFACT/`、`ATTACHMENTS/`）下直接执行 `schedule.command`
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

  for (const sub of ["WORK", "ARTIFACT", "ATTACHMENTS"]) {
    fs.mkdirSync(path.join(input.workspaceDir, sub), { recursive: true });
  }

  const maxDurationMs = input.maxDurationMs ?? DEFAULT_SCRIPT_MAX_DURATION_MS;
  const maxOutputBytes = input.maxOutputBytes ?? DEFAULT_SCRIPT_MAX_OUTPUT_BYTES;
  const spawnSpec = spawnArgsForCommand(command);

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
      cwd: input.workspaceDir,
      detached: process.platform !== "win32",
      env: {
        ...process.env,
        AGENTUP_SCHEDULE_ID: input.schedule.id,
        AGENTUP_RUN_ID: input.runId,
        AGENTUP_WORKSPACE: input.workspaceDir,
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
        resolve({
          summary: stdoutText,
          error: stderrText || fallbackErr,
          modelRef: null,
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
