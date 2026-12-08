/**
 * 一对一会话 HITL 与 attention 对齐：
 * Web 远程已决时 attention 会丢掉该 id，要清掉本机 Dock；
 * 流式本机刚挂上、尚未进 attention 的条目不能误杀（否则 e2e / 脉冲空窗会闪一下就没）。
 */

export type VisitHitlAttentionItem = {
  id: string;
  agentId: string;
  groupId?: string;
};

export type VisitHitlLocalEntry = {
  id: string;
};

/** 当前 attention 里一对一（无 groupId）的 HITL id 集合。 */
export function visitHitlLiveIds(
  attentionItems: ReadonlyArray<VisitHitlAttentionItem>,
): Set<string> {
  return new Set(attentionItems.filter((item) => !item.groupId).map((item) => item.id));
}

export type StaleVisitHitlOptions = {
  /**
   * 已空闲的 agent：流内刚挂上、attention 从未列出的 Dock 也可清掉，
   * 避免回合已结束仍留审批/问卷浮层（脉冲空窗只在 busy 时保护）。
   */
  idleAgentIds?: ReadonlySet<string>;
};

/**
 * 返回本机 Dock 里已过期、应从 attention 清掉的 agentId 列表。
 * - 上一帧 attention 见过、这一帧没了 → 清（远程已决）
 * - 从未进过 attention：仅当调用方显式传入 idleAgentIds（busy 下降沿）才清；
 *   勿在每帧 pulse 把「当前不 busy」当成 idle——慢机上空 pulse 会拆掉刚挂上的流内 Dock。
 */
export function staleVisitHitlAgentIds(
  local: Readonly<Record<string, VisitHitlLocalEntry | undefined>>,
  attentionItems: ReadonlyArray<VisitHitlAttentionItem>,
  previouslySeenIds: ReadonlySet<string>,
  options?: StaleVisitHitlOptions,
): string[] {
  const liveIds = visitHitlLiveIds(attentionItems);
  const idleAgentIds = options?.idleAgentIds;
  const stale: string[] = [];
  for (const [agentId, entry] of Object.entries(local)) {
    if (!entry) continue;
    if (liveIds.has(entry.id)) continue;
    if (!previouslySeenIds.has(entry.id)) {
      if (!idleAgentIds?.has(agentId)) continue;
    }
    stale.push(agentId);
  }
  return stale;
}
