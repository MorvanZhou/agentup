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

export type ScheduleRunStatus = "running" | "completed" | "failed" | "skipped_busy";

export type ScheduleRecord = {
  id: string;
  userId: string;
  title: string;
  enabled: boolean;
  scope: ScheduleScope;
  prompt: string;
  trigger: ScheduleTrigger;
  model: ScheduleModelSpec;
  unattendedAckAt: string;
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
