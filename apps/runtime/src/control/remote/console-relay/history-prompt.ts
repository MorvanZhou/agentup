import { PERSONAL_ASSISTANT_ID } from "../../../local/assistant/personal-assistant.js";
import { setAgentPreview } from "../../../local/user/state.js";
import {
  clearContext,
  clearPersonalContext,
  readHistoryPage,
  readPersonalHistoryPage,
} from "../../../session/history/history.js";
import { resolveVisitModelConfig } from "../../../session/model/session-model.js";
import { remoteMessageText } from "../message-text.js";
import { remoteGroupLineMessage } from "../remote-group-message.js";
import {
  resolveRemoteAgentAvatar,
  resolveRemoteUserAvatar,
} from "../visit-avatar.js";
import type { RemoteConsoleRelayDeps } from "./types.js";
import { isGroupVisit, resolveVisit, visitKind } from "./visit.js";

export async function pullHistory(
  deps: RemoteConsoleRelayDeps,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const agentId = String(params.agent_id ?? params.visit_id ?? "").trim();
  if (!agentId) throw new Error("agent_id required");
  const limit = Math.min(Math.max(Number(params.limit) || 40, 1), 100);
  const beforeId =
    typeof params.before_id === "string" && params.before_id.trim()
      ? params.before_id.trim()
      : undefined;
  const kind = String(params.kind ?? "").trim();
  if (kind === "group" || isGroupVisit(deps.groupTurns, deps.userId, agentId)) {
    return pullGroupHistory(deps, agentId, limit, beforeId);
  }
  // 私人助理落在 users/<id>/personal-assistant，不能走 visitSession 的 agents/ 路径
  const pageOpts = { limit, ...(beforeId ? { beforeId } : {}) };
  const page =
    agentId === PERSONAL_ASSISTANT_ID
      ? await readPersonalHistoryPage(deps.userDataRoot, deps.userId, pageOpts)
      : await readHistoryPage(deps.userDataRoot, deps.userId, agentId, pageOpts);
  return {
    agent_id: agentId,
    messages: page.messages.map((m) => ({
      id: m.id,
      role: m.role,
      // Web 只收总结正文；过程 text / 工具不拼进气泡
      text: remoteMessageText(m),
    })),
    has_more: page.hasMore,
  };
}

function pullGroupHistory(
  deps: RemoteConsoleRelayDeps,
  groupId: string,
  limit: number,
  beforeId?: string,
): Record<string, unknown> {
  const groupTurns = deps.groupTurns;
  if (!groupTurns) throw new Error("groups unavailable");
  const { userDataRoot, userId } = deps;
  const room = groupTurns.get(userId, groupId);
  const page = groupTurns.linePage(userId, groupId, {
    limit,
    ...(beforeId ? { beforeId } : {}),
  });
  const userAvatar = resolveRemoteUserAvatar(userDataRoot, userId);
  const messages = page.lines
    .map((line) =>
      remoteGroupLineMessage(line, {
        members: room.members,
        resolveAvatar: (agentId) =>
          resolveRemoteAgentAvatar(userDataRoot, userId, agentId),
        ...(userAvatar ? { userAvatarUrl: userAvatar } : {}),
      }),
    )
    .filter((m): m is NonNullable<typeof m> => m != null);
  return {
    agent_id: groupId,
    messages,
    has_more: page.hasMore,
  };
}

export async function runPrompt(
  deps: RemoteConsoleRelayDeps,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const agentId = String(params.agent_id ?? params.visit_id ?? "").trim();
  const text = String(params.text ?? "").trim();
  if (!agentId) throw new Error("agent_id required");
  if (!text) throw new Error("text required");
  if (text.length > 32_000) throw new Error("text too long");
  const kind = String(params.kind ?? "").trim();
  if (kind === "group" || isGroupVisit(deps.groupTurns, deps.userId, agentId)) {
    return runGroupPrompt(deps, agentId, text);
  }
  const visit = resolveVisit(deps.userDataRoot, deps.userId, agentId);
  const model = resolveVisitModelConfig(deps.userDataRoot, visit);
  const stream = await deps.chats.promptStream(visit, model, text);
  // 整轮投递：排空流，完成后由 turn_complete 事件通知 /app 再 pull_history
  const reader = stream.getReader();
  try {
    while (true) {
      const { done } = await reader.read();
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
  return { accepted: true, agent_id: agentId };
}

function runGroupPrompt(
  deps: RemoteConsoleRelayDeps,
  groupId: string,
  text: string,
): Record<string, unknown> {
  const groupTurns = deps.groupTurns;
  if (!groupTurns) throw new Error("groups unavailable");
  const token = deps.presence.getAccountToken?.();
  if (token && deps.bindAuth) {
    deps.bindAuth(deps.userId, token);
  }
  groupTurns.post(deps.userId, groupId, text);
  // 群回合异步跑；先回报 accepted，后续靠刷新 / turn 事件拉历史
  return { accepted: true, agent_id: groupId };
}

export async function stopTurn(
  deps: RemoteConsoleRelayDeps,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const agentId = String(params.agent_id ?? params.visit_id ?? "").trim();
  if (!agentId) throw new Error("agent_id required");
  const kind = String(params.kind ?? "").trim();
  if (kind === "group" || isGroupVisit(deps.groupTurns, deps.userId, agentId)) {
    const groupTurns = deps.groupTurns;
    if (!groupTurns) throw new Error("groups unavailable");
    await groupTurns.stop(deps.userId, agentId);
    return { stopped: true };
  }
  await deps.chats.abort(deps.userId, agentId, visitKind(agentId));
  return { stopped: true };
}

/** 对齐 Desktop「新对话」：清上下文、停回合、清 session 级审批 */
export async function clearVisitContext(
  deps: RemoteConsoleRelayDeps,
  params: Record<string, unknown>,
  emitVisitListDelta: () => void,
): Promise<Record<string, unknown>> {
  const agentId = String(params.agent_id ?? params.visit_id ?? "").trim();
  if (!agentId) throw new Error("agent_id required");
  const kindHint = String(params.kind ?? "").trim();
  if (kindHint === "group" || isGroupVisit(deps.groupTurns, deps.userId, agentId)) {
    const groupTurns = deps.groupTurns;
    if (!groupTurns) throw new Error("groups unavailable");
    await groupTurns.clearContext(deps.userId, agentId);
    emitVisitListDelta();
    return { cleared: true, visit_id: agentId };
  }
  const kind = visitKind(agentId);
  await deps.chats.abort(deps.userId, agentId, kind);
  if (kind === "personal") {
    clearPersonalContext(deps.userDataRoot, deps.userId);
  } else {
    clearContext(deps.userDataRoot, deps.userId, agentId);
  }
  try {
    setAgentPreview(deps.userDataRoot, deps.userId, agentId, "");
  } catch {
    /* state 损坏不挡清会话 */
  }
  deps.chats.release(deps.userId, agentId, kind);
  deps.approvals.clearSessionAllow(deps.userId, agentId);
  emitVisitListDelta();
  return { cleared: true, visit_id: agentId };
}
