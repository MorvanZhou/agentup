import type { ModelRef } from "../../config/provider/index.js";
import { getTrigger } from "./triggers/registry.js";

/**
 * 仅用于读旧 task.json / schedule.json。
 * 不再写入，也不再当作执行身份。群执行者不会进 surface。
 */
export type ScheduleScope =
  | {
      type: "agent";
      agentId: string;
    }
  | {
      type: "group";
      groupId: string;
      executorAgentId: string;
    };

/** 任务由谁创建；只用于归因，不参与执行。 */
export type ScheduleCreatedBy = {
  kind: "agent" | "user" | "template";
  agentId?: string;
};

/** 任务出现在哪个互动界面；不代表执行身份。 */
export type ScheduleLinkedSurface =
  | {
      type: "agent";
      agentId: string;
    }
  | {
      type: "group";
      groupId: string;
    };

/** 旧盘面 scope → 展示挂靠。认不出则返回 null，由调用方当成没有挂靠。 */
export function readLegacyScheduleScope(raw: unknown): ScheduleScope | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.type === "agent" && typeof obj.agentId === "string" && obj.agentId.trim()) {
    return { type: "agent", agentId: obj.agentId.trim() };
  }
  if (obj.type === "group" && typeof obj.groupId === "string" && obj.groupId.trim()) {
    return {
      type: "group",
      groupId: obj.groupId.trim(),
      executorAgentId:
        typeof obj.executorAgentId === "string" ? obj.executorAgentId.trim() : "",
    };
  }
  return null;
}

/** 旧 scope → 展示挂靠。群执行者不再投影进 surface。 */
export function scopeToLinkedSurfaces(scope: ScheduleScope): ScheduleLinkedSurface[] {
  return scope.type === "agent"
    ? [{ type: "agent", agentId: scope.agentId }]
    : [{ type: "group", groupId: scope.groupId }];
}

export type ScheduleTriggerKind = "cron" | "interval" | "condition" | "manual";

/** 定时类触发器（cron / interval）。 */
export type ScheduleTimeTrigger = {
  kind: "cron" | "interval";
  expr: string;
  timezone: string;
};

/**
 * 条件探针触发器：按 interval 轮询本机 command；
 * exit 0 = fire 后再跑 executor；非 0 / 超时不跑 executor。
 */
export type ScheduleConditionTrigger = {
  kind: "condition";
  command: string;
  /** 探针轮询间隔（同 interval 语法，默认 1m）。 */
  interval: string;
};

/** 仅手动：可从任务详情主动运行，不参与后台 tick。 */
export type ScheduleManualTrigger = {
  kind: "manual";
};

export type ScheduleTrigger =
  | ScheduleTimeTrigger
  | ScheduleConditionTrigger
  | ScheduleManualTrigger;

export function isTimeTrigger(trigger: ScheduleTrigger): trigger is ScheduleTimeTrigger {
  return trigger.kind === "cron" || trigger.kind === "interval";
}

export function isConditionTrigger(
  trigger: ScheduleTrigger,
): trigger is ScheduleConditionTrigger {
  return trigger.kind === "condition";
}

export function isManualTrigger(trigger: ScheduleTrigger): trigger is ScheduleManualTrigger {
  return trigger.kind === "manual";
}

/** 日志/工具文案用的简短触发器描述。优先走触发器注册表。 */
export function formatTriggerBrief(trigger: ScheduleTrigger): string {
  const viaRegistry = getTrigger(trigger.kind)?.summarize(trigger);
  if (viaRegistry) return viaRegistry;
  if (isManualTrigger(trigger)) {
    return "manual only";
  }
  if (isConditionTrigger(trigger)) {
    return `condition "${trigger.command}" every ${trigger.interval}`;
  }
  // cron/interval 与 registry 一致：expr 不包展示引号，避免回落建卡吃进引号
  return `${trigger.kind} ${trigger.expr} (${trigger.timezone})`;
}

export type ScheduleModelSpec =
  /** 旧兼容模式：从 legacy Visit 会话解析模型；新任务优先 fixed provider 引用。 */
  | {
      mode: "inherit";
    }
  /** Provider / connection 直指模型；后续可脱离 Agent package skills 执行。 */
  | {
      mode: "fixed";
      ref: ModelRef;
    };

export type ScheduleExecutionMode = "agent" | "script";

export type ScheduleRunStatus = "running" | "completed" | "failed" | "skipped_busy";

/**
 * 运行结果分层。status 保留给旧客户端；
 * skipped 覆盖忙时跳过，attention 是有输出但要人看。
 */
export type ScheduleRunOutcome = "completed" | "failed" | "skipped" | "attention";

export function deriveScheduleRunOutcome(input: {
  status: ScheduleRunStatus;
  /** 非零退出且已有 stdout，或调用方标明需要人看。 */
  needsAttention?: boolean;
}): ScheduleRunOutcome | undefined {
  if (input.status === "running") return undefined;
  if (input.status === "skipped_busy") return "skipped";
  if (input.status === "completed") return "completed";
  if (input.needsAttention) return "attention";
  return "failed";
}

/** 旧 run 盘上没有 outcome 时，按 status 补一层给 UI。attention 只在写入时落盘。 */
export function withDerivedRunOutcome(meta: ScheduleRunMeta): ScheduleRunMeta {
  if (meta.outcome || meta.status === "running") return meta;
  const outcome = deriveScheduleRunOutcome({ status: meta.status });
  return outcome ? { ...meta, outcome } : meta;
}

export type ScheduleRecord = {
  id: string;
  userId: string;
  title: string;
  enabled: boolean;
  /** 创建归因，不参与任务执行。 */
  createdBy?: ScheduleCreatedBy;
  /** 展示挂靠，不参与任务执行。空数组表示不挂在任何会话。 */
  linkedSurfaces: ScheduleLinkedSurface[];
  /** 执行模式：`"agent"`（默认，调用 AI 智能体执行 prompt）或 `"script"`（纯脚本直跑 command，零 LLM 调用）。 */
  executionMode?: ScheduleExecutionMode;
  /** 当 `executionMode === "script"` 时在隔离运行工作区执行的 Shell 命令。 */
  command?: string;
  prompt: string;
  /** 兼容视图：首个 schedule 触发器（与 triggers[0] 对齐）。 */
  trigger: ScheduleTrigger;
  /**
   * 全部触发器（OR：定时到点或条件 fire 即跑）。
   * 缺省时视为 `[trigger]`。
   */
  triggers?: ScheduleTrigger[];
  model: ScheduleModelSpec;
  unattendedAckAt: string;
  /** 已在该任务上落地的对话提议键列表（用于对话卡片持久显示已创建/已更新）。 */
  appliedProposalKeys?: string[];
  /** 定时类触发器的下次时刻；仅条件触发时可为空。 */
  nextRunAt: string | null;
  /**
   * 条件探针的下次轮询时刻（多条件取最早）。
   * 无条件触发器时为 null / 缺省。
   */
  conditionNextAt?: string | null;
  lastRunAt: string | null;
  lastRunStatus: ScheduleRunStatus | null;
  createdAt: string;
  updatedAt: string;
};

/** 条件探针结果：与 executor run 分离，不进执行历史。 */
export type ScheduleProbeOutcome = "fired" | "not_fired" | "error" | "skipped_busy";

/** 忙时跳过探针的原因（仅 outcome=skipped_busy）。 */
export type ScheduleProbeSkipReason = "executor_running" | "probe_in_flight";

/** 条件探针日志（与 runs 分离，不进执行历史）。 */
export type ScheduleProbeLog = {
  id: string;
  scheduleId: string;
  userId: string;
  command: string;
  interval: string;
  /** 兼容旧字段：outcome=fired 时为 true。 */
  fired: boolean;
  /** 读盘缺省时由 fired/error 回推。 */
  outcome: ScheduleProbeOutcome;
  skipReason?: ScheduleProbeSkipReason;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
  startedAt: string;
  finishedAt: string;
};

/** 旧探针 JSON 缺 outcome 时由 fired/error 回推。 */
export function normalizeScheduleProbeLog(
  raw: Omit<ScheduleProbeLog, "outcome" | "skipReason"> & {
    outcome?: ScheduleProbeOutcome;
    skipReason?: ScheduleProbeSkipReason;
  },
): ScheduleProbeLog {
  let outcome = raw.outcome;
  if (
    outcome !== "fired" &&
    outcome !== "not_fired" &&
    outcome !== "error" &&
    outcome !== "skipped_busy"
  ) {
    if (raw.fired) outcome = "fired";
    else if (raw.error) outcome = "error";
    else outcome = "not_fired";
  }
  return {
    ...raw,
    fired: outcome === "fired",
    outcome,
    ...(outcome === "skipped_busy" &&
    (raw.skipReason === "executor_running" || raw.skipReason === "probe_in_flight")
      ? { skipReason: raw.skipReason }
      : {}),
  };
}

export type ScheduleArtifactEntry = {
  /** 相对于 ARTIFACT/ 的路径（正斜杠）。 */
  path: string;
  /** 本机磁盘绝对路径（供桌面端在文件夹中定位）。 */
  fullPath: string;
  size: number;
};

/** 任务常驻 `home/` 中的依赖文件条目。 */
export type ScheduleFileEntry = {
  /** 相对于任务 `home/` 的路径（正斜杠）；脚本与模型 run 均按此相对路径使用。 */
  path: string;
  /** 本机磁盘绝对路径。 */
  fullPath: string;
  size: number;
};

export type ScheduleUploadFileInput = {
  name: string;
  contentBase64?: string;
  sourcePath?: string;
};

export type ScheduleWorkspaceFileSpec =
  | string
  | {
      sourcePath: string;
      targetPath?: string;
    };

export const MAX_SCHEDULE_FILES = 50;
export const MAX_SCHEDULE_SINGLE_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_SCHEDULE_TOTAL_FILES_BYTES = 20 * 1024 * 1024;

/** 手动运行落点：独立 workspace，或投递到所属 Agent/群会话。定时触发恒为 isolated。 */
export type ScheduleLaunchTarget = "isolated" | "thread";

export type ScheduleRunMeta = {
  id: string;
  scheduleId: string;
  userId: string;
  status: ScheduleRunStatus;
  /** 分层结果。旧记录可缺，读盘时由 status 补齐。 */
  outcome?: ScheduleRunOutcome;
  triggerSource: "timer" | "manual";
  /** 本轮落点；缺省视为 isolated（旧 run 兼容）。 */
  launchTarget?: ScheduleLaunchTarget;
  summary: string | null;
  error: string | null;
  modelRef: ModelRef | null;
  artifacts: ScheduleArtifactEntry[];
  notified: boolean;
  startedAt: string;
  finishedAt: string | null;
};

export class ScheduleError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}
