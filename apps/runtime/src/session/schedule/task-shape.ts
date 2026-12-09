/**
 * Tasks 落盘形状与旧 schedule.json 投影（S1）。
 * 对外 HTTP/Service 仍可走 ScheduleRecord；磁盘权威为 task.json。
 */
import type {
  ScheduleConditionTrigger,
  ScheduleCreatedBy,
  ScheduleExecutionMode,
  ScheduleLinkedSurface,
  ScheduleModelSpec,
  ScheduleRecord,
  ScheduleRunStatus,
  ScheduleTimeTrigger,
  ScheduleTrigger,
} from "./types.js";
import {
  isConditionTrigger,
  isManualTrigger,
  isTimeTrigger,
  readLegacyScheduleScope,
  scopeToLinkedSurfaces,
} from "./types.js";

export const TASK_SCHEMA_VERSION = 1 as const;

/** 定时类触发器 */
export type TaskScheduleTrigger = {
  type: "schedule";
  kind: ScheduleTimeTrigger["kind"];
  expr: string;
  timezone: string;
};

/** 条件探针触发器（S6） */
export type TaskConditionTrigger = {
  type: "condition";
  command: string;
  interval: string;
};

/** 显式手动触发器，不参与后台调度。 */
export type TaskManualTrigger = {
  type: "manual";
};

export type TaskTrigger = TaskScheduleTrigger | TaskConditionTrigger | TaskManualTrigger;

export type TaskModelExecutor = {
  kind: "model";
  prompt: string;
  model: ScheduleModelSpec;
  /** 可选附带命令备注，不参与执行 */
  command?: string;
};

export type TaskCodeExecutor = {
  kind: "code";
  command: string;
  prompt?: string;
  model?: ScheduleModelSpec;
};

export type TaskExecutor = TaskModelExecutor | TaskCodeExecutor;

export type TaskRecord = {
  schemaVersion: typeof TASK_SCHEMA_VERSION;
  id: string;
  userId: string;
  title: string;
  enabled: boolean;
  createdBy?: ScheduleCreatedBy;
  /** 展示挂靠是权威绑定；旧盘面只有 scope 时读入后投影，写回不再带 scope。 */
  linkedSurfaces: ScheduleLinkedSurface[];
  triggers: TaskTrigger[];
  executor: TaskExecutor;
  unattendedAckAt: string;
  appliedProposalKeys?: string[];
  nextRunAt: string | null;
  conditionNextAt?: string | null;
  lastRunAt: string | null;
  lastRunStatus: ScheduleRunStatus | null;
  createdAt: string;
  updatedAt: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asScheduleTrigger(raw: unknown): ScheduleTrigger | null {
  if (!isRecord(raw)) return null;
  const kind = raw.kind === "cron" || raw.kind === "interval" ? raw.kind : null;
  if (!kind || typeof raw.expr !== "string") return null;
  const timezone = typeof raw.timezone === "string" ? raw.timezone : "UTC";
  return { kind, expr: raw.expr, timezone };
}

function asModelSpec(raw: unknown): ScheduleModelSpec {
  if (!isRecord(raw)) return { mode: "inherit" };
  if (raw.mode === "inherit") return { mode: "inherit" };
  if (raw.mode === "fixed" && isRecord(raw.ref)) {
    const templateId = raw.ref.templateId;
    const modelId = raw.ref.modelId;
    if (typeof templateId === "string" && typeof modelId === "string") {
      return {
        mode: "fixed",
        ref: {
          templateId,
          modelId,
          ...(typeof raw.ref.connectionId === "string" && raw.ref.connectionId.trim()
            ? { connectionId: raw.ref.connectionId.trim() }
            : {}),
        },
      };
    }
  }
  return { mode: "inherit" };
}

function asCreatedBy(raw: unknown): ScheduleCreatedBy | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.kind !== "agent" && raw.kind !== "user" && raw.kind !== "template") return undefined;
  return {
    kind: raw.kind,
    ...(typeof raw.agentId === "string" && raw.agentId.trim()
      ? { agentId: raw.agentId.trim() }
      : {}),
  };
}

function asLinkedSurfaces(raw: unknown, legacyScopeRaw: unknown): ScheduleLinkedSurface[] {
  // 显式数组（含空数组）以盘面为准；缺字段才把旧 scope 投影成挂靠。
  if (!Array.isArray(raw)) {
    const legacy = readLegacyScheduleScope(legacyScopeRaw);
    return legacy ? scopeToLinkedSurfaces(legacy) : [];
  }
  const surfaces: ScheduleLinkedSurface[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const surface =
      item.type === "agent" && typeof item.agentId === "string" && item.agentId.trim()
        ? ({ type: "agent", agentId: item.agentId.trim() } as const)
        : item.type === "group" && typeof item.groupId === "string" && item.groupId.trim()
          ? ({ type: "group", groupId: item.groupId.trim() } as const)
          : null;
    if (!surface) continue;
    const key = `${surface.type}:${surface.type === "agent" ? surface.agentId : surface.groupId}`;
    if (!seen.has(key)) {
      seen.add(key);
      surfaces.push(surface);
    }
  }
  return surfaces;
}

function scheduleTriggerFromCompat(tr: ScheduleTrigger): TaskTrigger | null {
  if (isManualTrigger(tr)) {
    return { type: "manual" };
  }
  if (isConditionTrigger(tr)) {
    const command = tr.command.trim();
    const interval = tr.interval.trim();
    if (!command || !interval) return null;
    return { type: "condition", command, interval };
  }
  if (isTimeTrigger(tr)) {
    return {
      type: "schedule",
      kind: tr.kind,
      expr: tr.expr,
      timezone: tr.timezone,
    };
  }
  return null;
}

/** 旧 ScheduleRecord / schedule.json → TaskRecord */
export function legacyScheduleToTask(record: ScheduleRecord): TaskRecord {
  const executionMode: ScheduleExecutionMode =
    record.executionMode === "script" ? "script" : "agent";
  const sourceTriggers =
    Array.isArray(record.triggers) && record.triggers.length > 0
      ? record.triggers
      : [record.trigger];
  const triggers: TaskTrigger[] = sourceTriggers
    .map((tr) => scheduleTriggerFromCompat(tr))
    .filter((t): t is TaskTrigger => t != null);
  if (triggers.length === 0) {
    // 极端坏数据：保底一个占位 interval，避免投影失败
    triggers.push({
      type: "schedule",
      kind: "interval",
      expr: "1h",
      timezone: "UTC",
    });
  }
  const executor: TaskExecutor =
    executionMode === "script"
      ? {
          kind: "code",
          command: (record.command ?? "").trim(),
          ...(record.prompt ? { prompt: record.prompt } : {}),
          model: record.model,
        }
      : {
          kind: "model",
          prompt: record.prompt,
          model: record.model,
          ...(record.command ? { command: record.command } : {}),
        };

  return {
    schemaVersion: TASK_SCHEMA_VERSION,
    id: record.id,
    userId: record.userId,
    title: record.title,
    enabled: record.enabled,
    ...(record.createdBy ? { createdBy: record.createdBy } : {}),
    linkedSurfaces: record.linkedSurfaces ?? [],
    triggers,
    executor,
    unattendedAckAt: record.unattendedAckAt,
    ...(record.appliedProposalKeys?.length
      ? { appliedProposalKeys: [...record.appliedProposalKeys] }
      : {}),
    nextRunAt: record.nextRunAt,
    ...(record.conditionNextAt !== undefined
      ? { conditionNextAt: record.conditionNextAt }
      : {}),
    lastRunAt: record.lastRunAt,
    lastRunStatus: record.lastRunStatus,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function taskTriggerToCompat(t: TaskTrigger): ScheduleTrigger {
  if (t.type === "manual") {
    return { kind: "manual" };
  }
  if (t.type === "condition") {
    return { kind: "condition", command: t.command, interval: t.interval };
  }
  return { kind: t.kind, expr: t.expr, timezone: t.timezone };
}

/** TaskRecord → 现网 ScheduleRecord 兼容视图（trigger = 首个触发器，可为条件） */
export function taskToScheduleCompat(task: TaskRecord): ScheduleRecord {
  if (task.triggers.length === 0) {
    throw new Error(`Task ${task.id} has no triggers`);
  }
  const triggersField: ScheduleTrigger[] = task.triggers.map(taskTriggerToCompat);
  const trigger = triggersField[0]!;

  const base = {
    id: task.id,
    userId: task.userId,
    title: task.title,
    enabled: task.enabled,
    ...(task.createdBy ? { createdBy: task.createdBy } : {}),
    linkedSurfaces: task.linkedSurfaces,
    trigger,
    triggers: triggersField,
    unattendedAckAt: task.unattendedAckAt,
    ...(task.appliedProposalKeys?.length
      ? { appliedProposalKeys: [...task.appliedProposalKeys] }
      : {}),
    nextRunAt: task.nextRunAt,
    ...(task.conditionNextAt !== undefined
      ? { conditionNextAt: task.conditionNextAt }
      : {}),
    lastRunAt: task.lastRunAt,
    lastRunStatus: task.lastRunStatus,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };

  if (task.executor.kind === "code") {
    return {
      ...base,
      executionMode: "script" as const,
      command: task.executor.command,
      prompt: task.executor.prompt ?? "",
      model: task.executor.model ?? { mode: "inherit" as const },
    };
  }

  return {
    ...base,
    executionMode: "agent" as const,
    ...(task.executor.command ? { command: task.executor.command } : {}),
    prompt: task.executor.prompt,
    model: task.executor.model,
  };
}

function parseV1Task(raw: Record<string, unknown>): TaskRecord | null {
  if (raw.schemaVersion !== TASK_SCHEMA_VERSION) return null;
  if (typeof raw.id !== "string" || typeof raw.userId !== "string") return null;
  if (typeof raw.title !== "string") return null;
  if (!Array.isArray(raw.triggers) || raw.triggers.length === 0) return null;
  if (!isRecord(raw.executor)) return null;

  const triggers: TaskTrigger[] = [];
  for (const item of raw.triggers) {
    if (!isRecord(item)) continue;
    if (item.type === "manual") {
      triggers.push({ type: "manual" });
      continue;
    }
    if (item.type === "condition") {
      if (typeof item.command !== "string" || !item.command.trim()) continue;
      const interval =
        typeof item.interval === "string" && item.interval.trim()
          ? item.interval.trim()
          : "1m";
      triggers.push({ type: "condition", command: item.command.trim(), interval });
      continue;
    }
    if (item.type !== "schedule") continue;
    const kind = item.kind === "cron" || item.kind === "interval" ? item.kind : null;
    if (!kind || typeof item.expr !== "string") continue;
    triggers.push({
      type: "schedule",
      kind,
      expr: item.expr,
      timezone: typeof item.timezone === "string" ? item.timezone : "UTC",
    });
  }
  if (triggers.length === 0) return null;

  let executor: TaskExecutor;
  if (raw.executor.kind === "code" && typeof raw.executor.command === "string") {
    executor = {
      kind: "code",
      command: raw.executor.command,
      ...(typeof raw.executor.prompt === "string" ? { prompt: raw.executor.prompt } : {}),
      model: asModelSpec(raw.executor.model),
    };
  } else if (raw.executor.kind === "model" && typeof raw.executor.prompt === "string") {
    executor = {
      kind: "model",
      prompt: raw.executor.prompt,
      model: asModelSpec(raw.executor.model),
      ...(typeof raw.executor.command === "string" && raw.executor.command
        ? { command: raw.executor.command }
        : {}),
    };
  } else {
    return null;
  }

  const lastRunStatus =
    raw.lastRunStatus === "running" ||
    raw.lastRunStatus === "completed" ||
    raw.lastRunStatus === "failed" ||
    raw.lastRunStatus === "skipped_busy"
      ? raw.lastRunStatus
      : null;
  const linkedSurfaces = asLinkedSurfaces(raw.linkedSurfaces, raw.scope);
  const createdBy = asCreatedBy(raw.createdBy);

  return {
    schemaVersion: TASK_SCHEMA_VERSION,
    id: raw.id,
    userId: raw.userId,
    title: raw.title,
    enabled: raw.enabled !== false,
    ...(createdBy ? { createdBy } : {}),
    linkedSurfaces,
    triggers,
    executor,
    unattendedAckAt:
      typeof raw.unattendedAckAt === "string" ? raw.unattendedAckAt : new Date(0).toISOString(),
    ...(Array.isArray(raw.appliedProposalKeys)
      ? {
          appliedProposalKeys: raw.appliedProposalKeys.filter(
            (k): k is string => typeof k === "string",
          ),
        }
      : {}),
    nextRunAt: typeof raw.nextRunAt === "string" ? raw.nextRunAt : null,
    ...(typeof raw.conditionNextAt === "string" || raw.conditionNextAt === null
      ? { conditionNextAt: raw.conditionNextAt as string | null }
      : {}),
    lastRunAt: typeof raw.lastRunAt === "string" ? raw.lastRunAt : null,
    lastRunStatus,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date(0).toISOString(),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString(),
  };
}

function parseLegacyScheduleObject(raw: Record<string, unknown>): TaskRecord | null {
  const trigger = asScheduleTrigger(raw.trigger);
  if (!trigger) return null;
  if (typeof raw.id !== "string" || typeof raw.userId !== "string") return null;
  if (typeof raw.title !== "string") return null;

  const executionMode: ScheduleExecutionMode = raw.executionMode === "script" ? "script" : "agent";
  const lastRunStatus =
    raw.lastRunStatus === "running" ||
    raw.lastRunStatus === "completed" ||
    raw.lastRunStatus === "failed" ||
    raw.lastRunStatus === "skipped_busy"
      ? raw.lastRunStatus
      : null;

  const createdBy = asCreatedBy(raw.createdBy);
  const legacy: ScheduleRecord = {
    id: raw.id,
    userId: raw.userId,
    title: raw.title,
    enabled: raw.enabled !== false,
    ...(createdBy ? { createdBy } : {}),
    linkedSurfaces: asLinkedSurfaces(raw.linkedSurfaces, raw.scope),
    executionMode,
    ...(typeof raw.command === "string" && raw.command ? { command: raw.command } : {}),
    prompt: typeof raw.prompt === "string" ? raw.prompt : "",
    trigger,
    model: asModelSpec(raw.model),
    unattendedAckAt:
      typeof raw.unattendedAckAt === "string" ? raw.unattendedAckAt : new Date(0).toISOString(),
    ...(Array.isArray(raw.appliedProposalKeys)
      ? {
          appliedProposalKeys: raw.appliedProposalKeys.filter(
            (k): k is string => typeof k === "string",
          ),
        }
      : {}),
    nextRunAt: typeof raw.nextRunAt === "string" ? raw.nextRunAt : null,
    lastRunAt: typeof raw.lastRunAt === "string" ? raw.lastRunAt : null,
    lastRunStatus,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date(0).toISOString(),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString(),
  };
  return legacyScheduleToTask(legacy);
}

/** 盘面还带着权威 scope 时，读完应写回去掉该字段的新形。 */
export function taskDiskDropsLegacyScope(raw: unknown): boolean {
  return isRecord(raw) && Object.prototype.hasOwnProperty.call(raw, "scope");
}

/** 读盘：v1 task.json 或旧 schedule.json 对象 */
export function parseTaskDiskJson(raw: unknown): TaskRecord {
  if (!isRecord(raw)) {
    throw new Error("Invalid task disk json");
  }
  const v1 = parseV1Task(raw);
  if (v1) return v1;
  const legacy = parseLegacyScheduleObject(raw);
  if (legacy) return legacy;
  throw new Error("Unrecognized task/schedule disk json");
}
