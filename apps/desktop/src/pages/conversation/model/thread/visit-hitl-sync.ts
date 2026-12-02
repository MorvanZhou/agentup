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

/**
 * 返回本机 Dock 里已过期、应从 attention 清掉的 agentId 列表。
 * 只清「上一帧 attention 见过、这一帧没了」的 id。
 */
export function staleVisitHitlAgentIds(
  local: Readonly<Record<string, VisitHitlLocalEntry | undefined>>,
  attentionItems: ReadonlyArray<VisitHitlAttentionItem>,
  previouslySeenIds: ReadonlySet<string>,
): string[] {
  const liveIds = visitHitlLiveIds(attentionItems);
  const stale: string[] = [];
  for (const [agentId, entry] of Object.entries(local)) {
    if (!entry) continue;
    if (liveIds.has(entry.id)) continue;
    // 从未进过 attention：多半是本机 SSE 挂上的，等远程/脉冲认领后再谈清理
    if (!previouslySeenIds.has(entry.id)) continue;
    stale.push(agentId);
  }
  return stale;
}
