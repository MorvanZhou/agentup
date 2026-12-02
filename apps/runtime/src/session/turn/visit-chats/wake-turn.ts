import type { UIMessageChunk } from "ai";

import { userDataRootFromVisit } from "../../context/user-data-root.js";
import {
  ASYNC_WAKE_CUSTOM_TYPE,
  type AsyncWakeItem,
} from "../../wake/index.js";
import { wakeSourcesFromDetails } from "../busy-turn.js";
import { customMessageDelivery } from "../custom-message-delivery.js";
import { TurnStreamHub } from "../turn-stream-hub.js";
import { runObservedTurn } from "../turn-runner.js";
import { ChatBusy } from "../types.js";
import { runExternalSessionTurn } from "./external-session-turn.js";
import { buildAcceptsHitl, buildDelegationLabel, delegationStartedFor } from "./hitl-bridge.js";
import type { VisitChatsHost } from "./host.js";
import { injectActiveDelegations } from "./inject-context.js";
import { acquireOrOpenSlot, beginBusyTurn, releaseBusyTurn } from "./slot.js";

/**
 * 空闲主动同步：display:false + triggerTurn → 新助手气泡。
 * 历史投影对 async_wake 分段，不会与上一句 assistant 合并。
 */
export async function runWakeTurn(
  host: VisitChatsHost,
  input: {
    userId: string;
    agentId: string;
    kind: AsyncWakeItem["kind"];
    content: string;
    details: { items: unknown[] };
  },
): Promise<void> {
  if (!host.wakeDeps) throw new Error("异步唤醒未配置");
  if (host.busy(input.userId, input.agentId, input.kind)) throw new ChatBusy();
  const visit = await host.wakeDeps.resolveVisit(input.userId, input.agentId, input.kind);
  if (!visit) throw new Error("无法打开会话以投递异步结果");
  const model = host.wakeDeps.resolveModel(visit);
  const { key, slot } = await acquireOrOpenSlot(host, visit, model);
  if (!slot.session.sendCustomMessage) {
    throw new Error("会话不支持异步唤醒");
  }
  beginBusyTurn(slot, "wake", wakeSourcesFromDetails(input.details));
  const streamKey = TurnStreamHub.key(input.userId, input.agentId);
  // 先开槽再 dirty：桌面连 /turn-stream 时已有可订阅流。
  host.turnStreams.begin(streamKey);
  host.emitTurnProgress(input.userId, {
    type: "dirty",
    agentId: input.agentId,
    phase: "wake",
  });
  const write = (chunks: UIMessageChunk[]) => {
    host.turnStreams.write(streamKey, chunks);
  };
  const acceptsHitl = buildAcceptsHitl(input.userId, input.agentId, host.delegation);
  const delegationLabel = buildDelegationLabel(host.delegation);
  /** 用户 abort / 409 重试打断时勿 onParentIdle，否则 broker 会马上再开 wake 抢 busy。 */
  const outcome = { aborted: false };
  try {
    const onDirty = () => {
      host.emitTurnProgress(input.userId, {
        type: "dirty",
        agentId: input.agentId,
        phase: "wake",
      });
    };
    host.delegation?.clearDelegationDisposition(input.userId, input.agentId);
    // wake 回合也可能再委托；先注入进行中摘要。
    await injectActiveDelegations(slot.session, visit, host.delegation);
    const attemptedExternal = Boolean(slot.session.externalQuery);
    let external = false;
    if (attemptedExternal) {
      // SDK 不走 prompt()，必须立即 append，否则 wake 正文进不了 external prompt。
      await slot.session.sendCustomMessage(
        {
          customType: ASYNC_WAKE_CUSTOM_TYPE,
          content: input.content,
          display: false,
          details: input.details,
        },
        customMessageDelivery(slot.session),
      );
      const wakeDelegationStarted = delegationStartedFor(
        host.delegation,
        input.userId,
        input.agentId,
      );
      external = await runExternalSessionTurn(host, {
        slot,
        text: "请根据最新异步结果继续当前任务。",
        write,
        errorPolicy: "wake",
        outcome,
        onDirty,
        accept: acceptsHitl,
        label: delegationLabel,
        ...(wakeDelegationStarted ? { delegationStarted: wakeDelegationStarted } : {}),
      });
    }
    if (!external) {
      const piWakeDelegation = delegationStartedFor(
        host.delegation,
        input.userId,
        input.agentId,
      );
      await runObservedTurn({
        session: slot.session,
        write,
        errorPolicy: "wake",
        outcome,
        dirty: "wake",
        onDirty,
        model: slot.model,
        userDataRoot: userDataRootFromVisit(slot.visit),
        hitl: {
          accept: acceptsHitl,
          label: delegationLabel,
          approvals: host.approvals,
          askUser: host.askUser,
          shellHang: host.shellHang,
        },
        ...(piWakeDelegation ? { delegationStarted: piWakeDelegation } : {}),
        run: () =>
          attemptedExternal
            ? slot.session.prompt("请根据最新异步结果继续当前任务。", {
                expandPromptTemplates: false,
              })
            : slot.session.sendCustomMessage!(
                {
                  customType: ASYNC_WAKE_CUSTOM_TYPE,
                  content: input.content,
                  display: false,
                  details: input.details,
                },
                { triggerTurn: true },
              ),
      });
    }
  } finally {
    host.turnStreams.finish(streamKey);
    releaseBusyTurn(slot);
    host.emitTurnProgress(input.userId, { type: "done", agentId: input.agentId });
    if (slot.stale) host.disposeKey(key);
    if (!outcome.aborted && !slot.stopRequested) {
      host.wake.onParentIdle(input.userId, input.agentId, input.kind);
    }
  }
}
