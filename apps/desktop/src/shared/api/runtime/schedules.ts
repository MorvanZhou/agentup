import type { ProviderModelRef, UiLocale } from "../../model/runtime/runtime";
import { DesktopApiError } from "./error";
import type { RuntimeHttp } from "./http";

export type ScheduleScopeDto =
  | {
      type: "agent";
      agentId: string;
    }
  | {
      type: "group";
      groupId: string;
      executorAgentId: string;
    };

export type ScheduleTriggerDto = {
  kind: "cron" | "interval";
  expr: string;
  timezone: string;
};

export type ScheduleModelSpecDto =
  | { mode: "inherit" }
  | { mode: "fixed"; ref: ProviderModelRef };

export type ScheduleRunStatusDto = "running" | "completed" | "failed" | "skipped_busy";

export type ScheduleDto = {
  id: string;
  userId: string;
  title: string;
  enabled: boolean;
  running: boolean;
  /** 历史运行次数（含进行中与已结束）。 */
  runCount: number;
  scope: ScheduleScopeDto;
  prompt: string;
  trigger: ScheduleTriggerDto;
  model: ScheduleModelSpecDto;
  unattendedAckAt: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunStatus: ScheduleRunStatusDto | null;
  createdAt: string;
  updatedAt: string;
};

export type ScheduleArtifactDto = {
  path: string;
  fullPath: string;
  size: number;
};

export type ScheduleRunDto = {
  id: string;
  scheduleId: string;
  userId: string;
  status: ScheduleRunStatusDto;
  triggerSource: "timer" | "manual";
  summary: string | null;
  error: string | null;
  modelRef: ProviderModelRef | null;
  artifacts: ScheduleArtifactDto[];
  startedAt: string;
  finishedAt: string | null;
};

export type ScheduleFinishedNoticeDto = {
  scheduleId: string;
  scheduleTitle: string;
  runId: string;
  status: "completed" | "failed";
  summary: string | null;
  error: string | null;
  finishedAt: string;
};

export type ScheduleCreateInput = {
  title: string;
  enabled?: boolean;
  scope: ScheduleScopeDto;
  prompt: string;
  trigger: ScheduleTriggerDto;
  model?: ScheduleModelSpecDto;
  unattendedAck: boolean;
};

export type ScheduleUpdateInput = {
  title?: string;
  enabled?: boolean;
  scope?: ScheduleScopeDto;
  prompt?: string;
  trigger?: ScheduleTriggerDto;
  model?: ScheduleModelSpecDto;
};

function parseScope(raw: unknown): ScheduleScopeDto {
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (obj.type === "group" && typeof obj.groupId === "string") {
      return {
        type: "group",
        groupId: obj.groupId,
        executorAgentId: typeof obj.executorAgentId === "string" ? obj.executorAgentId : "",
      };
    }
    if (typeof obj.agentId === "string") {
      return { type: "agent", agentId: obj.agentId };
    }
  }
  return { type: "agent", agentId: "personal-assistant" };
}

function parseTrigger(raw: unknown): ScheduleTriggerDto {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const kind = obj.kind === "interval" ? "interval" : "cron";
  return {
    kind,
    expr: typeof obj.expr === "string" ? obj.expr : "",
    timezone: typeof obj.timezone === "string" ? obj.timezone : "UTC",
  };
}

function parseModelSpec(raw: unknown): ScheduleModelSpecDto {
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (obj.mode === "fixed" && obj.ref && typeof obj.ref === "object") {
      const ref = obj.ref as Record<string, unknown>;
      if (typeof ref.templateId === "string" && typeof ref.modelId === "string") {
        return {
          mode: "fixed",
          ref: {
            templateId: ref.templateId,
            modelId: ref.modelId,
            ...(typeof ref.connectionId === "string" && ref.connectionId
              ? { connectionId: ref.connectionId }
              : {}),
          },
        };
      }
    }
  }
  return { mode: "inherit" };
}

function parseStatus(raw: unknown): ScheduleRunStatusDto | null {
  if (
    raw === "running" ||
    raw === "completed" ||
    raw === "failed" ||
    raw === "skipped_busy"
  ) {
    return raw;
  }
  return null;
}

export function parseSchedule(raw: unknown): ScheduleDto {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new DesktopApiError("无效的定时任务数据");
  }
  const obj = raw as Record<string, unknown>;
  const runCountRaw = Number(obj.runCount);
  return {
    id: typeof obj.id === "string" ? obj.id : "",
    userId: typeof obj.userId === "string" ? obj.userId : "",
    title: typeof obj.title === "string" ? obj.title : "",
    enabled: obj.enabled !== false,
    running: obj.running === true,
    runCount: Number.isFinite(runCountRaw) && runCountRaw > 0 ? Math.floor(runCountRaw) : 0,
    scope: parseScope(obj.scope),
    prompt: typeof obj.prompt === "string" ? obj.prompt : "",
    trigger: parseTrigger(obj.trigger),
    model: parseModelSpec(obj.model),
    unattendedAckAt: typeof obj.unattendedAckAt === "string" ? obj.unattendedAckAt : "",
    nextRunAt: typeof obj.nextRunAt === "string" ? obj.nextRunAt : null,
    lastRunAt: typeof obj.lastRunAt === "string" ? obj.lastRunAt : null,
    lastRunStatus: parseStatus(obj.lastRunStatus),
    createdAt: typeof obj.createdAt === "string" ? obj.createdAt : "",
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : "",
  };
}

export function parseScheduleRun(raw: unknown): ScheduleRunDto {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new DesktopApiError("无效的定时任务运行记录");
  }
  const obj = raw as Record<string, unknown>;
  const artifactsRaw = Array.isArray(obj.artifacts) ? obj.artifacts : [];
  const artifacts: ScheduleArtifactDto[] = artifactsRaw.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const rec = item as Record<string, unknown>;
    if (typeof rec.path !== "string") return [];
    return [
      {
        path: rec.path,
        fullPath: typeof rec.fullPath === "string" ? rec.fullPath : rec.path,
        size: typeof rec.size === "number" && Number.isFinite(rec.size) ? rec.size : 0,
      },
    ];
  });
  let modelRef: ProviderModelRef | null = null;
  if (obj.modelRef && typeof obj.modelRef === "object") {
    const mr = obj.modelRef as Record<string, unknown>;
    if (typeof mr.templateId === "string" && typeof mr.modelId === "string") {
      modelRef = {
        templateId: mr.templateId,
        modelId: mr.modelId,
        ...(typeof mr.connectionId === "string" && mr.connectionId
          ? { connectionId: mr.connectionId }
          : {}),
      };
    }
  }
  return {
    id: typeof obj.id === "string" ? obj.id : "",
    scheduleId: typeof obj.scheduleId === "string" ? obj.scheduleId : "",
    userId: typeof obj.userId === "string" ? obj.userId : "",
    status: parseStatus(obj.status) ?? "failed",
    triggerSource: obj.triggerSource === "manual" ? "manual" : "timer",
    summary: typeof obj.summary === "string" ? obj.summary : null,
    error: typeof obj.error === "string" ? obj.error : null,
    modelRef,
    artifacts,
    startedAt: typeof obj.startedAt === "string" ? obj.startedAt : "",
    finishedAt: typeof obj.finishedAt === "string" ? obj.finishedAt : null,
  };
}

export function parseSchedulePulsePayload(raw: unknown): {
  runningIds: string[];
  recentFinished: ScheduleFinishedNoticeDto[];
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { runningIds: [], recentFinished: [] };
  }
  const obj = raw as Record<string, unknown>;
  const runningIds = Array.isArray(obj.runningIds)
    ? obj.runningIds.filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
    : [];
  const recentRaw = Array.isArray(obj.recentFinished) ? obj.recentFinished : [];
  const recentFinished: ScheduleFinishedNoticeDto[] = recentRaw.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.scheduleId !== "string" ||
      typeof rec.runId !== "string" ||
      (rec.status !== "completed" && rec.status !== "failed")
    ) {
      return [];
    }
    return [
      {
        scheduleId: rec.scheduleId,
        scheduleTitle: typeof rec.scheduleTitle === "string" ? rec.scheduleTitle : "",
        runId: rec.runId,
        status: rec.status,
        summary: typeof rec.summary === "string" ? rec.summary : null,
        error: typeof rec.error === "string" ? rec.error : null,
        finishedAt: typeof rec.finishedAt === "string" ? rec.finishedAt : "",
      },
    ];
  });
  return { runningIds, recentFinished };
}

function withLang(url: string, locale?: UiLocale): string {
  if (!locale) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}lang=${encodeURIComponent(locale)}`;
}

export async function listSchedules(
  http: RuntimeHttp,
  token: string,
  userId: string,
  filter?: { agentId?: string; groupId?: string },
): Promise<ScheduleDto[]> {
  const params = new URLSearchParams({ user_id: userId });
  if (filter?.agentId) params.set("agent_id", filter.agentId);
  if (filter?.groupId) params.set("group_id", filter.groupId);
  const payload = await http.request(`/schedules?${params.toString()}`, token);
  const list = Array.isArray(payload.schedules) ? payload.schedules : [];
  return list.map(parseSchedule);
}

export async function getSchedule(
  http: RuntimeHttp,
  token: string,
  userId: string,
  scheduleId: string,
  locale?: UiLocale,
): Promise<ScheduleDto> {
  const url = withLang(
    `/schedules/${encodeURIComponent(scheduleId)}?user_id=${encodeURIComponent(userId)}`,
    locale,
  );
  const payload = await http.request(url, token);
  return parseSchedule(payload.schedule);
}

export async function createSchedule(
  http: RuntimeHttp,
  token: string,
  userId: string,
  input: ScheduleCreateInput,
  locale?: UiLocale,
): Promise<ScheduleDto> {
  const payload = await http.request(
    withLang("/schedules", locale),
    token,
    {
      user_id: userId,
      ...input,
    },
    "POST",
  );
  return parseSchedule(payload.schedule);
}

export async function updateSchedule(
  http: RuntimeHttp,
  token: string,
  userId: string,
  scheduleId: string,
  patch: ScheduleUpdateInput,
  locale?: UiLocale,
): Promise<ScheduleDto> {
  const payload = await http.request(
    withLang(`/schedules/${encodeURIComponent(scheduleId)}`, locale),
    token,
    {
      user_id: userId,
      ...patch,
    },
    "PATCH",
  );
  return parseSchedule(payload.schedule);
}

export async function deleteSchedule(
  http: RuntimeHttp,
  token: string,
  userId: string,
  scheduleId: string,
  locale?: UiLocale,
): Promise<void> {
  const url = withLang(
    `/schedules/${encodeURIComponent(scheduleId)}?user_id=${encodeURIComponent(userId)}`,
    locale,
  );
  await http.request(url, token, undefined, "DELETE");
}

export async function listScheduleRuns(
  http: RuntimeHttp,
  token: string,
  userId: string,
  scheduleId: string,
  limit = 50,
  locale?: UiLocale,
): Promise<ScheduleRunDto[]> {
  const params = new URLSearchParams({
    user_id: userId,
    limit: String(limit),
  });
  const url = withLang(
    `/schedules/${encodeURIComponent(scheduleId)}/runs?${params.toString()}`,
    locale,
  );
  const payload = await http.request(url, token);
  const list = Array.isArray(payload.runs) ? payload.runs : [];
  return list.map(parseScheduleRun);
}

export async function getScheduleRun(
  http: RuntimeHttp,
  token: string,
  userId: string,
  scheduleId: string,
  runId: string,
  locale?: UiLocale,
): Promise<ScheduleRunDto> {
  const url = withLang(
    `/schedules/${encodeURIComponent(scheduleId)}/runs/${encodeURIComponent(runId)}?user_id=${encodeURIComponent(userId)}`,
    locale,
  );
  const payload = await http.request(url, token);
  return parseScheduleRun(payload.run);
}

export async function runScheduleNow(
  http: RuntimeHttp,
  token: string,
  userId: string,
  scheduleId: string,
  locale?: UiLocale,
): Promise<ScheduleRunDto> {
  const payload = await http.request(
    withLang(`/schedules/${encodeURIComponent(scheduleId)}/run-now`, locale),
    token,
    { user_id: userId },
    "POST",
  );
  return parseScheduleRun(payload.run);
}
