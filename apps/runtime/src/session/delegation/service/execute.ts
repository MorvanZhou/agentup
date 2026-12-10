import path from "node:path";

import type { ModelConfig } from "../../../config/load.js";
import type { Visit } from "../../../package/sync.js";
import { replyModelFromConfig } from "../../history/reply-model.js";
import type { ApprovalBroker } from "../../hitl/approval/index.js";
import type { ShellHangBroker } from "../../hitl/shell-hang/index.js";
import type { AskUserBroker } from "../../tools/ask-user.js";
import type { AsyncWakeItem } from "../../wake/index.js";
import { composeGroupHandbackSummary } from "../../group/wave.js";
import { subscribePlatformPrepare } from "../../mcp/platform-prepare.js";
import type { DelegationProgressHub } from "../progress.js";
import { runDelegatedPrompt, type DelegationRunOutcome } from "../run.js";
import type { DelegationStore } from "../store.js";
import type { DelegationTask } from "../types.js";
import { notifyTurnIdleActivityFor } from "../../turn/turn-idle-activity.js";
import { deliverTaskArtifacts } from "./artifacts.js";
import { linkAbortSignals } from "./helpers.js";
import { afterTerminal } from "./notify.js";
import type { DelegationSlots } from "./slots.js";

/** 同步 wait 期间无 SDK 消息时的父 idle 续命间隔。 */
const PARENT_IDLE_HEARTBEAT_MS = 30_000;

/** 群任务把 user_summary / next_step 拼进交回摘要；一对一仍只用正文。 */
function resultSummaryForTask(task: DelegationTask, outcome: DelegationRunOutcome): string {
  if (!task.groupId) return outcome.text;
  return composeGroupHandbackSummary({
    text: outcome.text,
    confirmed: outcome.artifactsConfirmed,
    nextStep: outcome.nextStep,
    userSummary: outcome.userSummary,
  });
}

/** 群确认后的给人短结果；未确认或缺省不写。 */
function resultUserSummaryForTask(
  task: DelegationTask,
  outcome: DelegationRunOutcome,
): string | undefined {
  if (!task.groupId || !outcome.artifactsConfirmed) return undefined;
  const text = typeof outcome.userSummary === "string" ? outcome.userSummary.trim() : "";
  return text || undefined;
}

export type ExecuteTaskContext = {
  store: DelegationStore;
  slots: DelegationSlots;
  controllers: Map<string, AbortController>;
  userDataRoot: string;
  getModel: (task?: DelegationTask, visit?: Visit) => ModelConfig;
  approvals: ApprovalBroker;
  askUser: AskUserBroker;
  shellHang?: ShellHangBroker;
  enqueueWake?: (item: AsyncWakeItem) => void;
  progress: DelegationProgressHub;
  markNested: (userId: string, parentAgentId: string, childAgentId: string) => () => void;
  bindSteer: (taskId: string, steer: (note: string) => Promise<void>) => () => void;
  onGroup?: (task: DelegationTask) => void;
  onGroupRunning?: (task: DelegationTask) => void;
};

export async function executeDelegationTask(
  ctx: ExecuteTaskContext,
  taskId: string,
  visit: Visit,
  signal?: AbortSignal,
): Promise<void> {
  const task = ctx.store.get(taskId);
  if (!task) return;

  const controller = new AbortController();
  ctx.controllers.set(taskId, controller);
  const linked = linkAbortSignals(signal, controller.signal);

  try {
    await ctx.slots.acquire(task.userId, linked);
    if (task.groupId) ctx.onGroupRunning?.(task);
    // 排队期间被取消：acquire 抛错或状态已 cancelled
    if (ctx.store.get(taskId)?.status === "cancelled" || linked.aborted) {
      const cancelled = ctx.store.update(taskId, {
        status: "cancelled",
        error: "用户已取消",
      });
      afterTerminal(ctx.store, ctx.enqueueWake, cancelled, ctx.onGroup);
      return;
    }

    const unmark = ctx.markNested(task.userId, task.fromAgentId, task.toAgentId);
    try {
      // 排队期间 brief 可能被二次 delegate 改过；开跑前再读一次
      const latestBrief = ctx.store.get(task.id)?.brief ?? task.brief;
      const latestTask = ctx.store.get(task.id) ?? task;
      const model = ctx.getModel(latestTask, visit);
      // 以开跑时的真实模型覆盖派出快照（单配排队期间可能换模）
      const replyModel = replyModelFromConfig(model, ctx.userDataRoot);
      const refreshed = ctx.store.update(task.id, { replyModel }) ?? latestTask;
      // 排队后再定模：再发一次 started，协助面板进行中即可按 toolCallId 更新标形。
      ctx.progress.emitStarted({
        taskId: refreshed.id,
        userId: refreshed.userId,
        fromAgentId: refreshed.fromAgentId,
        toAgentId: refreshed.toAgentId,
        toAgentName: refreshed.toAgentName,
        brief: refreshed.brief,
        wait: refreshed.wait,
        ...(refreshed.toolCallId ? { toolCallId: refreshed.toolCallId } : {}),
        replyModel,
      });
      // 同步委托：专员首装 / 冷启期间父 SDK 无消息；心跳 + 准备态续父 idle
      const bumpParent = () =>
        notifyTurnIdleActivityFor(refreshed.userId, refreshed.fromAgentId);
      const heartbeat = setInterval(bumpParent, PARENT_IDLE_HEARTBEAT_MS);
      const unsubPrepare = subscribePlatformPrepare(() => bumpParent());
      let outcome: DelegationRunOutcome;
      try {
        outcome = await runDelegatedPrompt(
          visit,
          model,
          latestBrief,
          ctx.approvals,
          ctx.askUser,
          {
            taskId: task.id,
            parentAgentId: task.fromAgentId,
            toAgentName: task.toAgentName,
            groupId: task.groupId,
            signal: linked,
            progress: ctx.progress,
            shellHang: ctx.shellHang,
            bindSteer: (steer) => ctx.bindSteer(task.id, steer),
          },
        );
      } finally {
        clearInterval(heartbeat);
        unsubPrepare();
      }
      const latest = ctx.store.get(task.id);
      if (latest?.status === "cancelled") {
        afterTerminal(ctx.store, ctx.enqueueWake, latest, ctx.onGroup);
        return;
      }
      const artifactPatch = outcome.artifactsConfirmed
        ? { artifacts: outcome.artifacts }
        : {};
      const cancelled =
        linked.aborted ||
        (typeof outcome.error === "string" && /取消|abort|cancelled/i.test(outcome.error));
      if (cancelled) {
        const summary = resultSummaryForTask(task, outcome);
        const userSummary = resultUserSummaryForTask(task, outcome);
        ctx.store.update(task.id, {
          status: "cancelled",
          error: "用户已取消",
          resultSummary: summary || undefined,
          ...(userSummary ? { resultUserSummary: userSummary } : {}),
          ...artifactPatch,
        });
      } else if (outcome.error && !outcome.text) {
        ctx.store.update(task.id, {
          status: "failed",
          error: outcome.error,
          resultSummary: "",
          ...artifactPatch,
        });
      } else if (outcome.error) {
        const userSummary = resultUserSummaryForTask(task, outcome);
        ctx.store.update(task.id, {
          status: "failed",
          error: outcome.error,
          resultSummary: resultSummaryForTask(task, outcome),
          ...(userSummary ? { resultUserSummary: userSummary } : {}),
          ...artifactPatch,
        });
      } else {
        const userSummary = resultUserSummaryForTask(task, outcome);
        ctx.store.update(task.id, {
          status: "completed",
          resultSummary: resultSummaryForTask(task, outcome),
          error: undefined,
          ...(userSummary ? { resultUserSummary: userSummary } : {}),
          ...artifactPatch,
        });
      }
      const finished = ctx.store.get(task.id);
      if (finished?.wait) {
        deliverTaskArtifacts(
          ctx.store,
          ctx.userDataRoot,
          finished,
          path.join(visit.root, "cwd"),
        );
      }
      afterTerminal(ctx.store, ctx.enqueueWake, ctx.store.get(task.id), ctx.onGroup);
    } catch (error) {
      const latest = ctx.store.get(task.id);
      if (latest?.status === "cancelled") {
        afterTerminal(ctx.store, ctx.enqueueWake, latest, ctx.onGroup);
        return;
      }
      const aborted = linked.aborted;
      const message = aborted
        ? "用户已取消"
        : error instanceof Error && error.message
          ? error.message
          : "委托失败";
      ctx.store.update(task.id, {
        status: aborted ? "cancelled" : "failed",
        error: message,
      });
      afterTerminal(ctx.store, ctx.enqueueWake, ctx.store.get(task.id), ctx.onGroup);
    } finally {
      unmark();
      ctx.slots.release(task.userId);
    }
  } catch (error) {
    // acquireSlot 因 abort 拒绝
    const latest = ctx.store.get(taskId);
    if (latest?.status === "cancelled") {
      afterTerminal(ctx.store, ctx.enqueueWake, latest, ctx.onGroup);
      return;
    }
    const aborted = linked.aborted;
    const message = aborted
      ? "用户已取消"
      : error instanceof Error && error.message
        ? error.message
        : "委托失败";
    const finished = ctx.store.update(taskId, {
      status: aborted ? "cancelled" : "failed",
      error: message,
    });
    afterTerminal(ctx.store, ctx.enqueueWake, finished, ctx.onGroup);
  } finally {
    ctx.controllers.delete(taskId);
  }
}
