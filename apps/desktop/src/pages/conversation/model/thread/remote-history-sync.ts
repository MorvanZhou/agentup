/**
 * 远程 / 旁路回合靠 `/turn-progress` 刷历史；
 * 本机 AISDKChat 正占 `/prompt` 流时勿 reload，避免冲掉流式 UI。
 *
 * dirty 在工具环里高频：本回合**第一次** dirty 可 bump epoch，把用户气泡并进 AISDKChat；
 * 之后只合盘 + attention，禁止再 remount（否则 Composer/模型选择器风暴）。
 * 状态须放在 AgentThread 外（父级），因为 remount 会拆掉子树内的 flag。
 * done 再 bump 一次并清 flag。
 *
 * 另：切入会话须 force 重拉——Web 写盘后 Desktop `loaded` 缓存可能仍是旧空页，
 * 且未挂载线程订不到 turn-progress。busy 从有→无也要 force（漏订时的兜底）。
 */

export type TurnProgressSyncKind = "dirty" | "done";

/** dirty 防抖：合并工具环里连发的 progress */
export const TURN_PROGRESS_DIRTY_RELOAD_DEBOUNCE_MS = 500;

export function shouldReloadHistoryFromTurnProgress(streamRunning: boolean): boolean {
  return !streamRunning;
}

/**
 * @param alreadyRemountedForTurn 本回合是否已为 dirty 做过一次 epoch remount（父级 Set）
 */
export function shouldBumpEpochForTurnProgress(
  kind: TurnProgressSyncKind,
  alreadyRemountedForTurn: boolean,
): boolean {
  if (kind === "done") return true;
  return !alreadyRemountedForTurn;
}

/** 切入任一会话：必须 force，否则 loaded 短路会吞掉 Web/旁路已落盘的新消息。 */
export function shouldForceHistoryLoadOnSelect(): boolean {
  return true;
}

/** attention busy 消失的 agent：漏订 turn-progress 时仍要刷历史。 */
export function agentIdsFreedFromBusy(previous: string[], next: string[]): string[] {
  const still = new Set(next.filter(Boolean));
  return previous.filter((id) => Boolean(id) && !still.has(id));
}
