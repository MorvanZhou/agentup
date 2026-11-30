import type { GroupRoom } from "../../../shared/api/runtime/groups";
import type {
  ScheduleDto,
  ScheduleExecutionModeDto,
  ScheduleModelSpecDto,
  ScheduleRunStatusDto,
  ScheduleTriggerDto,
} from "../../../shared/api/runtime/schedules";
import type { AgentCard } from "../../../shared/model/runtime/runtime";
import { t, tf } from "../../../shared/model/ui/ui-locale";

export type FrequencyPreset = "daily" | "weekly" | "interval" | "cron";

export type ParsedFrequencyPreset = {
  preset: FrequencyPreset;
  time: string;
  weekday: string;
  intervalAmount: number;
  intervalUnit: "m" | "h" | "d";
  cronExpr: string;
  timezone: string;
};

export function localTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && tz.trim()) return tz.trim();
  } catch {
    // ignore
  }
  return "UTC";
}

/** 将后端 trigger 反解为表单频率预设，无法匹配每天/每周时回落到自定义 Cron。 */
export function parseTriggerToPreset(trigger?: ScheduleTriggerDto | null): ParsedFrequencyPreset {
  const timezone = trigger?.timezone || localTimezone();
  if (!trigger) {
    return {
      preset: "daily",
      time: "09:00",
      weekday: "1",
      intervalAmount: 1,
      intervalUnit: "h",
      cronExpr: "0 9 * * *",
      timezone,
    };
  }
  if (trigger.kind === "interval") {
    const match = /^(\d+)\s*(m|h|d)$/i.exec(trigger.expr.trim());
    return {
      preset: "interval",
      time: "09:00",
      weekday: "1",
      intervalAmount: match ? Math.max(1, Number(match[1])) : 1,
      intervalUnit: (match?.[2]?.toLowerCase() as "m" | "h" | "d") ?? "h",
      cronExpr: "0 9 * * *",
      timezone,
    };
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
        return {
          preset: "daily",
          time: `${hh}:${mm}`,
          weekday: "1",
          intervalAmount: 1,
          intervalUnit: "h",
          cronExpr: trigger.expr,
          timezone,
        };
      }
      if (/^[0-6]$/.test(dow ?? "")) {
        return {
          preset: "weekly",
          time: `${hh}:${mm}`,
          weekday: dow!,
          intervalAmount: 1,
          intervalUnit: "h",
          cronExpr: trigger.expr,
          timezone,
        };
      }
    }
  }

  return {
    preset: "cron",
    time: "09:00",
    weekday: "1",
    intervalAmount: 1,
    intervalUnit: "h",
    cronExpr: trigger.expr || "0 9 * * *",
    timezone,
  };
}

/** 将表单频率预设组装为 runtime 标准 trigger。 */
export function buildTriggerFromPreset(state: ParsedFrequencyPreset): ScheduleTriggerDto {
  const timezone = state.timezone.trim() || localTimezone();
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
    const dow = clampInt(Number(state.weekday), 0, 6);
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
  if (trigger.kind === "interval") {
    return tf("schedulesTriggerIntervalDesc", { expr: trigger.expr });
  }
  const parsed = parseTriggerToPreset(trigger);
  if (parsed.preset === "daily") {
    return `${t("schedulesPresetDaily")} ${parsed.time}`;
  }
  if (parsed.preset === "weekly") {
    const dayKey = `schedulesWeekday${parsed.weekday}` as Parameters<typeof t>[0];
    return `${t("schedulesPresetWeekly")} ${t(dayKey)} ${parsed.time}`;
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
  schedule: Pick<ScheduleDto, "scope">,
  agents: readonly AgentCard[],
  groups: readonly GroupRoom[],
): {
  kind: "agent" | "group";
  label: string;
  avatarUrl?: string;
  groupFaces?: Array<{ agentId: string; avatarUrl: string }>;
} {
  const scope = schedule.scope;
  if (scope?.type === "group") {
    const group = groups.find((g) => g.id === scope.groupId);
    const groupName = group?.title?.trim() || scope.groupId;
    const memberName =
      group?.members.find((m) => m.agentId === scope.executorAgentId)?.name ||
      agents.find((a) => a.agentId === scope.executorAgentId)?.name ||
      scope.executorAgentId;
    const avatarMap = new Map(agents.map((a) => [a.agentId, a.avatarUrl ?? ""]));
    const groupFaces = (group?.members ?? []).map((m) => ({
      agentId: m.agentId,
      avatarUrl: avatarMap.get(m.agentId) ?? "",
    }));
    return {
      kind: "group",
      label: tf("schedulesGroupExecutorLabel", { group: groupName, member: memberName }),
      groupFaces,
    };
  }
  const agentId = scope?.type === "agent" ? scope.agentId : "personal-assistant";
  const found = agents.find((a) => a.agentId === agentId);
  const name = found ? (found.remark?.trim() || found.name) : agentId;
  return {
    kind: "agent",
    label: name,
    avatarUrl: found?.avatarUrl,
  };
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
