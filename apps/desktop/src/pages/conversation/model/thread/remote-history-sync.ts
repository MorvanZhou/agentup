/**
 * 远程 / 旁路回合靠 `/turn-progress` 刷历史；
 * 本机 AISDKChat 正占 `/prompt` 流时勿 reload，避免冲掉流式 UI。
 *
 * dirty 在工具环里高频：本回合**第一次** dirty 可 bump epoch，把用户气泡并进 AISDKChat；
 * 之后只合盘 + attention，禁止再 remount（否则 Composer/模型选择器风暴）。
 * 状态须放在 AgentThread 外（父级），因为 remount 会拆掉子树内的 flag。
 * done 再 bump 一次并清 flag。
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
