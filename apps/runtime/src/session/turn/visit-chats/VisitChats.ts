import type { UIMessageChunk } from "ai";

import type { ModelConfig } from "../../../config/load.js";
import { getProviderTemplate } from "../../../config/provider-templates.js";
import type { UiLocale } from "../../../i18n/locale.js";
import type { Visit } from "../../../package/sync.js";
import type { PromptAttachment } from "../../workspace/attachments.js";
import type { DelegationService } from "../../delegation/index.js";
import type { ApprovalBroker } from "../../hitl/approval/index.js";
import type { ShellHangBroker } from "../../hitl/shell-hang/index.js";
import { expandSkillReferences } from "../../skills/expand.js";
import type { AskUserBroker } from "../../tools/index.js";
import { AsyncWakeBroker, type AsyncWakeItem } from "../../wake/index.js";
import type { BusyTurnInfo, BusyTurnPhase } from "../busy-turn.js";
import type { FollowUpItem } from "../follow-up-queue.js";
import { visitKey } from "../helpers.js";
import { openPromptSession } from "../open.js";
import { TurnStreamHub } from "../turn-stream-hub.js";
import {
  ChatBusy,
  type PromptRewind,
  type PromptSession,
  type VisitChatsWakeDeps,
} from "../types.js";
import { drainFollowUps as drainFollowUpsImpl } from "./drain-follow-ups.js";
import type { VisitChatsHost } from "./host.js";
import { runPromptStream } from "./prompt-stream.js";
import { disposeSlotKey } from "./slot.js";
import type { FollowUpRef, Slot, TurnProgressEvent } from "./types.js";
import { runWakeTurn as runWakeTurnImpl } from "./wake-turn.js";

export class VisitChats implements VisitChatsHost {
  readonly sessions = new Map<string, Slot>();
  readonly wake: AsyncWakeBroker;
  /** 编排条：turn 阶段订阅（按 userId）。 */
  private readonly turnProgress = new Map<string, Set<(event: TurnProgressEvent) => void>>();
  /** wake 等无 prompt 客户端的回合：UIMessage 旁路流。 */
  readonly turnStreams = new TurnStreamHub();

  constructor(
    readonly open: (visit: Visit, model: ModelConfig) => Promise<PromptSession> = openPromptSession,
    readonly approvals?: ApprovalBroker,
    readonly askUser?: AskUserBroker,
    readonly delegation?: DelegationService,
    readonly wakeDeps?: VisitChatsWakeDeps,
    readonly shellHang?: ShellHangBroker,
  ) {
    this.wake = new AsyncWakeBroker(
      (input) => runWakeTurnImpl(this, input),
      (userId, agentId, kind) => this.busy(userId, agentId, kind),
    );
  }

  /**
   * 异步完成入队：父会话空闲则主动 wake 出一条助手回复；
   * 若用户先发言则并进该轮（nextTurn），不另开 turn。
   */
  enqueueAsyncWake(item: AsyncWakeItem): void {
    this.wake.enqueue(item);
  }

  busy(userId: string, agentId: string, kind: Visit["kind"] = "recruited"): boolean {
    return this.sessions.get(visitKey(userId, agentId, kind))?.busy === true;
  }

  /**
   * 本地 Agent App（SDK）接入没有原生 steer，只能用 followUp 队列；
   * API Key / Pi 原生走 Pi 自己的 steer，不排队（.cursor/skills/agentup-sdk-adapter/references/follow-up.md）。
   */
  usesFollowUpQueue(model: ModelConfig): boolean {
    return getProviderTemplate(model.templateId)?.kind === "agent-sdk";
  }

  /**
   * API / Pi 原生接入：把用户新说的话插进正在跑的回合（Pi 原生 `steer`，§12.8）。
   * 与「abort + 重发」不同：已做的工作保留，不另起一条助手消息。
   * 会话没在跑 / 外部 agent 接入（没有原生 steer）/ 空文本 → `steered: false`，
   * 调用方按老路子（停止后重发）处理。
   */
  async steer(visit: Visit, model: ModelConfig, text: string): Promise<{ steered: boolean }> {
    const body = text.trim();
    const slot = this.sessions.get(visitKey(visit.userId, visit.agentId, visit.kind));
    if (!slot || !slot.busy || !body || !slot.session.steer) return { steered: false };
    // 本地 Agent App 没有原生 steer：那边是 followUp 队列（§12.8），别在这里插
    if (this.usesFollowUpQueue(model)) return { steered: false };
    const skills = slot.session.resourceLoader?.getSkills().skills ?? [];
    await slot.session.steer(expandSkillReferences(body, skills));
    return { steered: true };
  }

  private slotOf(ref: FollowUpRef): Slot | undefined {
    return this.sessions.get(visitKey(ref.userId, ref.agentId, ref.kind ?? "recruited"));
  }

  /** 入队。会话没在跑就抛错——调用方应该走正常 prompt，别把话悄悄吞掉。 */
  enqueueFollowUp(ref: FollowUpRef, text: string): FollowUpItem {
    const slot = this.slotOf(ref);
    if (!slot || !slot.busy) throw new Error("会话不在回复中，无需排队");
    return slot.followUps.enqueue(text);
  }

  listFollowUps(ref: FollowUpRef): FollowUpItem[] {
    return this.slotOf(ref)?.followUps.list() ?? [];
  }

  updateFollowUp(ref: FollowUpRef, id: string, text: string): FollowUpItem | null {
    return this.slotOf(ref)?.followUps.update(id, text) ?? null;
  }

  removeFollowUp(ref: FollowUpRef, id: string): boolean {
    return this.slotOf(ref)?.followUps.remove(id) ?? false;
  }

  promoteFollowUp(ref: FollowUpRef, id: string): boolean {
    return this.slotOf(ref)?.followUps.promote(id) ?? false;
  }

  clearFollowUps(ref: FollowUpRef): number {
    return this.slotOf(ref)?.followUps.clear() ?? 0;
  }

  /** 停止后由用户确认继续：显式恢复消费，避免与 abort 收尾竞态。 */
  resumeFollowUps(ref: FollowUpRef): boolean {
    const slot = this.slotOf(ref);
    if (!slot || slot.busy || slot.followUps.size === 0) return false;
    void this.drainFollowUps(slot.visit, slot.model).catch(() => undefined);
    return true;
  }

  /** 当前用户下主会话正在跑 turn 的 agentId（侧栏 working）。 */
  busyAgentIds(userId: string): string[] {
    return this.busyTurns(userId).map((item) => item.agentId);
  }

  /** 带阶段的 busy 快照（attention / 编排条）。 */
  busyTurns(userId: string): BusyTurnInfo[] {
    const turns: BusyTurnInfo[] = [];
    for (const [key, slot] of this.sessions) {
      if (!slot.busy) continue;
      const [uid, , agentId] = key.split("/");
      if (uid !== userId || !agentId) continue;
      turns.push({
        agentId,
        phase: slot.turnPhase ?? "prompt",
        sources: slot.wakeSources ? [...slot.wakeSources] : [],
      });
    }
    return turns;
  }

  /** 订阅某用户的 turn 进度（SSE dirty/done）。 */
  subscribeTurnProgress(
    userId: string,
    listener: (event: TurnProgressEvent) => void,
  ): () => void {
    const set = this.turnProgress.get(userId) ?? new Set();
    set.add(listener);
    this.turnProgress.set(userId, set);
    return () => {
      const current = this.turnProgress.get(userId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.turnProgress.delete(userId);
    };
  }

  /**
   * 旁路通知（远程 HITL 已决等）：让 Desktop `/turn-progress` 订户立刻 dirty，
   * 从而 pullAttention 收掉已解的 Dock。
   */
  markTurnDirty(userId: string, agentId: string, phase: BusyTurnPhase = "prompt"): void {
    const uid = userId.trim();
    const aid = agentId.trim();
    if (!uid || !aid) return;
    this.emitTurnProgress(uid, { type: "dirty", agentId: aid, phase });
  }

  emitTurnProgress(userId: string, event: TurnProgressEvent): void {
    const set = this.turnProgress.get(userId);
    if (!set) return;
    for (const listener of set) {
      try {
        listener(event);
      } catch {
        // 订阅方异常不阻断 turn
      }
    }
  }

  /** wake UIMessage 旁路：是否仍有可订阅流（含已关闭但有缓冲）。 */
  hasTurnStream(userId: string, agentId: string): boolean {
    const key = TurnStreamHub.key(userId, agentId);
    return this.turnStreams.isOpen(key) || this.turnStreams.hasBuffer(key);
  }

  isTurnStreamOpen(userId: string, agentId: string): boolean {
    return this.turnStreams.isOpen(TurnStreamHub.key(userId, agentId));
  }

  /**
   * 订阅 wake 等旁路 UIMessage chunk。
   * 晚订阅先回放；已关闭则只回放并 closed=true。
   */
  subscribeTurnStream(
    userId: string,
    agentId: string,
    listener: (chunk: UIMessageChunk) => void,
  ): { unsubscribe: () => void; closed: boolean } {
    return this.turnStreams.subscribe(TurnStreamHub.key(userId, agentId), listener);
  }

  /**
   * 用户停止 / 清上下文：中断 Pi 当前 turn，并等到 busy 解开。
   * 空闲时为 no-op。
   */
  async abort(userId: string, agentId: string, kind: Visit["kind"] = "recruited"): Promise<void> {
    const key = visitKey(userId, agentId, kind);
    const current = this.sessions.get(key);
    if (!current?.busy) return;
    current.stopRequested = true;
    current.turnAbort?.abort();
    await current.session.abort();
    if (current.turnDone) await current.turnDone;
  }

  release(userId: string, agentId: string, kind: Visit["kind"] = "recruited"): void {
    const key = visitKey(userId, agentId, kind);
    const current = this.sessions.get(key);
    if (!current) return;
    if (current.busy) throw new ChatBusy();
    this.disposeKey(key);
  }

  /** 私人助理资料 / skills / MCP / AGENTS.md 变更后只作废私人助理会话。 */
  invalidatePersonalAssistant(userId: string): void {
    this.invalidate(userId, "personal-assistant", "personal");
  }

  /** 作废指定 Visit 的内存会话（忙则标 stale）。 */
  invalidate(userId: string, agentId: string, kind: Visit["kind"] = "recruited"): void {
    const target = visitKey(userId, agentId, kind);
    const current = this.sessions.get(target);
    if (!current) return;
    if (current.busy) {
      current.stale = true;
      return;
    }
    this.disposeKey(target);
  }

  async promptStream(
    visit: Visit,
    model: ModelConfig,
    text: string,
    signal?: AbortSignal,
    rewind?: PromptRewind,
    attachments: readonly PromptAttachment[] = [],
    locale?: UiLocale | string | null,
  ) {
    return runPromptStream(this, visit, model, text, signal, rewind, attachments, locale);
  }

  drainFollowUps(visit: Visit, model: ModelConfig): Promise<void> {
    return drainFollowUpsImpl(this, visit, model);
  }

  disposeKey(key: string): void {
    disposeSlotKey(this.sessions, key);
  }
}
