import type { Hono } from "hono";

import {
  MAX_SCHEDULE_TOTAL_FILES_BYTES,
  ScheduleError,
  ScheduleService,
  legacyScheduleToTask,
  type ScheduleExecutionMode,
  type ScheduleCreatedBy,
  type ScheduleLinkedSurface,
  type ScheduleModelSpec,
  type ScheduleRecord,
  type ScheduleTrigger,
  readLegacyScheduleScope,
  scopeToLinkedSurfaces,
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

type RouteFlavor = {
  /** URL 前缀，如 `/tasks` 或 `/schedules` */
  prefix: "/tasks" | "/schedules";
  /** 列表响应键 */
  listKey: "tasks" | "schedules";
  /** 单条响应键 */
  itemKey: "task" | "schedule";
  /** 是否附带 Task 形状的 triggers / executor（Tasks 权威面） */
  enrichTaskShape: boolean;
};

/**
 * 旧请求体里的 scope 只投影成展示挂靠，不进入存储。
 * 新客户端应直接传 linkedSurfaces。
 */
function projectRequestScope(raw: unknown): ScheduleLinkedSurface[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const scope = readLegacyScheduleScope(raw);
  if (!scope) throw new ScheduleError("无效的任务归属配置", 400);
  return scopeToLinkedSurfaces(scope);
}

function parseCreatedBy(raw: unknown): ScheduleCreatedBy | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ScheduleError("无效的任务创建归因", 400);
  }
  const obj = raw as Record<string, unknown>;
  if (obj.kind !== "agent" && obj.kind !== "user" && obj.kind !== "template") {
    throw new ScheduleError("无效的任务创建归因", 400);
  }
  return {
    kind: obj.kind,
    ...(typeof obj.agentId === "string" && obj.agentId.trim()
      ? { agentId: obj.agentId.trim() }
      : {}),
  };
}

function parseLinkedSurfaces(raw: unknown): ScheduleLinkedSurface[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new ScheduleError("无效的任务展示挂靠", 400);
  return raw.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ScheduleError("无效的任务展示挂靠", 400);
    }
    const obj = item as Record<string, unknown>;
    if (obj.type === "agent" && typeof obj.agentId === "string") {
      return { type: "agent", agentId: obj.agentId } as const;
    }
    if (obj.type === "group" && typeof obj.groupId === "string") {
      return { type: "group", groupId: obj.groupId } as const;
    }
    throw new ScheduleError("无效的任务展示挂靠", 400);
  });
}

function parseTrigger(raw: unknown): ScheduleTrigger {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ScheduleError("无效的触发规则", 400);
  }
  const obj = raw as Record<string, unknown>;
  if (obj.kind === "manual") {
    return { kind: "manual" };
  }
  if (obj.kind === "condition") {
    if (typeof obj.command !== "string" || !obj.command.trim()) {
      throw new ScheduleError("无效的条件探针命令", 400);
    }
    const interval =
      typeof obj.interval === "string" && obj.interval.trim() ? obj.interval.trim() : "1m";
    return { kind: "condition", command: obj.command.trim(), interval };
  }
  const kind = obj.kind === "cron" || obj.kind === "interval" ? obj.kind : null;
  if (!kind || typeof obj.expr !== "string") {
    throw new ScheduleError("无效的触发规则", 400);
  }
  const timezone = typeof obj.timezone === "string" ? obj.timezone : "";
  return { kind, expr: obj.expr, timezone };
}

/** 解析 triggers[]；也可从单个 trigger 回落。 */
function parseTriggers(body: Record<string, unknown>): {
  trigger: ScheduleTrigger;
  triggers: ScheduleTrigger[];
} {
  const rawList = body.triggers;
  if (Array.isArray(rawList) && rawList.length > 0) {
    const triggers = rawList.map((item) => parseTrigger(item));
    return { trigger: triggers[0]!, triggers };
  }
  const trigger = parseTrigger(body.trigger);
  return { trigger, triggers: [trigger] };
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

function presentItem(
  schedules: LocalAppDeps["schedules"],
  userId: string,
  item: ScheduleRecord,
  flavor: RouteFlavor,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  const running =
    extra && Object.prototype.hasOwnProperty.call(extra, "running")
      ? Boolean(extra.running)
      : schedules.isRunning(userId, item.id);
  const base: Record<string, unknown> = {
    ...item,
    ...extra,
    running,
    runCount: schedules.countRuns(userId, item.id),
    files: schedules.listFiles(userId, item.id),
  };
  if (flavor.enrichTaskShape) {
    const task = legacyScheduleToTask(item);
    base.triggers = task.triggers;
    base.executor = task.executor;
  }
  return base;
}

function registerFlavor(
  app: Hono<LocalAppEnv>,
  deps: LocalAppDeps,
  flavor: RouteFlavor,
): void {
  const { schedules } = deps;
  const p = flavor.prefix;

  app.get(p, (c) => {
    const token = bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    schedules.bindAuth(userId, token);
    const agentId = c.req.query("agent_id")?.trim() || undefined;
    const groupId = c.req.query("group_id")?.trim() || undefined;
    const items = schedules
      .list(userId, { agentId, groupId })
      .map((item) => presentItem(schedules, userId, item, flavor));
    return json(c, 200, { [flavor.listKey]: items });
  });

  app.post(p, async (c) => {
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
    const stagingDir =
      optionalText(body, "stagingDir") ?? optionalText(body, "staging_dir");
    const executionMode = parseExecutionMode(body.executionMode ?? body.execution_mode);
    const command = optionalText(body, "command");
    const createdBy = parseCreatedBy(body.createdBy ?? body.created_by);
    const linkedSurfaces =
      parseLinkedSurfaces(body.linkedSurfaces ?? body.linked_surfaces) ??
      projectRequestScope(body.scope);

    const { trigger, triggers } = parseTriggers(body);
    const created = schedules.create({
      userId,
      title: text(body, "title"),
      enabled: body.enabled === undefined ? true : Boolean(body.enabled),
      ...(createdBy ? { createdBy } : {}),
      ...(linkedSurfaces ? { linkedSurfaces } : {}),
      ...(executionMode ? { executionMode } : {}),
      ...(command !== undefined ? { command } : {}),
      prompt: optionalText(body, "prompt") ?? "",
      trigger,
      triggers,
      model: parseModelSpec(body.model),
      unattendedAck: body.unattendedAck === true || body.unattended_ack === true,
      ...(proposalKey ? { proposalKey } : {}),
      ...(stagingDir ? { stagingDir } : {}),
      ...(workspaceFiles.length > 0 ? { workspaceFiles } : {}),
      ...(uploadFiles.length > 0 ? { uploadFiles } : {}),
      locale,
    });
    return json(c, 201, {
      [flavor.itemKey]: presentItem(schedules, userId, created, flavor, { running: false }),
    });
  });

  // 任务市场只面向 /tasks 权威面；旧 /schedules 不承载模板契约。
  if (flavor.prefix === "/tasks") {
    app.get(`${p}/:id/export-template`, (c) => {
      const token = bearer(c);
      const locale = uiLocaleFromRequest(c);
      const userId = requireUserId(c.req.query("user_id") ?? "");
      schedules.bindAuth(userId, token);
      const packed = schedules.exportTaskTemplateZip(userId, c.req.param("id"), locale);
      const filename = taskTemplateDownloadName(packed.title);
      const encoded = encodeURIComponent(filename);
      return c.body(Uint8Array.from(packed.bytes), 200, {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${filename.replace(/[^\x20-\x7E]/g, "_")}"; filename*=UTF-8''${encoded}`,
        "x-task-template-title": encodeURIComponent(packed.title),
        "x-task-file-count": String(packed.fileCount),
      });
    });

    app.post(`${p}/import-template`, async (c) => {
      const token = bearer(c);
      const locale = uiLocaleFromRequest(c);
      const contentType = c.req.header("content-type") ?? "";
      // 权威包是 zip。JSON 里的 template 只给旧 files[] 格式一次兼容。
      if (contentType.includes("application/zip") || contentType.includes("application/octet-stream")) {
        const userId = requireUserId(c.req.query("user_id") ?? "");
        schedules.bindAuth(userId, token);
        const bytes = Buffer.from(await c.req.arrayBuffer());
        if (bytes.length > MAX_SCHEDULE_TOTAL_FILES_BYTES + 1024 * 1024) {
          throw new ScheduleError(
            locale === "zh" ? "任务包太大" : "The task package is too large",
            413,
          );
        }
        const ack =
          c.req.query("unattendedAck") === "true" || c.req.query("unattended_ack") === "true";
        const created = await schedules.importTaskTemplateZip(userId, bytes, {
          unattendedAck: ack,
          locale,
        });
        return json(c, 201, {
          task: presentItem(schedules, userId, created, flavor, { running: false }),
        });
      }
      const body = await readJson(c, { maxBytes: MAX_ATTACHMENT_BODY_BYTES });
      const userId = requireUserId(
        (typeof body.user_id === "string" ? body.user_id : c.req.query("user_id")) ?? "",
      );
      schedules.bindAuth(userId, token);
      const linkedSurfaces = parseLinkedSurfaces(body.linkedSurfaces ?? body.linked_surfaces);
      const options = {
        ...(linkedSurfaces ? { linkedSurfaces } : {}),
        unattendedAck: body.unattendedAck === true || body.unattended_ack === true,
        locale,
      };
      const created =
        typeof body.zipBase64 === "string"
          ? await schedules.importTaskTemplateZip(userId, Buffer.from(body.zipBase64, "base64"), options)
          : schedules.importTaskTemplate(userId, body.template, options);
      return json(c, 201, {
        task: presentItem(schedules, userId, created, flavor, { running: false }),
      });
    });
  }

  app.get(`${p}/:id`, (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    schedules.bindAuth(userId, token);
    const id = c.req.param("id");
    const item = schedules.get(userId, id, locale);
    return json(c, 200, {
      [flavor.itemKey]: presentItem(schedules, userId, item, flavor),
    });
  });

  app.patch(`${p}/:id`, async (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const body = await readJson(c, { maxBytes: MAX_ATTACHMENT_BODY_BYTES });
    const userId = requireUserId(
      (typeof body.user_id === "string" ? body.user_id : c.req.query("user_id")) ?? "",
    );
    schedules.bindAuth(userId, token);
    const id = c.req.param("id");
    const proposalKey =
      optionalText(body, "proposalKey") ?? optionalText(body, "proposal_key");
    const stagingDir =
      optionalText(body, "stagingDir") ?? optionalText(body, "staging_dir");
    const workspaceFiles = parseWorkspaceFiles(body.workspaceFiles ?? body.workspace_files);
    const removeFilesRaw = body.removeFiles ?? body.remove_files;
    const removeFiles = Array.isArray(removeFilesRaw)
      ? removeFilesRaw.filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
      : [];
    const rawExecMode = body.executionMode ?? body.execution_mode;
    const createdBy =
      body.createdBy !== undefined || body.created_by !== undefined
        ? parseCreatedBy(body.createdBy ?? body.created_by)
        : undefined;
    const linkedSurfaces =
      body.linkedSurfaces !== undefined || body.linked_surfaces !== undefined
        ? parseLinkedSurfaces(body.linkedSurfaces ?? body.linked_surfaces)
        : body.scope !== undefined
          ? projectRequestScope(body.scope)
          : undefined;

    const triggerPatch =
      body.triggers !== undefined || body.trigger !== undefined
        ? parseTriggers(body)
        : null;
    const updated = schedules.update(
      userId,
      id,
      {
        ...(body.title !== undefined ? { title: optionalText(body, "title") ?? "" } : {}),
        ...(body.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {}),
        ...(createdBy ? { createdBy } : {}),
        ...(linkedSurfaces !== undefined ? { linkedSurfaces } : {}),
        ...(rawExecMode !== undefined ? { executionMode: parseExecutionMode(rawExecMode) } : {}),
        ...(body.command !== undefined ? { command: optionalText(body, "command") ?? "" } : {}),
        ...(body.prompt !== undefined ? { prompt: optionalText(body, "prompt") ?? "" } : {}),
        ...(triggerPatch
          ? { trigger: triggerPatch.trigger, triggers: triggerPatch.triggers }
          : {}),
        ...(body.model !== undefined ? { model: parseModelSpec(body.model) } : {}),
        ...(proposalKey ? { proposalKey } : {}),
        ...(stagingDir ? { stagingDir } : {}),
        ...(workspaceFiles.length > 0 ? { workspaceFiles } : {}),
        ...(removeFiles.length > 0 ? { removeFiles } : {}),
      },
      locale,
    );
    return json(c, 200, {
      [flavor.itemKey]: presentItem(schedules, userId, updated, flavor),
    });
  });

  app.post(`${p}/:id/files`, async (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const body = await readJson(c, { maxBytes: MAX_ATTACHMENT_BODY_BYTES });
    const userId = requireUserId(
      (typeof body.user_id === "string" ? body.user_id : c.req.query("user_id")) ?? "",
    );
    schedules.bindAuth(userId, token);
    const id = c.req.param("id");

    const workspaceFiles = parseWorkspaceFiles(body.workspaceFiles ?? body.workspace_files);
    const uploadFiles = parseUploadFiles(body.files ?? body.uploadFiles ?? body.upload_files);
    if (workspaceFiles.length > 0) {
      schedules.importWorkspaceFiles(userId, id, workspaceFiles, locale);
    }
    if (uploadFiles.length > 0) {
      schedules.addUploadFiles(userId, id, uploadFiles, locale);
    }
    return json(c, 200, { files: schedules.listFiles(userId, id) });
  });

  app.delete(`${p}/:id/files`, (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    schedules.bindAuth(userId, token);
    const id = c.req.param("id");
    const relPath = c.req.query("path") ?? "";
    const files = schedules.removeFile(userId, id, relPath, locale);
    return json(c, 200, { files });
  });

  app.delete(`${p}/:id`, (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    schedules.bindAuth(userId, token);
    const id = c.req.param("id");
    schedules.delete(userId, id, locale);
    return json(c, 200, { ok: true });
  });

  app.get(`${p}/:id/runs`, (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    schedules.bindAuth(userId, token);
    const id = c.req.param("id");
    const limitRaw = Number(c.req.query("limit") ?? 50);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 50;
    const runs = schedules.listRuns(userId, id, limit, locale);
    return json(c, 200, { runs });
  });

  // 条件探针日志（与 runs 分离；含 fired / not_fired / error / skipped_busy）
  app.get(`${p}/:id/probes`, (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    schedules.bindAuth(userId, token);
    const id = c.req.param("id");
    const limitRaw = Number(c.req.query("limit") ?? 50);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 50;
    const probes = schedules.listProbes(userId, id, limit, locale);
    return json(c, 200, { probes });
  });

  app.get(`${p}/:id/runs/:runId`, (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    schedules.bindAuth(userId, token);
    const id = c.req.param("id");
    const runId = c.req.param("runId");
    const run = schedules.getRun(userId, id, runId, locale);
    return json(c, 200, { run });
  });

  app.post(`${p}/:id/run-now`, async (c) => {
    const token = bearer(c);
    const locale = uiLocaleFromRequest(c);
    const body = await readJson(c);
    const userId = requireUserId(
      (typeof body.user_id === "string" ? body.user_id : c.req.query("user_id")) ?? "",
    );
    schedules.bindAuth(userId, token);
    const id = c.req.param("id");
    // 手动落点：launch_target=isolated|thread；缺省 isolated；代码型禁 thread
    const launchTarget = ScheduleService.parseLaunchTarget(
      body.launch_target ?? body.launchTarget,
      locale,
    );
    const run = schedules.runNow(userId, id, {
      locale,
      ...(launchTarget ? { launchTarget } : {}),
    });
    return json(c, 202, { run });
  });
}

function taskTemplateDownloadName(title: string): string {
  const stem = title.replace(/[\\/:*?"<>|\r\n]+/g, "-").trim() || "task-template";
  return `${stem}.task-template.zip`;
}

/** 注册 `/tasks`（权威）与 `/schedules`（兼容适配）。 */
export function registerSchedulesRoutes(app: Hono<LocalAppEnv>, deps: LocalAppDeps): void {
  registerFlavor(app, deps, {
    prefix: "/tasks",
    listKey: "tasks",
    itemKey: "task",
    enrichTaskShape: true,
  });
  registerFlavor(app, deps, {
    prefix: "/schedules",
    listKey: "schedules",
    itemKey: "schedule",
    enrichTaskShape: false,
  });
}
