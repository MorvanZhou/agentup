import type { ModelRef } from "../../config/provider/index.js";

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

export type ScheduleTriggerKind = "cron" | "interval";

export type ScheduleTrigger = {
  kind: ScheduleTriggerKind;
  expr: string;
  timezone: string;
};

export type ScheduleModelSpec =
  | {
      mode: "inherit";
    }
  | {
      mode: "fixed";
      ref: ModelRef;
    };

export type ScheduleExecutionMode = "agent" | "script";

export type ScheduleRunStatus = "running" | "completed" | "failed" | "skipped_busy";

export type ScheduleRecord = {
  id: string;
  userId: string;
  title: string;
  enabled: boolean;
  scope: ScheduleScope;
  /** 执行模式：`"agent"`（默认，调用 AI 智能体执行 prompt）或 `"script"`（纯脚本直跑 command，零 LLM 调用）。 */
  executionMode?: ScheduleExecutionMode;
  /** 当 `executionMode === "script"` 时在隔离运行工作区执行的 Shell 命令。 */
  command?: string;
  prompt: string;
  trigger: ScheduleTrigger;
  model: ScheduleModelSpec;
  unattendedAckAt: string;
  /** 已在该任务上落地的对话提议键列表（用于对话卡片持久显示已创建/已更新）。 */
  appliedProposalKeys?: string[];
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunStatus: ScheduleRunStatus | null;
  createdAt: string;
  updatedAt: string;
};

export type ScheduleArtifactEntry = {
  /** 相对于 ARTIFACT/ 的路径（正斜杠）。 */
  path: string;
  /** 本机磁盘绝对路径（供桌面端在文件夹中定位）。 */
  fullPath: string;
  size: number;
};

/** 定时任务配置文件夹（`schedules/<id>/files/`）中的依赖文件条目。 */
export type ScheduleFileEntry = {
  /** 相对于任务配置 `files/` 的路径（正斜杠），运行时自动出现在 `ATTACHMENTS/<path>`。 */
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

export type ScheduleRunMeta = {
  id: string;
  scheduleId: string;
  userId: string;
  status: ScheduleRunStatus;
  triggerSource: "timer" | "manual";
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
