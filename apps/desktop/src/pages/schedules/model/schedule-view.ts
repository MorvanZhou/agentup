import type { GroupRoom } from "../../../shared/api/runtime/groups";
import type {
  ScheduleDto,
  ScheduleExecutionModeDto,
  ScheduleModelSpecDto,
  ScheduleProbeOutcomeDto,
  ScheduleProbeSkipReasonDto,
  ScheduleRunOutcomeDto,
  ScheduleRunStatusDto,
  ScheduleTriggerDto,
} from "../../../shared/api/runtime/schedules";
import type { AgentCard } from "../../../shared/model/runtime/runtime";
import { t, tf } from "../../../shared/model/ui/ui-locale";

export type FrequencyPreset = "daily" | "weekly" | "interval" | "cron" | "manual";

/** 周几：0=周日 … 6=周六；UI 展示顺序为周一到周日。 */
export type WeekdayValue = "0" | "1" | "2" | "3" | "4" | "5" | "6";

export type ParsedFrequencyPreset = {
  preset: FrequencyPreset;
  time: string;
  /** weekly 多选；至少一天。其它 preset 可忽略，默认 ["1"]。 */
  weekdays: WeekdayValue[];
  intervalAmount: number;
  intervalUnit: "m" | "h" | "d";
  cronExpr: string;
  timezone: string;
};

/** 周一→周日，方便表单芯片与摘要排序。 */
const WEEKDAY_ORDER: WeekdayValue[] = ["1", "2", "3", "4", "5", "6", "0"];

export function sortWeekdays(days: readonly string[]): WeekdayValue[] {
  const set = new Set<WeekdayValue>();
  for (const raw of days) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 6) continue;
    set.add(String(n) as WeekdayValue);
  }
  return WEEKDAY_ORDER.filter((d) => set.has(d));
}

/**
 * 解析 cron 周字段为多选 weekdays。
 * 支持 `5` / `1,3,5` / `1-5` / `7`（=0）；含步长或非法则返回 null（回落自定义 Cron）。
 */
export function parseCronWeekdays(dowRaw: string): WeekdayValue[] | null {
  const raw = dowRaw.trim();
  if (!raw || raw === "*") return null;
  const days = new Set<number>();
  for (const partRaw of raw.split(",")) {
    const part = partRaw.trim();
    if (!part || part.includes("/")) return null;
    if (part.includes("-")) {
      const [sRaw, eRaw, rest] = part.split("-");
      if (rest !== undefined || sRaw === undefined || eRaw === undefined) return null;
      let start = Number(sRaw);
      let end = Number(eRaw);
      if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
      if (start === 7) start = 0;
      if (end === 7) end = 0;
      if (start < 0 || start > 6 || end < 0 || end > 6) return null;
      // 跨周日区间（如 5-1）按 cron 字面从 start 走到 end 不直观，回落 Cron 页
      if (start <= end) {
        for (let d = start; d <= end; d += 1) days.add(d);
      } else {
        return null;
      }
    } else {
      let n = Number(part);
      if (!Number.isInteger(n)) return null;
      if (n === 7) n = 0;
      if (n < 0 || n > 6) return null;
      days.add(n);
    }
  }
  if (days.size === 0) return null;
  return sortWeekdays([...days].map(String));
}

export function localTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && tz.trim()) return tz.trim();
  } catch {
    // ignore
  }
  return "UTC";
}

function defaultPresetFields(
  partial: Partial<ParsedFrequencyPreset> & Pick<ParsedFrequencyPreset, "preset" | "timezone">,
): ParsedFrequencyPreset {
  return {
    time: "09:00",
    weekdays: ["1"],
    intervalAmount: 1,
    intervalUnit: "h",
    cronExpr: "0 9 * * *",
    ...partial,
  };
}

/** 将后端 trigger 反解为表单频率预设，无法匹配每天/每周时回落到自定义 Cron。 */
export function parseTriggerToPreset(trigger?: ScheduleTriggerDto | null): ParsedFrequencyPreset {
  // 条件探针不是频率预设；编辑时用首个定时触发器，此处给安全回落
  if (!trigger || trigger.kind === "condition") {
    return defaultPresetFields({ preset: "daily", timezone: localTimezone() });
  }
  if (trigger.kind === "manual") {
    return defaultPresetFields({ preset: "manual", timezone: localTimezone() });
  }
  const timezone = trigger.timezone || localTimezone();
  if (trigger.kind === "interval") {
    const match = /^(\d+)\s*(m|h|d)$/i.exec(trigger.expr.trim());
    return defaultPresetFields({
      preset: "interval",
      timezone,
      intervalAmount: match ? Math.max(1, Number(match[1])) : 1,
      intervalUnit: (match?.[2]?.toLowerCase() as "m" | "h" | "d") ?? "h",
    });
  }

  const fields = trigger.expr.trim().split(/\s+/);
  if (fields.length === 5) {
    const [min, hour, dom, mon, dow] = fields;
    if (
      /^\d{1,2}$/.test(min ?? "") &&
      /^\d{1,2}$/.test(hour ?? "") &&
      dom === "*" &&
      mon === "*"
    ) {
      const hh = String(Number(hour)).padStart(2, "0");
      const mm = String(Number(min)).padStart(2, "0");
      if (dow === "*") {
        return defaultPresetFields({
          preset: "daily",
          time: `${hh}:${mm}`,
          cronExpr: trigger.expr,
          timezone,
        });
      }
      const weekdays = parseCronWeekdays(dow ?? "");
      // 七天全选等价每天，仍归 daily，避免 weekly 芯片全亮却语义是「每天」
      if (weekdays && weekdays.length > 0 && weekdays.length < 7) {
        return defaultPresetFields({
          preset: "weekly",
          time: `${hh}:${mm}`,
          weekdays,
          cronExpr: trigger.expr,
          timezone,
        });
      }
    }
  }

  return defaultPresetFields({
    preset: "cron",
    cronExpr: trigger.expr || "0 9 * * *",
    timezone,
  });
}

/** 将表单频率预设组装为 runtime 标准 trigger。 */
export function buildTriggerFromPreset(state: ParsedFrequencyPreset): ScheduleTriggerDto {
  const timezone = state.timezone.trim() || localTimezone();
  if (state.preset === "manual") {
    return { kind: "manual" };
  }
  if (state.preset === "interval") {
    const amount = Math.max(1, Math.floor(Number(state.intervalAmount) || 1));
    return {
      kind: "interval",
      expr: `${amount}${state.intervalUnit}`,
      timezone,
    };
  }
  if (state.preset === "daily") {
    const [hRaw, mRaw] = state.time.split(":");
    const h = clampInt(Number(hRaw), 0, 23);
    const m = clampInt(Number(mRaw), 0, 59);
    return {
      kind: "cron",
      expr: `${m} ${h} * * *`,
      timezone,
    };
  }
  if (state.preset === "weekly") {
    const [hRaw, mRaw] = state.time.split(":");
    const h = clampInt(Number(hRaw), 0, 23);
    const m = clampInt(Number(mRaw), 0, 59);
    const days = sortWeekdays(state.weekdays);
    const dow = (days.length > 0 ? days : (["1"] as WeekdayValue[])).join(",");
    return {
      kind: "cron",
      expr: `${m} ${h} * * ${dow}`,
      timezone,
    };
  }
  return {
    kind: "cron",
    expr: state.cronExpr.trim(),
    timezone,
  };
}

function clampInt(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function formatScheduleTrigger(trigger?: ScheduleTriggerDto | null): string {
  if (!trigger) return "—";
  if (trigger.kind === "manual") {
    return t("schedulesTriggerManualOnly");
  }
  // 条件探针：摘要只写间隔；命令正文进独立代码块，勿塞进顶栏徽章（长路径会溢出叠字）
  if (trigger.kind === "condition") {
    return tf("schedulesTriggerConditionDesc", {
      interval: trigger.interval || "1m",
    });
  }
  if (trigger.kind === "interval") {
    return tf("schedulesTriggerIntervalDesc", { expr: trigger.expr });
  }
  const parsed = parseTriggerToPreset(trigger);
  if (parsed.preset === "daily") {
    return `${t("schedulesPresetDaily")} ${parsed.time}`;
  }
  if (parsed.preset === "weekly") {
    const days = sortWeekdays(parsed.weekdays);
    const labels = (days.length > 0 ? days : (["1"] as WeekdayValue[])).map((d) =>
      t(`schedulesWeekday${d}` as Parameters<typeof t>[0]),
    );
    return `${t("schedulesPresetWeekly")} ${labels.join(t("schedulesWeekdayJoin"))} ${parsed.time}`;
  }
  return tf("schedulesTriggerCronDesc", {
    expr: trigger.expr,
    tz: trigger.timezone || "UTC",
  });
}

export function formatScheduleTimestamp(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatRunDuration(startedAt?: string | null, finishedAt?: string | null): string {
  if (!startedAt || !finishedAt) return "";
  const ms = Date.parse(finishedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${ms}ms`;
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${min}m ${rem}s` : `${min}m`;
}

export function formatScheduleStatusLabel(
  status: ScheduleRunStatusDto | null | undefined,
  running?: boolean,
): string {
  if (running || status === "running") return t("schedulesStatusRunning");
  if (status === "completed") return t("schedulesStatusCompleted");
  if (status === "failed") return t("schedulesStatusFailed");
  if (status === "skipped_busy") return t("schedulesStatusSkipped");
  return t("schedulesNeverRun");
}

/** 运行记录优先显示 outcome 分层；没有 outcome 的旧记录仍用 status。 */
export function formatScheduleRunLabel(
  run: {
    status?: ScheduleRunStatusDto | null;
    outcome?: ScheduleRunOutcomeDto | null;
  },
  running?: boolean,
): string {
  if (running || run.status === "running") return t("schedulesStatusRunning");
  if (run.outcome === "attention") return t("schedulesOutcomeAttention");
  if (run.outcome === "skipped") return t("schedulesOutcomeSkipped");
  if (run.outcome === "failed") return t("schedulesOutcomeFailed");
  if (run.outcome === "completed") return t("schedulesOutcomeCompleted");
  return formatScheduleStatusLabel(run.status, running);
}

/** 任务是否含条件触发器（详情页才显示探针日志段） */
export function scheduleHasConditionTrigger(
  schedule: Pick<ScheduleDto, "trigger" | "triggers"> | null | undefined,
): boolean {
  if (!schedule) return false;
  const list = schedule.triggers?.length ? schedule.triggers : [schedule.trigger];
  return list.some((tr) => tr?.kind === "condition");
}

export function formatScheduleProbeOutcomeLabel(outcome: ScheduleProbeOutcomeDto): string {
  if (outcome === "fired") return t("schedulesProbeOutcomeFired");
  if (outcome === "error") return t("schedulesProbeOutcomeError");
  if (outcome === "skipped_busy") return t("schedulesProbeOutcomeSkippedBusy");
  return t("schedulesProbeOutcomeNotFired");
}

export function formatScheduleProbeSkipReasonLabel(
  reason: ScheduleProbeSkipReasonDto | undefined,
): string {
  if (reason === "executor_running") return t("schedulesProbeSkipExecutor");
  if (reason === "probe_in_flight") return t("schedulesProbeSkipProbeInFlight");
  return "";
}

/** 列表卡片展示用的模型摘要：纯脚本直跑显示免模型，否则跟随会话 / 固定 modelId。 */
export function formatScheduleModelLabel(
  model?: ScheduleModelSpecDto | null,
  executionMode?: ScheduleExecutionModeDto | null,
): string {
  if (executionMode === "script") {
    return t("schedulesModeScriptBadge");
  }
  if (model?.mode === "fixed" && model.ref?.modelId) {
    return model.ref.modelId;
  }
  return t("schedulesModelInheritShort");
}

export function resolveScheduleTargetDisplay(
  schedule: Pick<ScheduleDto, "linkedSurfaces">,
  agents: readonly AgentCard[],
  groups: readonly GroupRoom[],
): {
  kind: "agent" | "group";
  label: string;
  avatarUrl?: string;
  groupFaces?: Array<{ agentId: string; avatarUrl: string }>;
} {
  // 只展示挂靠。没有挂靠时落到私人助理，避免列表空白。
  const linkedSurface = schedule.linkedSurfaces?.[0];
  if (linkedSurface?.type === "group") {
    const group = groups.find((g) => g.id === linkedSurface.groupId);
    const avatarMap = new Map(agents.map((a) => [a.agentId, a.avatarUrl ?? ""]));
    return {
      kind: "group",
      label: group?.title?.trim() || linkedSurface.groupId,
      groupFaces: (group?.members ?? []).map((member) => ({
        agentId: member.agentId,
        avatarUrl: avatarMap.get(member.agentId) ?? "",
      })),
    };
  }
  const agentId = linkedSurface?.type === "agent" ? linkedSurface.agentId : "personal-assistant";
  const found = agents.find((agent) => agent.agentId === agentId);
  return {
    kind: "agent",
    label: found ? (found.remark?.trim() || found.name) : agentId,
    avatarUrl: found?.avatarUrl,
  };
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
