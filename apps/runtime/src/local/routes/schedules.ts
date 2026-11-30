import type { Hono } from "hono";

import {
  ScheduleError,
  type ScheduleModelSpec,
  type ScheduleScope,
  type ScheduleTrigger,
} from "../../session/schedule/index.js";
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
    const body = await readJson(c);
    const userId = requireUserId(
      (typeof body.user_id === "string" ? body.user_id : c.req.query("user_id")) ?? "",
    );
    schedules.bindAuth(userId, token);

    const created = schedules.create({
      userId,
      title: text(body, "title"),
      enabled: body.enabled === undefined ? true : Boolean(body.enabled),
      scope: parseScope(body.scope),
      prompt: text(body, "prompt"),
      trigger: parseTrigger(body.trigger),
      model: parseModelSpec(body.model),
      unattendedAck: body.unattendedAck === true || body.unattended_ack === true,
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
    const body = await readJson(c);
    const userId = requireUserId(
      (typeof body.user_id === "string" ? body.user_id : c.req.query("user_id")) ?? "",
    );
    schedules.bindAuth(userId, token);
    const scheduleId = c.req.param("id");

    const updated = schedules.update(
      userId,
      scheduleId,
      {
        ...(body.title !== undefined ? { title: optionalText(body, "title") ?? "" } : {}),
        ...(body.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {}),
        ...(body.scope !== undefined ? { scope: parseScope(body.scope) } : {}),
        ...(body.prompt !== undefined ? { prompt: optionalText(body, "prompt") ?? "" } : {}),
        ...(body.trigger !== undefined ? { trigger: parseTrigger(body.trigger) } : {}),
        ...(body.model !== undefined ? { model: parseModelSpec(body.model) } : {}),
      },
      locale,
    );
    return json(c, 200, {
      schedule: presentSchedule(schedules, userId, updated),
    });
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
