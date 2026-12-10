/**
 * 父 SDK / 外部回合空闲续命：同步委托、平台首装等无厂商消息时，
 * 用子任务活动 bump 父 idle，避免假「空闲超时」。
 */

type Bump = () => void;

const bumps = new Map<string, Set<Bump>>();

/** userId + agentId → 登记键。 */
export function turnIdleKey(userId: string, agentId: string): string {
  return `${userId}\0${agentId}`;
}

/** 父回合登记 bumpIdle；回合结束必须 unregister。 */
export function registerTurnIdleBump(key: string, bump: Bump): () => void {
  let set = bumps.get(key);
  if (!set) {
    set = new Set();
    bumps.set(key, set);
  }
  set.add(bump);
  return () => {
    const current = bumps.get(key);
    if (!current) return;
    current.delete(bump);
    if (current.size === 0) bumps.delete(key);
  };
}

/** 子任务 / 准备态有活动时调用，续父空闲窗。 */
export function notifyTurnIdleActivity(key: string): void {
  const set = bumps.get(key);
  if (!set || set.size === 0) return;
  for (const bump of set) {
    try {
      bump();
    } catch {
      // 旁路续命失败不影响执行
    }
  }
}

export function notifyTurnIdleActivityFor(
  userId: string | undefined,
  agentId: string | undefined,
): void {
  if (!userId || !agentId) return;
  notifyTurnIdleActivity(turnIdleKey(userId, agentId));
}

/** 单测清空。 */
export function resetTurnIdleActivityForTests(): void {
  bumps.clear();
}
