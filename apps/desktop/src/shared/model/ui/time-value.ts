/** HH:mm 解析与规范化：定时任务时间控件共用。 */

export type TimeParts = { hour: number; minute: number };

function clampInt(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function pad2(n: number): string {
  return String(clampInt(n, 0, 99)).padStart(2, "0");
}

/** 非法或缺段时回落 09:00，避免控件空白。 */
export function parseTimeValue(raw: string, fallback: TimeParts = { hour: 9, minute: 0 }): TimeParts {
  const match = /^(\d{1,2}):(\d{1,2})$/.exec(String(raw ?? "").trim());
  if (!match) return { ...fallback };
  return {
    hour: clampInt(Number(match[1]), 0, 23),
    minute: clampInt(Number(match[2]), 0, 59),
  };
}

export function formatTimeValue(hour: number, minute: number): string {
  return `${pad2(clampInt(hour, 0, 23))}:${pad2(clampInt(minute, 0, 59))}`;
}

export const HOUR_VALUES: readonly number[] = Array.from({ length: 24 }, (_, i) => i);
export const MINUTE_VALUES: readonly number[] = Array.from({ length: 60 }, (_, i) => i);

/**
 * 把选中项滚到列表可视区中部；只改 list.scrollTop，避免 scrollIntoView 拖动祖先。
 * @returns 实际写入的 scrollTop（便于单测）
 */
export function scrollSelectedTimeOption(
  list: {
    scrollTop: number;
    getBoundingClientRect: () => { top: number; height: number };
    querySelector: (selector: string) => { getBoundingClientRect: () => { top: number; height: number } } | null;
  } | null,
): number | null {
  if (!list) return null;
  const selected = list.querySelector('[aria-selected="true"]');
  if (!selected) return null;
  const listRect = list.getBoundingClientRect();
  const itemRect = selected.getBoundingClientRect();
  const delta = itemRect.top + itemRect.height / 2 - (listRect.top + listRect.height / 2);
  list.scrollTop += delta;
  return list.scrollTop;
}
