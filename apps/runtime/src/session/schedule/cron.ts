import { getTrigger } from "./triggers/registry.js";
import {
  ScheduleError,
  isConditionTrigger,
  isManualTrigger,
  isTimeTrigger,
  type ScheduleConditionTrigger,
  type ScheduleTrigger,
  type ScheduleTimeTrigger,
} from "./types.js";

/** 条件探针默认轮询间隔。 */
export const DEFAULT_CONDITION_INTERVAL = "1m";

const INTERVAL_RE = /^(\d+)\s*(m|h|d)$/i;
const MIN_INTERVAL_MS = 60_000;
const MAX_INTERVAL_MS = 365 * 24 * 60 * 60_000;

type ParsedCron = {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
};

export function defaultLocalTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && tz.trim()) return tz.trim();
  } catch {
    // ignore
  }
  return "UTC";
}

export function validateTimezone(timezone: string): string {
  const trimmed = timezone.trim();
  if (!trimmed) throw new ScheduleError("时区不能为空", 400);
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return trimmed;
  } catch {
    throw new ScheduleError(`无效的时区：${trimmed}`, 400);
  }
}

export function parseIntervalMs(expr: string): number {
  const match = INTERVAL_RE.exec(expr.trim());
  if (!match) {
    throw new ScheduleError("间隔表达式格式无效（示例：15m、1h、1d）", 400);
  }
  const amount = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  if (!Number.isInteger(amount) || amount < 1) {
    throw new ScheduleError("间隔数值必须为正整数", 400);
  }
  const unitMs = unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000;
  const ms = amount * unitMs;
  if (ms < MIN_INTERVAL_MS || ms > MAX_INTERVAL_MS) {
    throw new ScheduleError("间隔范围须在 1 分钟至 365 天之间", 400);
  }
  return ms;
}

export function parseCronExpression(expr: string): ParsedCron {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new ScheduleError("Cron 表达式须为标准 5 段（分 时 日 月 周）", 400);
  }
  const [minRaw, hourRaw, domRaw, monRaw, dowRaw] = fields as [string, string, string, string, string];
  const minutes = parseField(minRaw, 0, 59);
  const hours = parseField(hourRaw, 0, 23);
  const daysOfMonth = parseField(domRaw, 1, 31);
  const months = parseField(monRaw, 1, 12);
  const rawDow = parseField(dowRaw, 0, 7);
  const daysOfWeek = new Set<number>();
  for (const val of rawDow) {
    daysOfWeek.add(val === 7 ? 0 : val);
  }
  return {
    minutes,
    hours,
    daysOfMonth,
    months,
    daysOfWeek,
    domWildcard: domRaw.trim() === "*",
    dowWildcard: dowRaw.trim() === "*",
  };
}

function parseField(raw: string, min: number, max: number): Set<number> {
  const out = new Set<number>();
  const parts = raw.split(",");
  for (const partRaw of parts) {
    const part = partRaw.trim();
    if (!part) throw new ScheduleError(`Cron 字段无效：${raw}`, 400);
    const [rangePart, stepPart, extra] = part.split("/");
    if (extra !== undefined || !rangePart) {
      throw new ScheduleError(`Cron 字段无效：${raw}`, 400);
    }
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) {
      throw new ScheduleError(`Cron 步长无效：${raw}`, 400);
    }
    let start = min;
    let end = max;
    if (rangePart !== "*") {
      if (rangePart.includes("-")) {
        const [sRaw, eRaw, rest] = rangePart.split("-");
        if (rest !== undefined || !sRaw || !eRaw) {
          throw new ScheduleError(`Cron 区间无效：${raw}`, 400);
        }
        start = Number(sRaw);
        end = Number(eRaw);
      } else {
        start = Number(rangePart);
        end = stepPart === undefined ? start : max;
      }
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
        throw new ScheduleError(`Cron 数值越界：${raw}`, 400);
      }
    }
    for (let v = start; v <= end; v += step) {
      out.add(v);
    }
  }
  if (out.size === 0) throw new ScheduleError(`Cron 字段为空：${raw}`, 400);
  return out;
}

export function validateConditionTrigger(
  trigger: ScheduleConditionTrigger,
): ScheduleConditionTrigger {
  const command = (trigger.command ?? "").trim();
  if (!command) {
    throw new ScheduleError("条件探针命令不能为空", 400);
  }
  const interval = (trigger.interval ?? DEFAULT_CONDITION_INTERVAL).trim() || DEFAULT_CONDITION_INTERVAL;
  parseIntervalMs(interval);
  return { kind: "condition", command, interval };
}

/**
 * 剥掉模型/摘要常包的一层成对引号。`"0 7 * * *"` → `0 7 * * *`，
 * 避免第一段变成 `"0` 后 Number 为 NaN 报「数值越界」。
 */
export function stripWrappingQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 2) return trimmed;
  const start = trimmed[0];
  const end = trimmed[trimmed.length - 1];
  if ((start === '"' && end === '"') || (start === "'" && end === "'")) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function validateScheduleTrigger(trigger: ScheduleTrigger): ScheduleTrigger {
  if (isManualTrigger(trigger)) {
    return { kind: "manual" };
  }
  if (isConditionTrigger(trigger)) {
    return validateConditionTrigger(trigger);
  }
  if (!isTimeTrigger(trigger)) {
    throw new ScheduleError("未知的触发器类型", 400);
  }
  const timezone = validateTimezone(trigger.timezone || defaultLocalTimezone());
  const expr = stripWrappingQuotes(trigger.expr);
  if (trigger.kind === "interval") {
    parseIntervalMs(expr);
    return { kind: "interval", expr, timezone };
  }
  parseCronExpression(expr);
  return { kind: "cron", expr, timezone };
}

/** 仅定时类触发器；条件探针不参与 nextRunAt。分类问触发器注册表。 */
export function timeTriggersOf(triggers: readonly ScheduleTrigger[]): ScheduleTimeTrigger[] {
  return triggers.filter((trigger): trigger is ScheduleTimeTrigger => {
    const plugin = getTrigger(trigger.kind);
    if (plugin) return plugin.schedulesNextRun && isTimeTrigger(trigger);
    return isTimeTrigger(trigger);
  });
}

export function conditionTriggersOf(
  triggers: readonly ScheduleTrigger[],
): ScheduleConditionTrigger[] {
  return triggers.filter((trigger): trigger is ScheduleConditionTrigger => {
    const plugin = getTrigger(trigger.kind);
    if (plugin) return plugin.probes && isConditionTrigger(trigger);
    return isConditionTrigger(trigger);
  });
}

/**
 * 多定时触发器 OR：取最早下次时刻。
 * 若没有任何定时触发器，返回 null（纯条件任务）。
 */
export function computeEarliestNextRunAt(
  triggers: ScheduleTrigger[],
  after: Date = new Date(),
): string | null {
  const timed = timeTriggersOf(triggers);
  if (timed.length === 0) return null;
  let earliest: string | null = null;
  for (const trigger of timed) {
    const next = computeNextRunAt(trigger, after);
    if (!earliest || next < earliest) earliest = next;
  }
  return earliest;
}

/** 多条件探针：取最早的下次轮询时刻。 */
export function computeEarliestConditionNextAt(
  triggers: ScheduleTrigger[],
  after: Date = new Date(),
): string | null {
  const conditions = conditionTriggersOf(triggers);
  if (conditions.length === 0) return null;
  let earliest: string | null = null;
  for (const trigger of conditions) {
    const validated = validateConditionTrigger(trigger);
    const ms = parseIntervalMs(validated.interval);
    const next = new Date(after.getTime() + ms).toISOString();
    if (!earliest || next < earliest) earliest = next;
  }
  return earliest;
}

/** 计算严格晚于 `after` 的下一次定时触发时间（ISO UTC 字符串）。 */
export function computeNextRunAt(trigger: ScheduleTimeTrigger, after: Date = new Date()): string {
  const validated = validateScheduleTrigger(trigger);
  if (!isTimeTrigger(validated)) {
    throw new ScheduleError("条件触发器没有 cron/interval 下次时刻", 400);
  }
  if (validated.kind === "interval") {
    const ms = parseIntervalMs(validated.expr);
    return new Date(after.getTime() + ms).toISOString();
  }

  const parsed = parseCronExpression(validated.expr);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: validated.timezone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    weekday: "short",
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  });

  // 从下一整分钟开始搜索，最多前推约 4 年（覆盖闰年 2 月 29 日）
  let cursorMs = Math.floor(after.getTime() / 60_000) * 60_000 + 60_000;
  const limitMs = cursorMs + 4 * 366 * 24 * 60 * 60_000;

  while (cursorMs <= limitMs) {
    const parts = zonedParts(formatter, cursorMs);
    if (!parsed.months.has(parts.month)) {
      cursorMs += 24 * 60 * 60_000;
      cursorMs -= parts.hour * 3_600_000 + parts.minute * 60_000;
      continue;
    }
    if (!matchesDay(parsed, parts.day, parts.weekday)) {
      cursorMs += (24 - parts.hour) * 3_600_000 - parts.minute * 60_000;
      continue;
    }
    if (!parsed.hours.has(parts.hour)) {
      cursorMs += (60 - parts.minute) * 60_000;
      continue;
    }
    if (!parsed.minutes.has(parts.minute)) {
      cursorMs += 60_000;
      continue;
    }
    return new Date(cursorMs).toISOString();
  }

  throw new ScheduleError("无法在未来 4 年内找到匹配的 Cron 触发点", 400);
}

function matchesDay(parsed: ParsedCron, dayOfMonth: number, dayOfWeek: number): boolean {
  const domMatch = parsed.daysOfMonth.has(dayOfMonth);
  const dowMatch = parsed.daysOfWeek.has(dayOfWeek);
  if (parsed.domWildcard && parsed.dowWildcard) return true;
  if (parsed.domWildcard) return dowMatch;
  if (parsed.dowWildcard) return domMatch;
  // 标准 Vixie cron：日与周均非 * 时取并集
  return domMatch || dowMatch;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function zonedParts(
  formatter: Intl.DateTimeFormat,
  epochMs: number,
): { month: number; day: number; hour: number; minute: number; weekday: number } {
  const formatted = formatter.formatToParts(new Date(epochMs));
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let weekday = 0;
  for (const part of formatted) {
    if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") {
      const h = Number(part.value);
      hour = h === 24 ? 0 : h;
    } else if (part.type === "minute") minute = Number(part.value);
    else if (part.type === "weekday") weekday = WEEKDAY_MAP[part.value] ?? 0;
  }
  return { month, day, hour, minute, weekday };
}
