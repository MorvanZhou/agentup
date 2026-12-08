/**
 * 远程操控中继：桌面 outbound WS 上的 event 上报与 rpc 落地。
 * 首期：list_visits / pull_history / prompt / resolve_ask / approve / resolve_shell / stop / clear_context；
 * 会话模型：get_session_model / set_session_model（只切本机已启用模型，不传密钥）；
 * 事件：turn_complete / hitl_wait / hitl_resolved / visit_list_delta。
 */

import { PERSONAL_ASSISTANT_ID } from "../../../local/assistant/personal-assistant.js";
import {
  bumpUnread,
  clearUnread,
  setAgentPreview,
  touchLastActiveAt,
} from "../../../local/user/state.js";
import { subscribeSessionModelChanged } from "../../../session/model/notify.js";
import {
  readHistoryPage,
  readPersonalHistoryPage,
} from "../../../session/history/history.js";
import type { RemoteHitlKind } from "../hitl-kinds.js";
import { lastRemoteHistoryPreview } from "../visit-preview.js";
import { remoteUnreadStateKey } from "./constants.js";
import {
  clearVisitContext,
  pullHistory,
  runPrompt,
  stopTurn,
} from "./history-prompt.js";
import {
  fanoutHitlResolved as emitHitlResolved,
  listPendingHitl,
  resolveApproval,
  resolveAsk,
  resolveShell,
} from "./hitl.js";
import { listRemoteVisits } from "./list-visits.js";
import {
  serializeApproval,
  serializeAsk,
  serializeShellHang,
} from "./serialize-hitl.js";
import {
  getRemoteSessionModel,
  setRemoteGroupModelMode,
  setRemoteSessionModel,
} from "./session-model.js";
import type { RemoteConsoleRelayDeps, RpcFrame } from "./types.js";

export class RemoteConsoleRelay {
  private readonly deps: RemoteConsoleRelayDeps;
  private unsubAsk: (() => void) | null = null;
  private unsubApproval: (() => void) | null = null;
  private unsubShell: (() => void) | null = null;
  private unsubAskResolved: (() => void) | null = null;
  private unsubApprovalResolved: (() => void) | null = null;
  private unsubShellResolved: (() => void) | null = null;
  private unsubProgress: (() => void) | null = null;
  private unsubSessionModel: (() => void) | null = null;
  private stopped = false;
  /** /app 当前打开的 visit；用于回合结束是否 +1 未读 */
  private focusedVisitId: string | null = null;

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
    // 订 broker 已决：Desktop HTTP 与 Relay RPC 共用，避免单向同步漏反向
    this.unsubAskResolved =
      askUser.subscribeResolved?.((event) => {
        if (event.request.userId !== userId) return;
        this.fanoutHitlResolved("ask_user", event.request);
      }) ?? null;
    this.unsubApprovalResolved =
      approvals.subscribeResolved?.((event) => {
        if (event.request.userId !== userId) return;
        this.fanoutHitlResolved("approval", event.request);
      }) ?? null;
    this.unsubShellResolved =
      shellHang.subscribeResolved?.((event) => {
        if (event.request.userId !== userId) return;
        this.fanoutHitlResolved("shell_hang", event.request);
      }) ?? null;
    this.unsubProgress = chats.subscribeTurnProgress(userId, (event) => {
      if (event.type !== "done") return;
      // 先落 lastActiveAt + preview，再发 turn_complete / delta，避免 /app 副标题空一拍
      void this.onAgentTurnDone(event.agentId);
    });
    // Desktop HTTP 改模型 → 推 Web 立刻重拉；本机 RPC 自改也会 bump epoch 给 Desktop pulse
    this.unsubSessionModel = subscribeSessionModelChanged((change) => {
      if (this.stopped || change.userId !== userId) return;
      presence.send({
        type: "event",
        event: "session_model_changed",
        visit_id: change.visitId,
        agent_id: change.visitId,
        kind: change.kind,
        ...(change.memberAgentId ? { member_agent_id: change.memberAgentId } : {}),
      });
    });
  }

  /** 单聊回合结束：写排序时间 / 预览 / 非聚焦未读，再通知薄客户端。 */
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
    // 对齐 Desktop：非当前打开会话才 +1；无 focus 时不写（避免冷启动误标）
    if (this.focusedVisitId && this.focusedVisitId !== agentId) {
      try {
        bumpUnread(userDataRoot, userId, agentId);
      } catch {
        /* unread 写失败不挡 turn_complete */
      }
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
      const visits = listRemoteVisits(this.deps).map((row) => ({
        visit_id: row.visit_id,
        title: row.title,
        kind: row.kind,
        status: row.busy ? "running" : row.awaiting_hitl ? "waiting" : "idle",
        busy: row.busy,
        awaiting_hitl: row.awaiting_hitl,
        last_active_at: row.last_active_at,
        unread: row.unread,
        ...(row.hitl_kind ? { hitl_kind: row.hitl_kind } : {}),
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
    this.unsubAskResolved?.();
    this.unsubApprovalResolved?.();
    this.unsubShellResolved?.();
    this.unsubProgress?.();
    this.unsubSessionModel?.();
    this.unsubAsk = null;
    this.unsubApproval = null;
    this.unsubShell = null;
    this.unsubAskResolved = null;
    this.unsubApprovalResolved = null;
    this.unsubShellResolved = null;
    this.unsubProgress = null;
    this.unsubSessionModel = null;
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
        return { visits: listRemoteVisits(this.deps) };
      case "pull_history":
        return pullHistory(this.deps, params);
      case "prompt":
        return runPrompt(this.deps, params);
      case "resolve_ask":
        return resolveAsk(this.deps, params);
      case "approve":
        return resolveApproval(this.deps, params);
      case "resolve_shell":
        return resolveShell(this.deps, params);
      case "list_pending_hitl":
        // Web 刷新后无 push 缓冲：拉本机未决 HITL 恢复 Dock
        return { items: listPendingHitl(this.deps) };
      case "stop":
        return stopTurn(this.deps, params);
      case "clear_context":
        return clearVisitContext(this.deps, params, () => this.emitVisitListDelta());
      case "focus_visit":
        // 打开会话：记焦点 + 清未读，供回合结束判断是否 bump
        return this.focusVisit(params);
      case "get_session_model":
        // /app Composer：列本机已启用模型 + 当前会话选择（无密钥）
        return getRemoteSessionModel(this.deps, params);
      case "set_session_model":
        return setRemoteSessionModel(this.deps, params);
      case "set_group_model_mode":
        // 群：全员共用 / 各用各的；不改成员一对一模型本身
        return setRemoteGroupModelMode(this.deps, params);
      default:
        throw new Error(`unknown method: ${method}`);
    }
  }

  private focusVisit(params: Record<string, unknown>): Record<string, unknown> {
    const visitId = String(params.visit_id ?? params.agent_id ?? "").trim();
    if (!visitId) throw new Error("visit_id required");
    const kindHint = String(params.kind ?? "").trim();
    const row = listRemoteVisits(this.deps).find((item) => item.visit_id === visitId);
    const kind = kindHint || String(row?.kind ?? "");
    this.focusedVisitId = visitId;
    const unreadKey = remoteUnreadStateKey(visitId, kind);
    try {
      clearUnread(this.deps.userDataRoot, this.deps.userId, unreadKey);
    } catch {
      /* state 损坏仍记住焦点 */
    }
    this.emitVisitListDelta();
    return { focused: true, visit_id: visitId };
  }

  /**
   * 任一端已决 → Web hitl_resolved + Desktop turn dirty + 列表 delta。
   * HTTP `/approvals` 与 RPC `approve` 都必须走到这里（订 broker，勿只写在 resolve*）。
   */
  private fanoutHitlResolved(
    kind: RemoteHitlKind,
    request: { id: string; agentId: string; groupId?: string },
  ): void {
    emitHitlResolved(this.deps, {
      stopped: this.stopped,
      kind,
      request,
      emitVisitListDelta: () => this.emitVisitListDelta(),
    });
  }
}
