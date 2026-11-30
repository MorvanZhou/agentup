import type { Hono } from "hono";

import {
  ScheduleError,
  type ScheduleExecutionMode,
  type ScheduleModelSpec,
  type ScheduleScope,
  type ScheduleTrigger,
  type ScheduleUploadFileInput,
  type ScheduleWorkspaceFileSpec,
} from "../../session/schedule/index.js";
import { MAX_ATTACHMENT_BODY_BYTES } from "../../session/workspace/attachments.js";
import {
  bearer,
  json,
  optionalText,
  readJson,
  requireUserId,
  text,
  uiLocaleFromRequest,
  type LocalAppDeps,
  type LocalAppEnv,
} from "../http.js";

function parseScope(raw: unknown): ScheduleScope {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ScheduleError("无效的任务归属配置", 400);
  }
  const obj = raw as Record<string, unknown>;
  if (obj.type === "agent" && typeof obj.agentId === "string") {
    return { type: "agent", agentId: obj.agentId };
  }
  if (
    obj.type === "group" &&
    typeof obj.groupId === "string" &&
    typeof obj.executorAgentId === "string"
  ) {
    return {
      type: "group",
      groupId: obj.groupId,
      executorAgentId: obj.executorAgentId,
    };
  }
  throw new ScheduleError("无效的任务归属配置", 400);
}

function parseTrigger(raw: unknown): ScheduleTrigger {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ScheduleError("无效的触发规则", 400);
  }
  const obj = raw as Record<string, unknown>;
  const kind = obj.kind === "cron" || obj.kind === "interval" ? obj.kind : null;
  if (!kind || typeof obj.expr !== "string") {
    throw new ScheduleError("无效的触发规则", 400);
  }
  const timezone = typeof obj.timezone === "string" ? obj.timezone : "";
  return { kind, expr: obj.expr, timezone };
}

function parseExecutionMode(raw: unknown): ScheduleExecutionMode | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (raw === "agent" || raw === "script") return raw;
  throw new ScheduleError("无效的执行模式", 400);
}

function parseModelSpec(raw: unknown): ScheduleModelSpec {
  if (raw === undefined || raw === null) return { mode: "inherit" };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ScheduleError("无效的模型配置", 400);
  }
  const obj = raw as Record<string, unknown>;
  if (obj.mode === "inherit") return { mode: "inherit" };
  if (obj.mode === "fixed" && obj.ref && typeof obj.ref === "object") {
    const ref = obj.ref as Record<string, unknown>;
    if (typeof ref.templateId === "string" && typeof ref.modelId === "string") {
      return {
        mode: "fixed",
        ref: {
          templateId: ref.templateId,
          modelId: ref.modelId,
          ...(typeof ref.connectionId === "string" && ref.connectionId.trim()
            ? { connectionId: ref.connectionId.trim() }
            : {}),
        },
      };
    }
  }
  throw new ScheduleError("无效的模型配置", 400);
}

function parseWorkspaceFiles(raw: unknown): ScheduleWorkspaceFileSpec[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 50) {
    throw new ScheduleError("无效的依赖文件列表", 400);
  }
  const out: ScheduleWorkspaceFileSpec[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      out.push(item);
      continue;
    }
    if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      const sourcePath =
        typeof obj.sourcePath === "string"
          ? obj.sourcePath
          : typeof obj.source_path === "string"
            ? obj.source_path
            : "";
      const targetPath =
        typeof obj.targetPath === "string"
          ? obj.targetPath
          : typeof obj.target_path === "string"
            ? obj.target_path
            : undefined;
      if (!sourcePath) throw new ScheduleError("无效的依赖文件列表", 400);
      out.push(targetPath ? { sourcePath, targetPath } : { sourcePath });
      continue;
    }
    throw new ScheduleError("无效的依赖文件列表", 400);
  }
  return out;
}

function parseUploadFiles(raw: unknown): ScheduleUploadFileInput[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 50) {
    throw new ScheduleError("无效的上传文件列表", 400);
  }
  const out: ScheduleUploadFileInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      throw new ScheduleError("无效的上传文件列表", 400);
    }
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === "string" ? obj.name : "";
    const contentBase64 =
      typeof obj.contentBase64 === "string"
        ? obj.contentBase64
        : typeof obj.content_base64 === "string"
          ? obj.content_base64
          : undefined;
    const sourcePath =
      typeof obj.sourcePath === "string"
        ? obj.sourcePath
        : typeof obj.source_path === "string"
          ? obj.source_path
          : undefined;
    if (!name && !sourcePath) {
      throw new ScheduleError("无效的上传文件列表", 400);
    }
    out.push({
      name,
      ...(contentBase64 ? { contentBase64 } : {}),
      ...(sourcePath ? { sourcePath } : {}),
    });
  }
  return out;
}

function presentSchedule(
  schedules: LocalAppDeps["schedules"],
  userId: string,
  item: { id: string },
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  const running =
    extra && Object.prototype.hasOwnProperty.call(extra, "running")
      ? Boolean(extra.running)
      : schedules.isRunning(userId, item.id);
  return {
    ...item,
    ...extra,
    running,
    runCount: schedules.countRuns(userId, item.id),
    files: schedules.listFiles(userId, item.id),
  };
}

export function registerSchedulesRoutes(app: Hono<LocalAppEnv>, deps: LocalAppDeps): void {
  const { schedules } = deps;

  app.get("/schedules", (c) => {
    const token = bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    schedules.bindAuth(userId, token);
    const agentId = c.req.query("agent_id")?.trim() || undefined;
    const groupId = c.req.query("group_id")?.trim() || undefined;
    const items = schedules
      .list(userId, { agentId, groupId })
      .map((item) => presentSchedule(schedules, userId, item));
    return json(c, 200, { schedules: items });
  });

  app.post("/schedules", async (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const body = await readJson(c, { maxBytes: MAX_ATTACHMENT_BODY_BYTES });
    const userId = requireUserId(
      (typeof body.user_id === "string" ? body.user_id : c.req.query("user_id")) ?? "",
    );
    schedules.bindAuth(userId, token);

    const workspaceFiles = parseWorkspaceFiles(body.workspaceFiles ?? body.workspace_files);
    const uploadFiles = parseUploadFiles(body.uploadFiles ?? body.upload_files);
    const proposalKey =
      optionalText(body, "proposalKey") ?? optionalText(body, "proposal_key");
    const executionMode = parseExecutionMode(body.executionMode ?? body.execution_mode);
    const command = optionalText(body, "command");

    const created = schedules.create({
      userId,
      title: text(body, "title"),
      enabled: body.enabled === undefined ? true : Boolean(body.enabled),
      scope: parseScope(body.scope),
      ...(executionMode ? { executionMode } : {}),
      ...(command !== undefined ? { command } : {}),
      prompt: optionalText(body, "prompt") ?? "",
      trigger: parseTrigger(body.trigger),
      model: parseModelSpec(body.model),
      unattendedAck: body.unattendedAck === true || body.unattended_ack === true,
      ...(proposalKey ? { proposalKey } : {}),
      ...(workspaceFiles.length > 0 ? { workspaceFiles } : {}),
      ...(uploadFiles.length > 0 ? { uploadFiles } : {}),
      locale,
    });
    return json(c, 201, {
      schedule: presentSchedule(schedules, userId, created, { running: false }),
    });
  });

  app.get("/schedules/:id", (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    schedules.bindAuth(userId, token);
    const scheduleId = c.req.param("id");
    const item = schedules.get(userId, scheduleId, locale);
    return json(c, 200, {
      schedule: presentSchedule(schedules, userId, item),
    });
  });

  app.patch("/schedules/:id", async (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const body = await readJson(c, { maxBytes: MAX_ATTACHMENT_BODY_BYTES });
    const userId = requireUserId(
      (typeof body.user_id === "string" ? body.user_id : c.req.query("user_id")) ?? "",
    );
    schedules.bindAuth(userId, token);
    const scheduleId = c.req.param("id");
    const proposalKey =
      optionalText(body, "proposalKey") ?? optionalText(body, "proposal_key");
    const workspaceFiles = parseWorkspaceFiles(body.workspaceFiles ?? body.workspace_files);
    const removeFilesRaw = body.removeFiles ?? body.remove_files;
    const removeFiles = Array.isArray(removeFilesRaw)
      ? removeFilesRaw.filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
      : [];
    const rawExecMode = body.executionMode ?? body.execution_mode;

    const updated = schedules.update(
      userId,
      scheduleId,
      {
        ...(body.title !== undefined ? { title: optionalText(body, "title") ?? "" } : {}),
        ...(body.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {}),
        ...(body.scope !== undefined ? { scope: parseScope(body.scope) } : {}),
        ...(rawExecMode !== undefined ? { executionMode: parseExecutionMode(rawExecMode) } : {}),
        ...(body.command !== undefined ? { command: optionalText(body, "command") ?? "" } : {}),
        ...(body.prompt !== undefined ? { prompt: optionalText(body, "prompt") ?? "" } : {}),
        ...(body.trigger !== undefined ? { trigger: parseTrigger(body.trigger) } : {}),
        ...(body.model !== undefined ? { model: parseModelSpec(body.model) } : {}),
        ...(proposalKey ? { proposalKey } : {}),
        ...(workspaceFiles.length > 0 ? { workspaceFiles } : {}),
        ...(removeFiles.length > 0 ? { removeFiles } : {}),
      },
      locale,
    );
    return json(c, 200, {
      schedule: presentSchedule(schedules, userId, updated),
    });
  });

  app.post("/schedules/:id/files", async (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const body = await readJson(c, { maxBytes: MAX_ATTACHMENT_BODY_BYTES });
    const userId = requireUserId(
      (typeof body.user_id === "string" ? body.user_id : c.req.query("user_id")) ?? "",
    );
    schedules.bindAuth(userId, token);
    const scheduleId = c.req.param("id");

    const workspaceFiles = parseWorkspaceFiles(body.workspaceFiles ?? body.workspace_files);
    const uploadFiles = parseUploadFiles(body.files ?? body.uploadFiles ?? body.upload_files);
    if (workspaceFiles.length > 0) {
      schedules.importWorkspaceFiles(userId, scheduleId, workspaceFiles, locale);
    }
    if (uploadFiles.length > 0) {
      schedules.addUploadFiles(userId, scheduleId, uploadFiles, locale);
    }
    return json(c, 200, { files: schedules.listFiles(userId, scheduleId) });
  });

  app.delete("/schedules/:id/files", (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    schedules.bindAuth(userId, token);
    const scheduleId = c.req.param("id");
    const relPath = c.req.query("path") ?? "";
    const files = schedules.removeFile(userId, scheduleId, relPath, locale);
    return json(c, 200, { files });
  });

  app.delete("/schedules/:id", (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    schedules.bindAuth(userId, token);
    const scheduleId = c.req.param("id");
    schedules.delete(userId, scheduleId, locale);
    return json(c, 200, { ok: true });
  });

  app.get("/schedules/:id/runs", (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    schedules.bindAuth(userId, token);
    const scheduleId = c.req.param("id");
    const limitRaw = Number(c.req.query("limit") ?? 50);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 50;
    const runs = schedules.listRuns(userId, scheduleId, limit, locale);
    return json(c, 200, { runs });
  });

  app.get("/schedules/:id/runs/:runId", (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    schedules.bindAuth(userId, token);
    const scheduleId = c.req.param("id");
    const runId = c.req.param("runId");
    const run = schedules.getRun(userId, scheduleId, runId, locale);
    return json(c, 200, { run });
  });

  app.post("/schedules/:id/run-now", async (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const body = await readJson(c);
    const userId = requireUserId(
      (typeof body.user_id === "string" ? body.user_id : c.req.query("user_id")) ?? "",
    );
    schedules.bindAuth(userId, token);
    const scheduleId = c.req.param("id");
    const run = schedules.runNow(userId, scheduleId, { locale });
    return json(c, 202, { run });
  });
}
