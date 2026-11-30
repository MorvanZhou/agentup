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
import { detectHostEnvironment } from "../environment.js";
import { openProfiledSession } from "../core/session-factory.js";
import type { GroupStore } from "../group/store.js";
import { ApprovalBroker } from "../hitl/approval/index.js";
import { compactTurnOptions, maybeCompactApiSession } from "../model/agent-sdk.js";
import { peekVisitModelRef } from "../model/session-model.js";
import { resolveEmptyAssistantError } from "../output-length.js";
import { AskUserBroker } from "../tools/index.js";
import { runExternalSessionTurn } from "../turn/external-turn.js";
import type { PromptSession } from "../turn/types.js";
import { ScheduleError, type ScheduleRecord } from "./types.js";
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

export function formatScheduledPrompt(taskTitle: string, prompt: string, runWorkspaceRoot: string): string {
  const ws = runWorkspaceRoot.replace(/\\/g, "/");
  return [
    `# Scheduled Task: ${taskTitle}`,
    "",
    `Unattended isolated workspace: ${ws}`,
    "- Put intermediate scratch files in `WORK/` and final deliverable files in `ARTIFACT/`.",
    "- Do NOT attempt to ask the user questions or modify directories outside this run workspace.",
    "- Conclude with a concise, structured summary of what was accomplished and any files saved under `ARTIFACT/`.",
    "",
    "## Instructions",
    prompt.trim(),
  ].join("\n");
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
