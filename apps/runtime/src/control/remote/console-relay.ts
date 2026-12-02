/**
 * 远程操控中继：桌面 outbound WS 上的 event 上报与 rpc 落地。
 * 首期：list_visits / pull_history / prompt / resolve_ask / approve / resolve_shell / stop / clear_context；
 * 事件：turn_complete / hitl_wait / visit_list_delta。
 */

import { listDiskSyncedAgents } from "../../local/agents/disk-synced.js";
import {
  PERSONAL_ASSISTANT_ID,
  personalAssistantVisit,
  readPersonalAssistantProfile,
} from "../../local/assistant/personal-assistant.js";
import {
  isLocalAgentId,
  listLocalAgents,
  localAgentVisit,
} from "../../local/agents/local-agent.js";
import { readState, setAgentPreview, touchLastActiveAt } from "../../local/user/state.js";
import { resolveVisitModelConfig } from "../../session/model/session-model.js";
import { Runtime, type Visit } from "../../package/sync.js";
import type { GroupTurns } from "../../session/group/index.js";
import {
  clearContext,
  clearPersonalContext,
  readHistoryPage,
  readPersonalHistoryPage,
} from "../../session/history/history.js";
import type { ApprovalBroker } from "../../session/hitl/approval/index.js";
import type { ShellHangBroker } from "../../session/hitl/shell-hang/index.js";
import type { AskUserAnswer, AskUserBroker, AskUserRequest } from "../../session/tools/index.js";
import type { VisitChats } from "../../session/turn/index.js";
import type { DevicePresence } from "./device-presence.js";
import type { RemoteHitlKind } from "./hitl-kinds.js";
import { remoteMessageText } from "./message-text.js";
import { remoteGroupLineMessage } from "./remote-group-message.js";
import {
  resolveRemoteAgentAvatar,
  resolveRemoteGroupFaces,
  resolveRemoteUserAvatar,
} from "./visit-avatar.js";
import { lastRemoteHistoryPreview, remoteGroupPreview } from "./visit-preview.js";
import { rankRemoteVisits, remoteGroupActivityAt } from "./visit-rank.js";

/** 中继对外 RPC；HITL resolve 必须 ⊆ 此表，对齐测锁住。 */
export const REMOTE_CONSOLE_RPC_METHODS = [
  "list_visits",
  "pull_history",
  "prompt",
  "resolve_ask",
  "approve",
  "resolve_shell",
  "list_pending_hitl",
  "stop",
  "clear_context",
] as const;

export type RemoteConsoleRelayDeps = {
  userDataRoot: string;
  userId: string;
  chats: VisitChats;
  askUser: AskUserBroker;
  approvals: ApprovalBroker;
  shellHang: ShellHangBroker;
  presence: DevicePresence;
  /** 群列表 / 历史 / 发消息 / 停止；缺省则 list 不含群 */
  groupTurns?: GroupTurns;
  /** 群开口前绑账号，与 Desktop POST /groups/:id/messages 对齐 */
  bindAuth?: (userId: string, token: string) => void;
};

type RpcFrame = {
  type: "rpc";
  id: string;
  method: string;
  params?: Record<string, unknown>;
};

export class RemoteConsoleRelay {
  private readonly deps: RemoteConsoleRelayDeps;
  private unsubAsk: (() => void) | null = null;
  private unsubApproval: (() => void) | null = null;
  private unsubShell: (() => void) | null = null;
  private unsubProgress: (() => void) | null = null;
  private stopped = false;

  constructor(deps: RemoteConsoleRelayDeps) {
    this.deps = deps;
  }

  start(): void {
    const { askUser, approvals, shellHang, chats, userId, presence } = this.deps;
    this.unsubAsk = askUser.subscribe((req) => {
      if (req.userId !== userId) return;
      presence.send({
        type: "event",
        event: "hitl_wait",
        kind: "ask_user",
        request: serializeAsk(req),
      });
      this.emitVisitListDelta();
    });
    this.unsubApproval = approvals.subscribe((req) => {
      if (req.userId !== userId) return;
      presence.send({
        type: "event",
        event: "hitl_wait",
        kind: "approval",
        request: serializeApproval(req),
      });
      this.emitVisitListDelta();
    });
    this.unsubShell = shellHang.subscribe((req) => {
      if (req.userId !== userId) return;
      presence.send({
        type: "event",
        event: "hitl_wait",
        kind: "shell_hang",
        request: serializeShellHang(req),
      });
      this.emitVisitListDelta();
    });
    this.unsubProgress = chats.subscribeTurnProgress(userId, (event) => {
      if (event.type !== "done") return;
      // 先落 lastActiveAt + preview，再发 turn_complete / delta，避免 /app 副标题空一拍
      void this.onAgentTurnDone(event.agentId);
    });
  }

  /** 单聊回合结束：写排序时间与侧栏预览，再通知薄客户端。 */
  private async onAgentTurnDone(agentId: string): Promise<void> {
    const { userDataRoot, userId, presence } = this.deps;
    try {
      touchLastActiveAt(userDataRoot, userId, agentId);
    } catch {
      /* state 损坏时仍发 turn_complete，避免卡住刷新 */
    }
    try {
      await this.persistPreviewFromHistory(agentId);
    } catch {
      /* 历史读失败不挡 turn_complete */
    }
    if (this.stopped) return;
    presence.send({
      type: "event",
      event: "turn_complete",
      agent_id: agentId,
      visit_id: agentId,
    });
    this.emitVisitListDelta();
  }

  /** 从本机会话末条写 state.previews，供 list_visits / Desktop 共用。 */
  private async persistPreviewFromHistory(agentId: string): Promise<void> {
    const { userDataRoot, userId } = this.deps;
    const page =
      agentId === PERSONAL_ASSISTANT_ID
        ? await readPersonalHistoryPage(userDataRoot, userId, { limit: 20 })
        : await readHistoryPage(userDataRoot, userId, agentId, { limit: 20 });
    const preview = lastRemoteHistoryPreview(page.messages);
    setAgentPreview(userDataRoot, userId, agentId, preview);
  }

  /** 列表摘要推送：busy / HITL / 排序 / 末条预览可跟 Desktop 对齐，不必再 RPC list_visits */
  private emitVisitListDelta(): void {
    try {
      const visits = this.listVisits().map((row) => ({
        visit_id: row.visit_id,
        title: row.title,
        kind: row.kind,
        status: row.busy ? "running" : row.awaiting_hitl ? "waiting" : "idle",
        busy: row.busy,
        awaiting_hitl: row.awaiting_hitl,
        last_active_at: row.last_active_at,
        unread: row.unread,
        // 空串也下发，便于 clear_context 后 /app 清掉副标题
        preview: typeof row.preview === "string" ? row.preview : "",
      }));
      this.deps.presence.send({
        type: "event",
        event: "visit_list_delta",
        visits,
      });
    } catch {
      /* 列表损坏不挡 turn_complete / HITL */
    }
  }

  stop(): void {
    this.stopped = true;
    this.unsubAsk?.();
    this.unsubApproval?.();
    this.unsubShell?.();
    this.unsubProgress?.();
    this.unsubAsk = null;
    this.unsubApproval = null;
    this.unsubShell = null;
    this.unsubProgress = null;
  }

  /** DevicePresence onMessage 入口 */
  handleFrame(frame: Record<string, unknown>): void {
    if (this.stopped) return;
    if (frame.type !== "rpc") return;
    const id = typeof frame.id === "string" ? frame.id : "";
    const method = typeof frame.method === "string" ? frame.method : "";
    if (!id || !method) return;
    void this.dispatch({
      type: "rpc",
      id,
      method,
      params: (frame.params as Record<string, unknown> | undefined) ?? {},
    });
  }

  private async dispatch(rpc: RpcFrame): Promise<void> {
    const { presence } = this.deps;
    try {
      const result = await this.runMethod(rpc.method, rpc.params ?? {});
      // send 失败（断线 / 帧过大）必须让 Web 看到错误，不能静默丢 rpc_result
      if (!presence.send({ type: "rpc_result", id: rpc.id, ok: true, result })) {
        presence.send({
          type: "rpc_result",
          id: rpc.id,
          ok: false,
          error: "desktop send failed",
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      presence.send({ type: "rpc_result", id: rpc.id, ok: false, error: message });
    }
  }

  private async runMethod(
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    switch (method) {
      case "list_visits":
        return { visits: this.listVisits() };
      case "pull_history":
        return this.pullHistory(params);
      case "prompt":
        return this.runPrompt(params);
      case "resolve_ask":
        return this.resolveAsk(params);
      case "approve":
        return this.resolveApproval(params);
      case "resolve_shell":
        return this.resolveShell(params);
      case "list_pending_hitl":
        // Web 刷新后无 push 缓冲：拉本机未决 HITL 恢复 Dock
        return { items: this.listPendingHitl() };
      case "stop":
        return this.stopTurn(params);
      case "clear_context":
        return this.clearVisitContext(params);
      default:
        throw new Error(`unknown method: ${method}`);
    }
  }

  /** 当前用户未决 Ask / Approval / ShellHang，形状与 hitl_wait.request 一致 */
  private listPendingHitl(): Array<{ kind: string; request: Record<string, unknown> }> {
    const { askUser, approvals, shellHang, userId } = this.deps;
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

  private listVisits(): Array<Record<string, unknown>> {
    const { userDataRoot, userId, chats, askUser, approvals, shellHang } = this.deps;
    const state = (() => {
      try {
        return readState(userDataRoot, userId);
      } catch {
        return {
          previews: {} as Record<string, string>,
          lastActiveAt: {} as Record<string, number>,
          unread: {} as Record<string, number>,
        };
      }
    })();
    // 待答 HITL 的 agent：对齐 Desktop 审批/提问置顶（含 shell_hang）
    const hitlAgents = new Set<string>();
    for (const req of askUser.listPending(userId)) hitlAgents.add(req.agentId);
    for (const req of approvals.listPending(userId)) hitlAgents.add(req.agentId);
    for (const req of shellHang.listPending(userId)) hitlAgents.add(req.agentId);

    type VisitRow = {
      visit_id: string;
      agent_id: string;
      title: string;
      kind: string;
      busy: boolean;
      last_active_at: number;
      awaiting_hitl: boolean;
      unread: number;
      /** 侧栏末条截取；私聊来自 state.previews，群来自 lines */
      preview?: string;
      avatar_url?: string;
      faces?: Array<{ agent_id: string; avatar_url?: string }>;
      user_avatar_url?: string;
    };
    const out: VisitRow[] = [];
    const agentPreview = (id: string): string | undefined => {
      const text = state.previews[id];
      return text ? text : undefined;
    };
    try {
      const profile = readPersonalAssistantProfile(userDataRoot, userId);
      // 头像统一走 resolveRemoteAgentAvatar：大图 data URL 会撑爆 Gateway 帧
      const avatar = resolveRemoteAgentAvatar(userDataRoot, userId, PERSONAL_ASSISTANT_ID);
      const preview = agentPreview(PERSONAL_ASSISTANT_ID);
      out.push({
        visit_id: PERSONAL_ASSISTANT_ID,
        agent_id: PERSONAL_ASSISTANT_ID,
        title: profile.name || "Personal assistant",
        kind: "personal",
        busy: chats.busy(userId, PERSONAL_ASSISTANT_ID, "personal"),
        last_active_at: state.lastActiveAt[PERSONAL_ASSISTANT_ID] ?? 0,
        awaiting_hitl: hitlAgents.has(PERSONAL_ASSISTANT_ID),
        unread: state.unread[PERSONAL_ASSISTANT_ID] ?? 0,
        ...(preview ? { preview } : {}),
        ...(avatar ? { avatar_url: avatar } : {}),
      });
    } catch {
      /* 无私人助理配置时仍可列其它 Agent */
    }
    for (const agent of listDiskSyncedAgents(userDataRoot, userId)) {
      const avatar = resolveRemoteAgentAvatar(userDataRoot, userId, agent.agentId);
      const preview = agentPreview(agent.agentId);
      out.push({
        visit_id: agent.agentId,
        agent_id: agent.agentId,
        // 与 Desktop 侧栏一致：备注优先，否则名片 name（instance 字段，不猜 SYSTEM）
        title: agent.remark || agent.name,
        kind: "recruited",
        busy: chats.busy(userId, agent.agentId, "recruited"),
        last_active_at: state.lastActiveAt[agent.agentId] ?? 0,
        awaiting_hitl: hitlAgents.has(agent.agentId),
        unread: state.unread[agent.agentId] ?? 0,
        ...(preview ? { preview } : {}),
        ...(avatar ? { avatar_url: avatar } : {}),
      });
    }
    // 本机 Agent 与招募 Agent 同属一对一会话，远程操控要能切过去
    for (const agent of listLocalAgents(userDataRoot, userId)) {
      // loc-* 出厂图常 400KB+ PNG；禁止直接塞 agent.avatarUrl data URL
      const avatar = resolveRemoteAgentAvatar(userDataRoot, userId, agent.agentId);
      const preview = agentPreview(agent.agentId);
      out.push({
        visit_id: agent.agentId,
        agent_id: agent.agentId,
        title: agent.name,
        kind: "local",
        busy: chats.busy(userId, agent.agentId, "local"),
        last_active_at: state.lastActiveAt[agent.agentId] ?? 0,
        awaiting_hitl: hitlAgents.has(agent.agentId),
        unread: state.unread[agent.agentId] ?? 0,
        ...(preview ? { preview } : {}),
        ...(avatar ? { avatar_url: avatar } : {}),
      });
    }
    // 群：规格要求 /app 可见该机全部 Agent 与群
    const groupTurns = this.deps.groupTurns;
    if (groupTurns) {
      const hitlGroups = new Set<string>();
      for (const req of askUser.listPending(userId)) {
        if (req.groupId) hitlGroups.add(req.groupId);
      }
      for (const req of approvals.listPending(userId)) {
        if (req.groupId) hitlGroups.add(req.groupId);
      }
      for (const req of shellHang.listPending(userId)) {
        if (req.groupId) hitlGroups.add(req.groupId);
      }
      const userAvatar = resolveRemoteUserAvatar(userDataRoot, userId);
      for (const room of groupTurns.list(userId)) {
        const unreadKey = `group-${room.id}`;
        const faces = resolveRemoteGroupFaces(userDataRoot, userId, room.members);
        const fallback =
          state.lastActiveAt[unreadKey] ?? state.lastActiveAt[room.id] ?? 0;
        const preview = remoteGroupPreview(room.lines);
        // 群活跃时间跟 Desktop 一样看最后可见消息，不跟私聊混排
        out.push({
          visit_id: room.id,
          agent_id: room.id,
          title: room.title || room.id,
          kind: "group",
          // 与 Desktop groupIsWorking 对齐：只看 phase，避免 holderSpeaking 脏位把 /app 卡在 working
          busy: room.phase === "holding" || room.phase === "task",
          last_active_at: remoteGroupActivityAt(room.lines, fallback),
          awaiting_hitl: hitlGroups.has(room.id),
          unread: state.unread[unreadKey] ?? 0,
          ...(preview ? { preview } : {}),
          faces,
          ...(userAvatar ? { user_avatar_url: userAvatar } : {}),
        });
      }
    }
    return rankRemoteVisits(out);
  }

  private async pullHistory(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const agentId = String(params.agent_id ?? params.visit_id ?? "").trim();
    if (!agentId) throw new Error("agent_id required");
    const limit = Math.min(Math.max(Number(params.limit) || 40, 1), 100);
    const beforeId =
      typeof params.before_id === "string" && params.before_id.trim()
        ? params.before_id.trim()
        : undefined;
    const kind = String(params.kind ?? "").trim();
    if (kind === "group" || this.isGroupVisit(agentId)) {
      return this.pullGroupHistory(agentId, limit, beforeId);
    }
    // 私人助理落在 users/<id>/personal-assistant，不能走 visitSession 的 agents/ 路径
    const pageOpts = { limit, ...(beforeId ? { beforeId } : {}) };
    const page =
      agentId === PERSONAL_ASSISTANT_ID
        ? await readPersonalHistoryPage(this.deps.userDataRoot, this.deps.userId, pageOpts)
        : await readHistoryPage(this.deps.userDataRoot, this.deps.userId, agentId, pageOpts);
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

  private pullGroupHistory(
    groupId: string,
    limit: number,
    beforeId?: string,
  ): Record<string, unknown> {
    const groupTurns = this.deps.groupTurns;
    if (!groupTurns) throw new Error("groups unavailable");
    const { userDataRoot, userId } = this.deps;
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

  private async runPrompt(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const agentId = String(params.agent_id ?? params.visit_id ?? "").trim();
    const text = String(params.text ?? "").trim();
    if (!agentId) throw new Error("agent_id required");
    if (!text) throw new Error("text required");
    if (text.length > 32_000) throw new Error("text too long");
    const kind = String(params.kind ?? "").trim();
    if (kind === "group" || this.isGroupVisit(agentId)) {
      return this.runGroupPrompt(agentId, text);
    }
    const visit = this.resolveVisit(agentId);
    const model = resolveVisitModelConfig(this.deps.userDataRoot, visit);
    const stream = await this.deps.chats.promptStream(visit, model, text);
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

  private runGroupPrompt(groupId: string, text: string): Record<string, unknown> {
    const groupTurns = this.deps.groupTurns;
    if (!groupTurns) throw new Error("groups unavailable");
    const token = this.deps.presence.getAccountToken?.();
    if (token && this.deps.bindAuth) {
      this.deps.bindAuth(this.deps.userId, token);
    }
    groupTurns.post(this.deps.userId, groupId, text);
    // 群回合异步跑；先回报 accepted，后续靠刷新 / turn 事件拉历史
    return { accepted: true, agent_id: groupId };
  }

  private resolveAsk(params: Record<string, unknown>): Record<string, unknown> {
    const id = String(params.id ?? "").trim();
    if (!id) throw new Error("id required");
    const answer = params.answer as AskUserAnswer | undefined;
    if (!answer || typeof answer !== "object") throw new Error("answer required");
    const pending = this.deps.askUser
      .listPending(this.deps.userId)
      .find((row) => row.id === id);
    if (!this.deps.askUser.answer(id, answer)) throw new Error("ask request expired");
    // 通知 Desktop 订户 pullAttention，收掉本机 AskUser Dock
    this.bumpHitlResolved(pending?.agentId, "ask_user");
    return { answered: true };
  }

  private resolveApproval(params: Record<string, unknown>): Record<string, unknown> {
    const id = String(params.id ?? "").trim();
    if (!id) throw new Error("id required");
    const allow = params.allow === true;
    const scope =
      params.scope === "session" || params.scope === "agent" || params.scope === "once"
        ? params.scope
        : "once";
    const pending = this.deps.approvals
      .listPending(this.deps.userId)
      .find((row) => row.id === id);
    if (!this.deps.approvals.decide(id, allow, scope)) throw new Error("approval expired");
    this.bumpHitlResolved(pending?.agentId, "approval");
    return { decided: true };
  }

  private resolveShell(params: Record<string, unknown>): Record<string, unknown> {
    const id = String(params.id ?? "").trim();
    if (!id) throw new Error("id required");
    const action = params.action;
    if (action !== "kill" && action !== "wait" && action !== "bg") {
      throw new Error("action must be kill|wait|bg");
    }
    const pending = this.deps.shellHang
      .listPending(this.deps.userId)
      .find((row) => row.id === id);
    if (!this.deps.shellHang.decide(id, action)) throw new Error("shell hang expired");
    this.bumpHitlResolved(pending?.agentId, "shell_hang");
    return { decided: true };
  }

  /** 远程已决 → turn-progress dirty，Desktop 刷 attention 清 Dock */
  private bumpHitlResolved(agentId: string | undefined, _kind: RemoteHitlKind): void {
    const aid = (agentId ?? "").trim();
    if (!aid) return;
    this.deps.chats.markTurnDirty?.(this.deps.userId, aid, "prompt");
  }

  private async stopTurn(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const agentId = String(params.agent_id ?? params.visit_id ?? "").trim();
    if (!agentId) throw new Error("agent_id required");
    const kind = String(params.kind ?? "").trim();
    if (kind === "group" || this.isGroupVisit(agentId)) {
      const groupTurns = this.deps.groupTurns;
      if (!groupTurns) throw new Error("groups unavailable");
      await groupTurns.stop(this.deps.userId, agentId);
      return { stopped: true };
    }
    await this.deps.chats.abort(this.deps.userId, agentId, this.visitKind(agentId));
    return { stopped: true };
  }

  /** 对齐 Desktop「新对话」：清上下文、停回合、清 session 级审批 */
  private async clearVisitContext(
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const agentId = String(params.agent_id ?? params.visit_id ?? "").trim();
    if (!agentId) throw new Error("agent_id required");
    const kindHint = String(params.kind ?? "").trim();
    if (kindHint === "group" || this.isGroupVisit(agentId)) {
      const groupTurns = this.deps.groupTurns;
      if (!groupTurns) throw new Error("groups unavailable");
      await groupTurns.clearContext(this.deps.userId, agentId);
      this.emitVisitListDelta();
      return { cleared: true, visit_id: agentId };
    }
    const kind = this.visitKind(agentId);
    await this.deps.chats.abort(this.deps.userId, agentId, kind);
    if (kind === "personal") {
      clearPersonalContext(this.deps.userDataRoot, this.deps.userId);
    } else {
      clearContext(this.deps.userDataRoot, this.deps.userId, agentId);
    }
    try {
      setAgentPreview(this.deps.userDataRoot, this.deps.userId, agentId, "");
    } catch {
      /* state 损坏不挡清会话 */
    }
    this.deps.chats.release(this.deps.userId, agentId, kind);
    this.deps.approvals.clearSessionAllow(this.deps.userId, agentId);
    this.emitVisitListDelta();
    return { cleared: true, visit_id: agentId };
  }

  private isGroupVisit(visitId: string): boolean {
    const groupTurns = this.deps.groupTurns;
    if (!groupTurns) return false;
    try {
      return groupTurns.list(this.deps.userId).some((room) => room.id === visitId);
    } catch {
      return false;
    }
  }

  private visitKind(agentId: string): Visit["kind"] {
    if (agentId === PERSONAL_ASSISTANT_ID) return "personal";
    if (isLocalAgentId(agentId)) return "local";
    return "recruited";
  }

  private resolveVisit(agentId: string): Visit {
    const { userDataRoot, userId } = this.deps;
    const kind = this.visitKind(agentId);
    if (kind === "personal") return personalAssistantVisit(userDataRoot, userId);
    if (kind === "local") return localAgentVisit(userDataRoot, userId, agentId);
    const visit = Runtime.openDiskVisit(userDataRoot, userId, agentId);
    if (!visit) throw new Error("visit not found");
    return visit;
  }
}

function serializeAsk(req: AskUserRequest): Record<string, unknown> {
  return {
    id: req.id,
    agent_id: req.agentId,
    tool_call_id: req.toolCallId,
    questions: req.questions,
    ...(req.groupId ? { group_id: req.groupId } : {}),
  };
}

function serializeApproval(req: {
  id: string;
  agentId: string;
  toolName: string;
  toolCallId: string;
  args: unknown;
  groupId?: string;
}): Record<string, unknown> {
  return {
    id: req.id,
    agent_id: req.agentId,
    tool_name: req.toolName,
    tool_call_id: req.toolCallId,
    args: req.args,
    ...(req.groupId ? { group_id: req.groupId } : {}),
  };
}

function serializeShellHang(req: {
  id: string;
  agentId: string;
  toolName: string;
  command: string;
  elapsedMs: number;
  groupId?: string;
}): Record<string, unknown> {
  return {
    id: req.id,
    agent_id: req.agentId,
    tool_name: req.toolName,
    command: req.command,
    elapsed_ms: req.elapsedMs,
    ...(req.groupId ? { group_id: req.groupId } : {}),
  };
}
