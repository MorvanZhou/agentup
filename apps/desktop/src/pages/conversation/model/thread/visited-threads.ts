/**
 * 已打开过的会话线程挂载表。
 * 目标：空闲按 LRU 卸载（见 thread-lifecycle-upgrade）；busy/HITL/选中保护。
 * 顺序约定：下标越大越近（MRU 在末尾）。
 */

/** 空闲线程最多常驻个数（不含 selected / busy / HITL）。 */
export const DEFAULT_MAX_IDLE_VISITED = 2;

/** @deprecated 新路径用 touchVisited（会把重开的挪到 MRU）。 */
export function rememberVisited(visited: readonly string[], agentId: string): string[] {
  if (!agentId || visited.includes(agentId)) return [...visited];
  return [...visited, agentId];
}

/** 打开或再次选中：加入列表并把该 id 挪到 MRU 末尾。 */
export function touchVisited(visited: readonly string[], agentId: string): string[] {
  if (!agentId) return [...visited];
  const next = visited.filter((id) => id !== agentId);
  next.push(agentId);
  return next;
}

/** 解雇或列表变化时丢掉已卸载的线程键。 */
export function pruneVisited(visited: readonly string[], agentIds: ReadonlySet<string>): string[] {
  return visited.filter((id) => agentIds.has(id));
}

export type EvictIdleVisitedInput = {
  visited: readonly string[];
  selectedId: string | null | undefined;
  /** @deprecated 阶段 C 起非选中 busy 可卸；保留字段以免旧调用方炸掉，默认不再保护。 */
  busyAgentIds?: ReadonlySet<string>;
  hitlAgentIds: ReadonlySet<string>;
  /** 为 true 时仍保护 busy（仅过渡）；默认 false。 */
  protectBusy?: boolean;
  maxIdleKept?: number;
};

/**
 * 卸掉超额空闲线程；保护 selected / HITL（默认不保护非选中 busy，靠 Hub 再挂流）。
 * 不调用 chat.forget——只决定哪些 AgentThread 仍挂载。
 */
export function evictIdleVisited(input: EvictIdleVisitedInput): string[] {
  const maxIdle =
    input.maxIdleKept === undefined ? DEFAULT_MAX_IDLE_VISITED : Math.max(0, input.maxIdleKept);
  const selected = (input.selectedId ?? "").trim();
  const protectedIds = new Set<string>();
  if (selected) protectedIds.add(selected);
  if (input.protectBusy) {
    for (const id of input.busyAgentIds ?? []) {
      if (id) protectedIds.add(id);
    }
  }
  for (const id of input.hitlAgentIds) {
    if (id) protectedIds.add(id);
  }

  const idle = input.visited.filter((id) => !protectedIds.has(id));
  const keptIdle = new Set(idle.slice(Math.max(0, idle.length - maxIdle)));

  return input.visited.filter((id) => protectedIds.has(id) || keptIdle.has(id));
}

export type MountedThread = {
  agentId: string;
  epoch: number;
};

export function mountedThreads(
  visited: readonly string[],
  loadEpoch: Readonly<Record<string, number>>,
): MountedThread[] {
  return visited.map((agentId) => ({
    agentId,
    epoch: loadEpoch[agentId] ?? 0,
  }));
}
