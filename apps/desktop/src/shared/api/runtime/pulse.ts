import type { RuntimeHttp } from "./http";
import {
  parseAttentionPayload,
  parseBackgroundJob,
  parseDelegationTask,
  type AttentionSnapshot,
  type BackgroundJobDto,
  type DelegationTaskDto,
} from "./chat";
import { parseGroupsPayload, type GroupRoom } from "./groups";
import {
  parseSchedulePulsePayload,
  type ScheduleFinishedNoticeDto,
} from "./schedules";
import { DesktopApiError } from "./error";

/** Computer / Browser 平台首装准备态（协助卡白话）。 */
export type PlatformPreparePhaseDto = "preparing" | "ready" | "failed";

export type PlatformPrepareSnapshotDto = {
  computer: PlatformPreparePhaseDto | null;
  browser: PlatformPreparePhaseDto | null;
};

export type DesktopPulseSnapshot = {
  attention: AttentionSnapshot;
  runningDelegations: DelegationTaskDto[];
  unseenDelegations: DelegationTaskDto[];
  runningJobs: BackgroundJobDto[];
  unseenJobs: BackgroundJobDto[];
  runningScheduleIds: string[];
  recentFinishedSchedules: ScheduleFinishedNoticeDto[];
  groups: GroupRoom[];
  /** 会话 / 群模型变更代数；缺省 0（旧 runtime） */
  sessionModelEpoch: number;
  platformPrepare: PlatformPrepareSnapshotDto;
};

function readTaskBucket(value: unknown, key: "running" | "unseen"): unknown[] {
  if (!value || typeof value !== "object") return [];
  const bucket = (value as Record<string, unknown>)[key];
  return Array.isArray(bucket) ? bucket : [];
}

/** 一次拉齐 attention + fleets + 本机群列表（无云 backfill）。 */
export async function desktopPulse(
  http: RuntimeHttp,
  token: string,
  userId: string,
): Promise<DesktopPulseSnapshot> {
  const payload = await http.request(
    `/desktop-pulse?user_id=${encodeURIComponent(userId)}`,
    token,
  );
  const attentionRaw = payload.attention;
  if (!attentionRaw || typeof attentionRaw !== "object" || Array.isArray(attentionRaw)) {
    throw new DesktopApiError("桌面脉冲无效");
  }
  // Tasks 权威字段；旧 runtime 仅有 schedules
  const schedulePulse = parseSchedulePulsePayload(payload.tasks ?? payload.schedules);
  const epochRaw = payload.session_model_epoch;
  const sessionModelEpoch =
    typeof epochRaw === "number" && Number.isFinite(epochRaw) ? Math.max(0, Math.floor(epochRaw)) : 0;
  return {
    attention: parseAttentionPayload(attentionRaw as Record<string, unknown>),
    runningDelegations: readTaskBucket(payload.delegations, "running").map(parseDelegationTask),
    unseenDelegations: readTaskBucket(payload.delegations, "unseen").map(parseDelegationTask),
    runningJobs: readTaskBucket(payload.background_jobs, "running").map(parseBackgroundJob),
    unseenJobs: readTaskBucket(payload.background_jobs, "unseen").map(parseBackgroundJob),
    runningScheduleIds: schedulePulse.runningIds,
    recentFinishedSchedules: schedulePulse.recentFinished,
    groups: parseGroupsPayload(payload.groups),
    sessionModelEpoch,
    platformPrepare: parsePlatformPrepare(payload.platform_prepare),
  };
}

function parsePlatformPrepare(raw: unknown): PlatformPrepareSnapshotDto {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { computer: null, browser: null };
  }
  const row = raw as Record<string, unknown>;
  return {
    computer: asPreparePhase(row.computer),
    browser: asPreparePhase(row.browser),
  };
}

function asPreparePhase(value: unknown): PlatformPreparePhaseDto | null {
  if (value === "preparing" || value === "ready" || value === "failed") return value;
  return null;
}
