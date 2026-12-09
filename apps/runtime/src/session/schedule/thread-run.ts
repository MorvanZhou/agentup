import type { UIMessageChunk } from "ai";

import { t, type UiLocale } from "../../i18n/index.js";
import type { GroupTurns } from "../group/turns.js";
import { ChatBusy, type VisitChats } from "../turn/index.js";
import {
  resolveScheduleExecutorVisit,
  resolveScheduleModel,
  type ScheduleRunExecutionResult,
  type ScheduleVisitResolverDeps,
} from "./runner.js";
import { ScheduleError, type ScheduleRecord } from "./types.js";

export type ScheduleThreadExecutionInput = {
  schedule: ScheduleRecord;
  runId: string;
  signal?: AbortSignal;
  locale?: UiLocale;
};

export type ScheduleThreadRunDeps = {
  chats: VisitChats;
  groupTurns: GroupTurns;
  resolverDeps: ScheduleVisitResolverDeps;
};

/** 从 UIMessage 流里拼助手文本，作 thread run 的 summary。 */
function collectTextDelta(chunk: UIMessageChunk): string {
  if (!chunk || typeof chunk !== "object") return "";
  const rec = chunk as Record<string, unknown>;
  if (rec.type === "text-delta") {
    if (typeof rec.textDelta === "string") return rec.textDelta;
    if (typeof rec.delta === "string") return rec.delta;
  }
  return "";
}

/**
 * 手动 launch_target=thread：把任务 prompt 投进所属 Agent 当前 visit 或群会话。
 * 群：post 一条用户消息并交给执掌者回合（不等待说完）。
 * Agent：走 VisitChats.promptStream（忙且支持 follow-up 则排队）。
 */
export async function executeScheduledThreadRun(
  deps: ScheduleThreadRunDeps,
  input: ScheduleThreadExecutionInput,
): Promise<ScheduleRunExecutionResult> {
  const locale = input.locale ?? "zh";
  const schedule = input.schedule;
  const prompt = (schedule.prompt ?? "").trim() || schedule.title.trim();
  if (!prompt) {
    throw new ScheduleError(t("schedule.commandRequired", locale), 400);
  }

  const groupSurface = schedule.linkedSurfaces.find((surface) => surface.type === "group");
  if (groupSurface?.type === "group") {
    deps.groupTurns.post(schedule.userId, groupSurface.groupId, prompt);
    return { summary: t("schedule.threadDispatched", locale) };
  }

  const visit = await resolveScheduleExecutorVisit(deps.resolverDeps, schedule, locale);
  const { ref, config: model } = resolveScheduleModel(deps.resolverDeps, schedule, visit, locale);

  // 外部 SDK 忙时：排队，不 409
  if (
    deps.chats.usesFollowUpQueue(model) &&
    deps.chats.busy(visit.userId, visit.agentId, visit.kind)
  ) {
    deps.chats.enqueueFollowUp(visit, prompt);
    return { summary: t("schedule.threadQueued", locale), modelRef: ref };
  }

  try {
    const stream = await deps.chats.promptStream(
      visit,
      model,
      prompt,
      input.signal,
      undefined,
      [],
      locale,
    );
    const texts: string[] = [];
    const reader = stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const piece = collectTextDelta(value);
          if (piece) texts.push(piece);
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* ignore */
      }
    }
    const summary = texts.join("").trim() || t("schedule.threadDispatched", locale);
    return { summary, modelRef: ref };
  } catch (err) {
    if (err instanceof ChatBusy) {
      if (deps.chats.usesFollowUpQueue(model)) {
        deps.chats.enqueueFollowUp(visit, prompt);
        return { summary: t("schedule.threadQueued", locale), modelRef: ref };
      }
      throw new ScheduleError(t("schedule.threadBusy", locale), 409);
    }
    throw err;
  }
}
