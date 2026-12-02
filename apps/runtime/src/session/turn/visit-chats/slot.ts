import type { ModelConfig } from "../../../config/load.js";
import type { Visit } from "../../../package/sync.js";
import type { BusyTurnPhase, BusyTurnSource } from "../busy-turn.js";
import { FollowUpQueue } from "../follow-up-queue.js";
import { slotModelKey, visitKey } from "../helpers.js";
import { ChatBusy } from "../types.js";
import type { VisitChatsHost } from "./host.js";
import type { Slot } from "./types.js";

/** 按 digest / modelKey / stale 开槽或重建；忙则抛 ChatBusy。 */
export async function acquireOrOpenSlot(
  host: VisitChatsHost,
  visit: Visit,
  model: ModelConfig,
): Promise<{ key: string; slot: Slot }> {
  const key = visitKey(visit.userId, visit.agentId, visit.kind);
  const nextModelKey = slotModelKey(model);
  let current = host.sessions.get(key);
  if (
    current &&
    (current.digest !== visit.packageDigest || current.stale || current.modelKey !== nextModelKey)
  ) {
    if (current.busy) throw new ChatBusy();
    host.disposeKey(key);
    current = undefined;
  }
  if (current?.busy) throw new ChatBusy();
  if (!current) {
    current = {
      digest: visit.packageDigest,
      modelKey: nextModelKey,
      visit,
      model,
      session: await host.open(visit, model),
      busy: false,
      stale: false,
      followUps: new FollowUpQueue(),
      stopRequested: false,
    };
    host.sessions.set(key, current);
  } else {
    current.visit = visit;
    current.model = model;
  }
  return { key, slot: current };
}

/** 标 busy + 挂 turnDone；调用方随后 emit dirty / 开旁路流。 */
export function beginBusyTurn(
  slot: Slot,
  phase: BusyTurnPhase,
  wakeSources?: BusyTurnSource[],
): void {
  slot.stopRequested = false;
  slot.turnAbort = new AbortController();
  slot.busy = true;
  slot.turnPhase = phase;
  slot.wakeSources = wakeSources;
  slot.turnDone = new Promise<void>((resolve) => {
    slot.resolveTurn = resolve;
  });
}

/** 解开 busy 字段（不含 dispose / onParentIdle / 旁路流收口）。 */
export function releaseBusyTurn(slot: Slot): void {
  slot.busy = false;
  slot.turnPhase = undefined;
  slot.wakeSources = undefined;
  slot.resolveTurn?.();
  slot.resolveTurn = undefined;
  slot.turnDone = undefined;
  slot.turnAbort = undefined;
}

export function disposeSlotKey(sessions: Map<string, Slot>, key: string): void {
  const current = sessions.get(key);
  if (!current) return;
  current.session.dispose();
  sessions.delete(key);
  // session 级审批授权留在 state.json：同一次对话跨重启 / 会话重建仍有效；
  // 仅「新对话 / 清上下文 / 清历史」等路由显式 clearSessionAllow。
}
