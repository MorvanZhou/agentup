import type { ProviderModelRef, UiLocale } from "../../model/runtime/runtime";
import { DesktopApiError } from "./error";
import type { RuntimeHttp } from "./http";

export type ScheduleCreatedByDto = {
  kind: "agent" | "user" | "template";
  agentId?: string;
};

/** 展示任务入口，不决定执行方。 */
export type ScheduleLinkedSurfaceDto =
  | { type: "agent"; agentId: string }
  | { type: "group"; groupId: string };

export type ScheduleTimeTriggerDto = {
  kind: "cron" | "interval";
  expr: string;
  timezone: string;
};

/** 条件探针：interval 轮询 command，exit 0 才跑 executor */
export type ScheduleConditionTriggerDto = {
  kind: "condition";
  command: string;
  interval: string;
};

/** 仅手动任务：可从任务详情运行，不会被后台自动触发。 */
export type ScheduleManualTriggerDto = {
  kind: "manual";
};

export type ScheduleTriggerDto =
  | ScheduleTimeTriggerDto
  | ScheduleConditionTriggerDto
  | ScheduleManualTriggerDto;

export type ScheduleModelSpecDto =
  | { mode: "inherit" }
  | { mode: "fixed"; ref: ProviderModelRef };

export type ScheduleExecutionModeDto = "agent" | "script";

export type ScheduleRunStatusDto = "running" | "completed" | "failed" | "skipped_busy";

/** 运行结果分层。旧记录可能没有，界面回落到 status。 */
export type ScheduleRunOutcomeDto = "completed" | "failed" | "skipped" | "attention";

export type ScheduleFileDto = {
  path: string;
  fullPath: string;
  size: number;
};

/** 可在市场或本机交换的任务模板；刻意不包含本机任务 ID 与运行记录。 */
export type TaskTemplateDto = {
  schemaVersion: 1;
  title: string;
  description?: string;
  triggers: Array<
    | { type: "schedule"; kind: "cron" | "interval"; expr: string; timezone: string }
    | { type: "condition"; command: string; interval: string }
    | { type: "manual" }
  >;
  executor:
    | { kind: "code"; command: string }
    | {
        kind: "model";
        prompt: string;
        modelBinding: { provider: { templateId: string; modelId: string } };
      };
  files: Array<{ path: string; contentBase64: string }>;
};

export type ScheduleUploadFileInputDto = {
  name: string;
  contentBase64?: string;
  sourcePath?: string;
};

export type ScheduleWorkspaceFileSpecDto =
  | string
  | {
      sourcePath: string;
      targetPath?: string;
    };

export type ScheduleDto = {
  id: string;
  userId: string;
  title: string;
  enabled: boolean;
  running: boolean;
  /** 历史运行次数（含进行中与已结束）。 */
  runCount: number;
  /** 任务配置依赖文件（存放在 schedules/<id>/files/）。 */
  files: ScheduleFileDto[];
  createdBy?: ScheduleCreatedByDto;
  /** 展示挂靠。旧响应若只有 scope，解析时会投影到这里。 */
  linkedSurfaces?: ScheduleLinkedSurfaceDto[];
  /** 执行方式：`"agent"`（默认）或 `"script"`（纯脚本直跑，免模型）。 */
  executionMode?: ScheduleExecutionModeDto;
  /** 纯脚本直跑模式下执行的 Shell 命令。 */
  command?: string;
  prompt: string;
  trigger: ScheduleTriggerDto;
  /** 多触发器 OR；缺省视为 [trigger]。 */
  triggers?: ScheduleTriggerDto[];
  model: ScheduleModelSpecDto;
  unattendedAckAt: string;
  /** 已落地的对话提议键（用于跨切页/重启恢复卡片已创建、已更新态）。 */
  appliedProposalKeys?: string[];
  nextRunAt: string | null;
  /** 条件探针下次轮询；无条件触发器时缺省/null */
  conditionNextAt?: string | null;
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

/** 手动运行落点：独立工作区，或所属 Agent/群会话。 */
export type ScheduleLaunchTargetDto = "isolated" | "thread";

export type ScheduleRunDto = {
  id: string;
  scheduleId: string;
  userId: string;
  status: ScheduleRunStatusDto;
  outcome?: ScheduleRunOutcomeDto;
  triggerSource: "timer" | "manual";
  /** 本轮落点；旧记录可能缺省，视为 isolated */
  launchTarget?: ScheduleLaunchTargetDto;
  summary: string | null;
  error: string | null;
  modelRef: ProviderModelRef | null;
  artifacts: ScheduleArtifactDto[];
  startedAt: string;
  finishedAt: string | null;
};

/** 条件探针结果（与 runs 分离） */
export type ScheduleProbeOutcomeDto = "fired" | "not_fired" | "error" | "skipped_busy";

export type ScheduleProbeSkipReasonDto = "executor_running" | "probe_in_flight";

export type ScheduleProbeDto = {
  id: string;
  scheduleId: string;
  userId: string;
  command: string;
  interval: string;
  fired: boolean;
  outcome: ScheduleProbeOutcomeDto;
  skipReason?: ScheduleProbeSkipReasonDto;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
  startedAt: string;
  finishedAt: string;
};

export type ScheduleFinishedNoticeDto = {
  scheduleId: string;
  scheduleTitle: string;
  runId: string;
  status: "completed" | "failed";
  outcome?: ScheduleRunOutcomeDto;
  summary: string | null;
  error: string | null;
  finishedAt: string;
};

export type ScheduleCreateInput = {
  title: string;
  enabled?: boolean;
  createdBy?: ScheduleCreatedByDto;
  linkedSurfaces?: ScheduleLinkedSurfaceDto[];
  executionMode?: ScheduleExecutionModeDto;
  command?: string;
  prompt: string;
  trigger: ScheduleTriggerDto;
  triggers?: ScheduleTriggerDto[];
  model?: ScheduleModelSpecDto;
  unattendedAck: boolean;
  proposalKey?: string;
  stagingDir?: string;
  workspaceFiles?: ScheduleWorkspaceFileSpecDto[];
  uploadFiles?: ScheduleUploadFileInputDto[];
};

export type ScheduleUpdateInput = {
  title?: string;
  enabled?: boolean;
  createdBy?: ScheduleCreatedByDto;
  linkedSurfaces?: ScheduleLinkedSurfaceDto[];
  executionMode?: ScheduleExecutionModeDto;
  command?: string;
  prompt?: string;
  trigger?: ScheduleTriggerDto;
  triggers?: ScheduleTriggerDto[];
  model?: ScheduleModelSpecDto;
  proposalKey?: string;
  stagingDir?: string;
  workspaceFiles?: ScheduleWorkspaceFileSpecDto[];
  removeFiles?: string[];
};

/** 旧响应只带 scope 时投影成展示挂靠，执行者不再保留。 */
function projectLegacyScope(raw: unknown): ScheduleLinkedSurfaceDto[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const obj = raw as Record<string, unknown>;
  if (obj.type === "group" && typeof obj.groupId === "string" && obj.groupId.trim()) {
    return [{ type: "group", groupId: obj.groupId.trim() }];
  }
  if (obj.type === "agent" && typeof obj.agentId === "string" && obj.agentId.trim()) {
    return [{ type: "agent", agentId: obj.agentId.trim() }];
  }
  if (typeof obj.agentId === "string" && obj.agentId.trim()) {
    return [{ type: "agent", agentId: obj.agentId.trim() }];
  }
  return [];
}

function parseCreatedBy(raw: unknown): ScheduleCreatedByDto | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (obj.kind !== "agent" && obj.kind !== "user" && obj.kind !== "template") return undefined;
  return {
    kind: obj.kind,
    ...(typeof obj.agentId === "string" && obj.agentId.trim() ? { agentId: obj.agentId } : {}),
  };
}

function parseLinkedSurfaces(raw: unknown): ScheduleLinkedSurfaceDto[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const surfaces: ScheduleLinkedSurfaceDto[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    if (obj.type === "agent" && typeof obj.agentId === "string" && obj.agentId.trim()) {
      surfaces.push({ type: "agent", agentId: obj.agentId });
      continue;
    }
    if (obj.type === "group" && typeof obj.groupId === "string" && obj.groupId.trim()) {
      surfaces.push({ type: "group", groupId: obj.groupId });
    }
  }
  return surfaces;
}

/**
 * 解析触发器：兼容两套线格式。
 * - Schedule 兼容面：`{ kind:'condition'|'cron'|'interval', … }`
 * - Task 权威面（`/tasks` enrich）：`{ type:'condition', command, interval }`
 *   或 `{ type:'schedule', kind:'cron'|'interval', expr, timezone }`
 * 若不认 `type:'condition'`，会误落成空 cron，编辑页就只剩「Cron 触发器」。
 */
export function parseTrigger(raw: unknown): ScheduleTriggerDto {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (obj.kind === "manual" || obj.type === "manual") {
    return { kind: "manual" };
  }
  const isCondition =
    obj.kind === "condition" ||
    obj.type === "condition";
  if (isCondition) {
    return {
      kind: "condition",
      command: typeof obj.command === "string" ? obj.command : "",
      interval:
        typeof obj.interval === "string" && obj.interval.trim() ? obj.interval.trim() : "1m",
    };
  }
  const kind =
    obj.kind === "interval" || obj.kind === "cron"
      ? obj.kind
      : // 无 kind 时勿默成 cron（否则 Task condition 丢字段会静默变 Cron）
        null;
  if (!kind || typeof obj.expr !== "string" || !obj.expr.trim()) {
    // 坏数据兜底：仍给可展示的 daily，避免整页崩；调用方应以 condition 分支为准
    return {
      kind: "cron",
      expr: typeof obj.expr === "string" && obj.expr.trim() ? obj.expr.trim() : "0 9 * * *",
      timezone: typeof obj.timezone === "string" && obj.timezone.trim() ? obj.timezone : "UTC",
    };
  }
  return {
    kind,
    expr: obj.expr.trim(),
    timezone: typeof obj.timezone === "string" && obj.timezone.trim() ? obj.timezone : "UTC",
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

function parseOutcome(raw: unknown): ScheduleRunOutcomeDto | undefined {
  if (raw === "completed" || raw === "failed" || raw === "skipped" || raw === "attention") {
    return raw;
  }
  return undefined;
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

function parseFileEntries(raw: unknown): ScheduleFileDto[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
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
    files: parseFileEntries(obj.files),
    ...(parseCreatedBy(obj.createdBy) ? { createdBy: parseCreatedBy(obj.createdBy) } : {}),
    linkedSurfaces: parseLinkedSurfaces(obj.linkedSurfaces) ?? projectLegacyScope(obj.scope),
    executionMode: obj.executionMode === "script" ? "script" : "agent",
    command: typeof obj.command === "string" ? obj.command : "",
    prompt: typeof obj.prompt === "string" ? obj.prompt : "",
    trigger: parseTrigger(obj.trigger),
    triggers: Array.isArray(obj.triggers)
      ? obj.triggers.map((item) => parseTrigger(item))
      : undefined,
    model: parseModelSpec(obj.model),
    unattendedAckAt: typeof obj.unattendedAckAt === "string" ? obj.unattendedAckAt : "",
    appliedProposalKeys: Array.isArray(obj.appliedProposalKeys)
      ? obj.appliedProposalKeys.filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
      : [],
    nextRunAt: typeof obj.nextRunAt === "string" ? obj.nextRunAt : null,
    conditionNextAt:
      typeof obj.conditionNextAt === "string"
        ? obj.conditionNextAt
        : obj.conditionNextAt === null
          ? null
          : undefined,
    lastRunAt: typeof obj.lastRunAt === "string" ? obj.lastRunAt : null,
    lastRunStatus: parseStatus(obj.lastRunStatus),
    createdAt: typeof obj.createdAt === "string" ? obj.createdAt : "",
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : "",
  };
}

export function parseScheduleProbe(raw: unknown): ScheduleProbeDto {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new DesktopApiError("无效的条件探针记录");
  }
  const obj = raw as Record<string, unknown>;
  const fired = obj.fired === true;
  let outcome: ScheduleProbeOutcomeDto =
    obj.outcome === "fired" ||
    obj.outcome === "not_fired" ||
    obj.outcome === "error" ||
    obj.outcome === "skipped_busy"
      ? obj.outcome
      : fired
        ? "fired"
        : typeof obj.error === "string" && obj.error
          ? "error"
          : "not_fired";
  const skipReason: ScheduleProbeSkipReasonDto | undefined =
    obj.skipReason === "executor_running" || obj.skipReason === "probe_in_flight"
      ? obj.skipReason
      : undefined;
  return {
    id: typeof obj.id === "string" ? obj.id : "",
    scheduleId: typeof obj.scheduleId === "string" ? obj.scheduleId : "",
    userId: typeof obj.userId === "string" ? obj.userId : "",
    command: typeof obj.command === "string" ? obj.command : "",
    interval: typeof obj.interval === "string" ? obj.interval : "",
    fired: outcome === "fired",
    outcome,
    ...(outcome === "skipped_busy" && skipReason ? { skipReason } : {}),
    exitCode:
      typeof obj.exitCode === "number" && Number.isFinite(obj.exitCode) ? obj.exitCode : null,
    stdout: typeof obj.stdout === "string" ? obj.stdout : "",
    stderr: typeof obj.stderr === "string" ? obj.stderr : "",
    error: typeof obj.error === "string" ? obj.error : null,
    startedAt: typeof obj.startedAt === "string" ? obj.startedAt : "",
    finishedAt: typeof obj.finishedAt === "string" ? obj.finishedAt : "",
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
  const launchTarget: ScheduleLaunchTargetDto | undefined =
    obj.launchTarget === "thread" || obj.launchTarget === "isolated"
      ? obj.launchTarget
      : undefined;
  const outcome = parseOutcome(obj.outcome);
  return {
    id: typeof obj.id === "string" ? obj.id : "",
    scheduleId: typeof obj.scheduleId === "string" ? obj.scheduleId : "",
    userId: typeof obj.userId === "string" ? obj.userId : "",
    status: parseStatus(obj.status) ?? "failed",
    ...(outcome ? { outcome } : {}),
    triggerSource: obj.triggerSource === "manual" ? "manual" : "timer",
    ...(launchTarget ? { launchTarget } : {}),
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
    const outcome = parseOutcome(rec.outcome);
    return [
      {
        scheduleId: rec.scheduleId,
        scheduleTitle: typeof rec.scheduleTitle === "string" ? rec.scheduleTitle : "",
        runId: rec.runId,
        status: rec.status,
        ...(outcome ? { outcome } : {}),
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
  const payload = await http.request(`/tasks?${params.toString()}`, token);
  const list = Array.isArray(payload.tasks)
    ? payload.tasks
    : Array.isArray(payload.schedules)
      ? payload.schedules
      : [];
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
    `/tasks/${encodeURIComponent(scheduleId)}?user_id=${encodeURIComponent(userId)}`,
    locale,
  );
  const payload = await http.request(url, token);
  return parseSchedule(payload.task ?? payload.schedule);
}

export async function createSchedule(
  http: RuntimeHttp,
  token: string,
  userId: string,
  input: ScheduleCreateInput,
  locale?: UiLocale,
): Promise<ScheduleDto> {
  const payload = await http.request(
    withLang("/tasks", locale),
    token,
    {
      user_id: userId,
      ...input,
    },
    "POST",
  );
  return parseSchedule(payload.task ?? payload.schedule);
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
    withLang(`/tasks/${encodeURIComponent(scheduleId)}`, locale),
    token,
    {
      user_id: userId,
      ...patch,
    },
    "PATCH",
  );
  return parseSchedule(payload.task ?? payload.schedule);
}

export async function deleteSchedule(
  http: RuntimeHttp,
  token: string,
  userId: string,
  scheduleId: string,
  locale?: UiLocale,
): Promise<void> {
  const url = withLang(
    `/tasks/${encodeURIComponent(scheduleId)}?user_id=${encodeURIComponent(userId)}`,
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
    `/tasks/${encodeURIComponent(scheduleId)}/runs?${params.toString()}`,
    locale,
  );
  const payload = await http.request(url, token);
  const list = Array.isArray(payload.runs) ? payload.runs : [];
  return list.map(parseScheduleRun);
}

export async function listScheduleProbes(
  http: RuntimeHttp,
  token: string,
  userId: string,
  scheduleId: string,
  limit = 50,
  locale?: UiLocale,
): Promise<ScheduleProbeDto[]> {
  const params = new URLSearchParams({
    user_id: userId,
    limit: String(limit),
  });
  const url = withLang(
    `/tasks/${encodeURIComponent(scheduleId)}/probes?${params.toString()}`,
    locale,
  );
  const payload = await http.request(url, token);
  const list = Array.isArray(payload.probes) ? payload.probes : [];
  return list.map(parseScheduleProbe);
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
    `/tasks/${encodeURIComponent(scheduleId)}/runs/${encodeURIComponent(runId)}?user_id=${encodeURIComponent(userId)}`,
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
  launchTarget?: ScheduleLaunchTargetDto,
): Promise<ScheduleRunDto> {
  const payload = await http.request(
    withLang(`/tasks/${encodeURIComponent(scheduleId)}/run-now`, locale),
    token,
    {
      user_id: userId,
      // 手动落点：缺省 isolated；thread 仅模型型
      ...(launchTarget ? { launch_target: launchTarget } : {}),
    },
    "POST",
  );
  return parseScheduleRun(payload.run);
}

export async function addScheduleFiles(
  http: RuntimeHttp,
  token: string,
  userId: string,
  scheduleId: string,
  input: {
    workspaceFiles?: ScheduleWorkspaceFileSpecDto[];
    uploadFiles?: ScheduleUploadFileInputDto[];
  },
  locale?: UiLocale,
): Promise<ScheduleFileDto[]> {
  const payload = await http.request(
    withLang(`/tasks/${encodeURIComponent(scheduleId)}/files`, locale),
    token,
    {
      user_id: userId,
      ...input,
    },
    "POST",
  );
  return parseFileEntries(payload.files);
}

export async function deleteScheduleFile(
  http: RuntimeHttp,
  token: string,
  userId: string,
  scheduleId: string,
  relPath: string,
  locale?: UiLocale,
): Promise<ScheduleFileDto[]> {
  const params = new URLSearchParams({
    user_id: userId,
    path: relPath,
  });
  const url = withLang(
    `/tasks/${encodeURIComponent(scheduleId)}/files?${params.toString()}`,
    locale,
  );
  const payload = await http.request(url, token, undefined, "DELETE");
  return parseFileEntries(payload.files);
}

export async function exportTaskTemplate(
  http: RuntimeHttp,
  token: string,
  userId: string,
  scheduleId: string,
  locale?: UiLocale,
): Promise<{ bytes: ArrayBuffer; title: string; fileCount: number }> {
  const url = withLang(
    `/tasks/${encodeURIComponent(scheduleId)}/export-template?user_id=${encodeURIComponent(userId)}`,
    locale,
  );
  const { body, headers } = await http.requestBinary(url, token);
  const fileCount = Number(headers.get("x-task-file-count") ?? "0");
  let title = "";
  try {
    title = decodeURIComponent(headers.get("x-task-template-title") ?? "");
  } catch {
    title = "";
  }
  return {
    bytes: body,
    title,
    fileCount: Number.isFinite(fileCount) ? fileCount : 0,
  };
}

export async function importTaskTemplateZip(
  http: RuntimeHttp,
  token: string,
  userId: string,
  bytes: ArrayBuffer,
  options: { unattendedAck: boolean },
  locale?: UiLocale,
): Promise<ScheduleDto> {
  const params = new URLSearchParams({
    user_id: userId,
    unattendedAck: options.unattendedAck ? "true" : "false",
  });
  const payload = await http.postBytes(
    withLang(`/tasks/import-template?${params.toString()}`, locale),
    token,
    bytes,
    "application/zip",
  );
  return parseSchedule(payload.task);
}

export async function importTaskTemplate(
  http: RuntimeHttp,
  token: string,
  userId: string,
  template: TaskTemplateDto,
  options: { linkedSurfaces?: ScheduleLinkedSurfaceDto[]; unattendedAck: boolean },
  locale?: UiLocale,
): Promise<ScheduleDto> {
  const payload = await http.request(
    withLang("/tasks/import-template", locale),
    token,
    { user_id: userId, template, ...options },
    "POST",
  );
  return parseSchedule(payload.task);
}
