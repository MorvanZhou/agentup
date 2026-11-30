/**
 * 定时任务完成未读红点：与单聊/群聊共用 `state.unread` 持久化表。
 * 键名以 `schedule-` 开头并只含字母数字与单连字符，严格兼容 runtime `state.json` 的 `AGENT_ID` 校验。
 */

export const SCHEDULE_UNREAD_PREFIX = "schedule-";

export function scheduleUnreadKey(scheduleId: string): string {
  const safe = scheduleId
    .trim()
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return safe ? `${SCHEDULE_UNREAD_PREFIX}${safe}` : "";
}

export function isScheduleUnreadKey(key: string): boolean {
  return key.startsWith(SCHEDULE_UNREAD_PREFIX) && key.length > SCHEDULE_UNREAD_PREFIX.length;
}

export function readScheduleUnread(
  unread: Record<string, number> | undefined,
  scheduleId: string,
): number {
  if (!unread || !scheduleId) return 0;
  const key = scheduleUnreadKey(scheduleId);
  if (!key) return 0;
  const raw = unread[key];
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.floor(raw);
}

/** 所有定时任务未读完成次数之和（供主导航「定时任务」图标红点展示）。 */
export function totalScheduleUnread(
  unread: Record<string, number> | undefined,
): number {
  if (!unread) return 0;
  let sum = 0;
  for (const [key, count] of Object.entries(unread)) {
    if (!isScheduleUnreadKey(key)) continue;
    if (typeof count === "number" && Number.isFinite(count) && count > 0) {
      sum += Math.floor(count);
    }
  }
  return sum;
}

/**
 * 清理已被删除的定时任务遗留的孤儿 `schedule-*` 未读键。
 * 若没有孤儿键则返回 `null`，避免无意义触发 `POST /state`。
 */
export function pruneOrphanScheduleUnread(
  unread: Record<string, number>,
  validScheduleIds: Iterable<string>,
): Record<string, number> | null {
  const validKeys = new Set<string>();
  for (const id of validScheduleIds) {
    const key = scheduleUnreadKey(id);
    if (key) validKeys.add(key);
  }
  let dirty = false;
  const next: Record<string, number> = {};
  for (const [key, count] of Object.entries(unread)) {
    if (isScheduleUnreadKey(key) && !validKeys.has(key)) {
      dirty = true;
      continue;
    }
    next[key] = count;
  }
  return dirty ? next : null;
}
