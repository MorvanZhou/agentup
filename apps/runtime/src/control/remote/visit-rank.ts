/**
 * 远程 /app 会话列表排序：对齐 Desktop 侧栏分区
 * （群组区 → 私聊区；区内 HITL/未读置顶 → last_active_at 降序；私聊区私人助理第一）。
 */

export type RemoteVisitRankInput = {
  visit_id: string;
  kind: string;
  last_active_at: number;
  awaiting_hitl?: boolean;
  unread?: number;
};

/** 越小越靠前；无注意力需求为 99。对齐 desktop attentionPinRank。 */
export function remoteVisitAttentionPin(
  row: Pick<RemoteVisitRankInput, "awaiting_hitl" | "unread">,
): number {
  if (row.awaiting_hitl) return 0;
  if ((row.unread ?? 0) > 0) return 2;
  return 99;
}

/** 群消息时间：最后一条非 tool 行；没有则用 fallback（state.lastActiveAt）。 */
export function remoteGroupActivityAt(
  lines: Array<{ role?: string; at?: number }> | undefined,
  fallback = 0,
): number {
  let at = 0;
  for (const line of lines ?? []) {
    if (line.role === "tool") continue;
    const t = typeof line.at === "number" ? line.at : 0;
    if (t > at) at = t;
  }
  return at || fallback;
}

function rankWithinSection<T extends RemoteVisitRankInput>(
  visits: T[],
  options: { personalFirst: boolean },
): T[] {
  return visits
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      if (options.personalFirst) {
        const leftPersonal = left.row.kind === "personal";
        const rightPersonal = right.row.kind === "personal";
        if (leftPersonal && !rightPersonal) return -1;
        if (rightPersonal && !leftPersonal) return 1;
      }
      const leftPin = remoteVisitAttentionPin(left.row);
      const rightPin = remoteVisitAttentionPin(right.row);
      if (leftPin !== rightPin) return leftPin - rightPin;
      const delta = (right.row.last_active_at || 0) - (left.row.last_active_at || 0);
      return delta !== 0 ? delta : left.index - right.index;
    })
    .map((entry) => entry.row);
}

/**
 * 不改原数组。整表：群组在前、私聊在后；两区各自排序，不再混成一条时间线。
 */
export function rankRemoteVisits<T extends RemoteVisitRankInput>(visits: T[]): T[] {
  const groups: T[] = [];
  const directs: T[] = [];
  for (const row of visits) {
    if (row.kind === "group") groups.push(row);
    else directs.push(row);
  }
  return [
    ...rankWithinSection(groups, { personalFirst: false }),
    ...rankWithinSection(directs, { personalFirst: true }),
  ];
}
