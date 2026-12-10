import type { UIMessageChunk } from "ai";

import type { UiLocale } from "../../../i18n/locale.js";
import type { DelegationStartedEvent } from "../../delegation/index.js";
import { compactTurnOptions } from "../../model/agent-sdk.js";
import { userDataRootFromVisit } from "../../context/user-data-root.js";
import { runExternalSessionTurn as runExternalPromptTurn } from "../external-turn.js";
import { turnIdleKey } from "../turn-idle-activity.js";
import type { VisitChatsHost } from "./host.js";
import type { Slot } from "./types.js";

/**
 * SDK 直连的唯一执行入口：保留工具过程/结果，并统一处理中断、超时、HITL 与回写。
 * 返回 false 只表示当前不是 SDK 会话；SDK 起流失败也在本通道内收束，避免退回
 * 只消费最终 result 的 P1 后再次丢失工具过程。
 */
export async function runExternalSessionTurn(
  host: VisitChatsHost,
  input: {
    slot: Slot;
    text: string;
    userText?: string;
    signal?: AbortSignal;
    write: (chunks: UIMessageChunk[]) => void;
    locale?: UiLocale | string | null;
    errorPolicy: "prompt" | "wake" | "propagate";
    outcome?: { aborted: boolean };
    onDirty?: () => void;
    accept: (request: {
      userId: string;
      agentId: string;
      origin?: "visit" | "delegation";
      parentAgentId?: string;
      taskId?: string;
      groupId?: string;
    }) => boolean;
    label?: (request: { origin?: string; taskId?: string }) => {
      askedByName?: string;
      taskLabel?: string;
    };
    delegationStarted?: {
      subscribe: (listener: (event: DelegationStartedEvent) => void) => () => void;
      accept: (event: DelegationStartedEvent) => boolean;
    };
  },
): Promise<boolean> {
  if (!input.slot.session.externalQuery) return false;
  const abortTurn = () => input.slot.turnAbort?.abort();
  if (input.signal?.aborted) abortTurn();
  else input.signal?.addEventListener("abort", abortTurn, { once: true });
  const turnSignal = input.slot.turnAbort?.signal ?? input.signal;
  try {
    const compact = compactTurnOptions({
      userDataRoot: userDataRootFromVisit(input.slot.visit),
      prefer: input.slot.model,
      ...(turnSignal ? { signal: turnSignal } : {}),
    });
    const visit = input.slot.visit;
    await runExternalPromptTurn({
      session: input.slot.session,
      text: input.text,
      ...(input.userText ? { userText: input.userText } : {}),
      ...(turnSignal ? { signal: turnSignal } : {}),
      write: input.write,
      ...(input.locale ? { locale: input.locale } : {}),
      errorPolicy: input.errorPolicy,
      ...(input.outcome ? { outcome: input.outcome } : {}),
      ...(input.onDirty ? { onDirty: input.onDirty } : {}),
      hitl: {
        accept: input.accept,
        ...(input.label ? { label: input.label } : {}),
        ...(host.approvals ? { approvals: host.approvals } : {}),
        ...(host.askUser ? { askUser: host.askUser } : {}),
      },
      ...(input.delegationStarted ? { delegationStarted: input.delegationStarted } : {}),
      model: input.slot.model,
      userDataRoot: userDataRootFromVisit(visit),
      // 同步委托时专员活动可续本父回合空闲窗
      idleActivityKey: turnIdleKey(visit.userId, visit.agentId),
      ...compact,
    });
    return true;
  } finally {
    input.signal?.removeEventListener("abort", abortTurn);
  }
}
