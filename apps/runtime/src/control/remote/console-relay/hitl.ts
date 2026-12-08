import type { AskUserAnswer } from "../../../session/tools/index.js";
import {
  REMOTE_HITL_RESOLVED_EVENT,
  type RemoteHitlKind,
} from "../hitl-kinds.js";
import {
  serializeApproval,
  serializeAsk,
  serializeShellHang,
} from "./serialize-hitl.js";
import type { RemoteConsoleRelayDeps } from "./types.js";

/** 当前用户未决 Ask / Approval / ShellHang，形状与 hitl_wait.request 一致 */
export function listPendingHitl(
  deps: RemoteConsoleRelayDeps,
): Array<{ kind: string; request: Record<string, unknown> }> {
  const { askUser, approvals, shellHang, userId } = deps;
  const items: Array<{ kind: string; request: Record<string, unknown> }> = [];
  for (const req of askUser.listPending(userId)) {
    items.push({ kind: "ask_user", request: serializeAsk(req) });
  }
  for (const req of approvals.listPending(userId)) {
    items.push({ kind: "approval", request: serializeApproval(req) });
  }
  for (const req of shellHang.listPending(userId)) {
    items.push({ kind: "shell_hang", request: serializeShellHang(req) });
  }
  return items;
}

export function resolveAsk(
  deps: RemoteConsoleRelayDeps,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const id = String(params.id ?? "").trim();
  if (!id) throw new Error("id required");
  const answer = params.answer as AskUserAnswer | undefined;
  if (!answer || typeof answer !== "object") throw new Error("answer required");
  if (!deps.askUser.answer(id, answer)) throw new Error("ask request expired");
  // 扇出由 askUser.subscribeResolved → fanoutHitlResolved（与 HTTP 同路）
  return { answered: true };
}

export function resolveApproval(
  deps: RemoteConsoleRelayDeps,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const id = String(params.id ?? "").trim();
  if (!id) throw new Error("id required");
  const allow = params.allow === true;
  const scope =
    params.scope === "session" || params.scope === "agent" || params.scope === "once"
      ? params.scope
      : "once";
  if (!deps.approvals.decide(id, allow, scope)) throw new Error("approval expired");
  // 扇出由 approvals.subscribeResolved → fanoutHitlResolved（与 HTTP 同路）
  return { decided: true };
}

export function resolveShell(
  deps: RemoteConsoleRelayDeps,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const id = String(params.id ?? "").trim();
  if (!id) throw new Error("id required");
  const action = params.action;
  if (action !== "kill" && action !== "wait" && action !== "bg") {
    throw new Error("action must be kill|wait|bg");
  }
  if (!deps.shellHang.decide(id, action)) throw new Error("shell hang expired");
  // 扇出由 shellHang.subscribeResolved → fanoutHitlResolved（与 HTTP 同路）
  return { decided: true };
}

/**
 * 任一端已决 → Web hitl_resolved + Desktop turn dirty + 列表 delta。
 * HTTP `/approvals` 与 RPC `approve` 都必须走到这里（订 broker，勿只写在 resolve*）。
 */
export function fanoutHitlResolved(
  deps: RemoteConsoleRelayDeps,
  opts: {
    stopped: boolean;
    kind: RemoteHitlKind;
    request: { id: string; agentId: string; groupId?: string };
    emitVisitListDelta: () => void;
  },
): void {
  if (opts.stopped) return;
  const agentId = (opts.request.agentId ?? "").trim();
  const visitId = (opts.request.groupId ?? agentId).trim() || agentId;
  deps.presence.send({
    type: "event",
    event: REMOTE_HITL_RESOLVED_EVENT,
    kind: opts.kind,
    id: opts.request.id,
    agent_id: agentId,
    visit_id: visitId,
  });
  if (agentId) {
    deps.chats.markTurnDirty?.(deps.userId, agentId, "prompt");
  }
  opts.emitVisitListDelta();
}
