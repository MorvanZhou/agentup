import { createUIMessageStream, pipeUIMessageStreamToResponse, type UIMessageChunk } from "ai";
import type { Hono } from "hono";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";

import path from "node:path";

import { ConfigError } from "../../config/load.js";
import { requireEnabledModelRef } from "../../config/provider/index.js";
import { MAX_ATTACHMENT_BODY_BYTES, parsePromptAttachments, removeStagedAttachment, stageAttachment, stageAttachmentFromPath } from "../../session/workspace/attachments.js";
import { clearPersonalContext, clearPersonalHistory, readPersonalHistory, readPersonalHistoryPage } from "../../session/history/history.js";
import { parseTranscriptPageQuery } from "../../session/transcript-page.js";
import { modelModeFromBody, writeVisitModelMode } from "../../session/model/assignment.js";
import { notifySessionModelChanged } from "../../session/model/notify.js";
import { resolveVisitModelConfig, setVisitSessionModel } from "../../session/model/session-model.js";
import { listVisitSkills } from "../../session/skills/skills.js";
import {
  bearer,
  json,
  LocalError,
  optionalText,
  readJson,
  requireUserId,
  sendNodeJson,
  text,
  uiLocaleFromRequest,
  type LocalAppDeps,
  type LocalAppEnv,
} from "../http.js";
import { t } from "../../i18n/index.js";
import {
  PERSONAL_ASSISTANT_ID,
  personalAssistantVisit,
  readPersonalAssistantProfile,
  writePersonalAssistantProfile,
} from "../assistant/personal-assistant.js";
import { BackgroundJobError } from "../../session/background/service.js";
import { DelegationError } from "../../session/delegation/service/index.js";
import { promptRewind, promptText, streamPrompt } from "../prompt.js";
import { sessionModelBody } from "../serialize.js";
import { clearAgentChatUi } from "../user/state.js";
import { personalWorkspaceCwd } from "../workspace.js";

export function registerPersonalAssistantRoutes(app: Hono<LocalAppEnv>, deps: LocalAppDeps): void {
  const { config, chats, approvals, delegation, backgroundJobs, readModel } = deps;

  app.get("/personal-assistant/profile", (c) => {
    bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? null);
    const locale = uiLocaleFromRequest(c);
    const profile = readPersonalAssistantProfile(config.userDataRoot, userId, locale);
    return json(c, 200, {
      name: profile.name,
      role: profile.role,
      background: profile.background,
      avatar_url: profile.avatarUrl ?? null,
    });
  });

  app.put("/personal-assistant/profile", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = requireUserId(text(body, "user_id"));
    const locale = uiLocaleFromRequest(c);
    if (body.avatar_data_url === null) {
      throw new LocalError(t("pa.err.avatarRemoveUnsupported", locale), 400);
    }
    const avatarDataUrl = typeof body.avatar_data_url === "string" ? body.avatar_data_url : undefined;
    const profile = writePersonalAssistantProfile(
      config.userDataRoot,
      userId,
      {
        name: text(body, "name"),
        role: text(body, "role"),
        background: text(body, "background"),
        ...(avatarDataUrl !== undefined ? { avatarDataUrl } : {}),
      },
      locale,
    );
    chats.invalidatePersonalAssistant(userId);
    return json(c, 200, {
      name: profile.name,
      role: profile.role,
      background: profile.background,
      avatar_url: profile.avatarUrl ?? null,
    });
  });

  app.get("/personal-assistant/skills", (c) => {
    bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? null);
    const visit = personalAssistantVisit(config.userDataRoot, userId);
    return json(c, 200, { skills: listVisitSkills(visit, config.userDataRoot) });
  });

  app.get("/personal-assistant/history", async (c) => {
    bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? null);
    const query = parseTranscriptPageQuery(c.req.query("limit"), c.req.query("before"));
    if (!query) throw new LocalError("请求无效", 400);
    if (query.full) {
      return json(c, 200, { messages: await readPersonalHistory(config.userDataRoot, userId) });
    }
    const page = await readPersonalHistoryPage(config.userDataRoot, userId, {
      limit: query.limit,
      beforeId: query.beforeId,
    });
    return json(c, 200, { messages: page.messages, hasMore: page.hasMore });
  });

  app.get("/personal-assistant/session/model", (c) => {
    bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? null);
    const locale = uiLocaleFromRequest(c);
    const visit = personalAssistantVisit(config.userDataRoot, userId);
    try {
      return json(
        c,
        200,
        sessionModelBody(
          config.userDataRoot,
          path.join(visit.root, "cwd"),
          path.join(visit.root, "sessions"),
          locale,
        ),
      );
    } catch (error) {
      if (error instanceof ConfigError) throw new LocalError(error.message, 400);
      throw error;
    }
  });

  app.put("/personal-assistant/session/model", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = requireUserId(text(body, "user_id"));
    const locale = uiLocaleFromRequest(c);
    try {
      const ref = requireEnabledModelRef(config.userDataRoot, {
        templateId: text(body, "template_id"),
        modelId: text(body, "model_id"),
        connectionId: optionalText(body, "connection_id"),
      });
      const visit = personalAssistantVisit(config.userDataRoot, userId);
      const cwd = path.join(visit.root, "cwd");
      const sessionDir = path.join(visit.root, "sessions");
      setVisitSessionModel(config.userDataRoot, cwd, sessionDir, ref);
      chats.invalidatePersonalAssistant(userId);
      notifySessionModelChanged({
        userId,
        visitId: PERSONAL_ASSISTANT_ID,
        kind: "personal",
      });
      return json(c, 200, sessionModelBody(config.userDataRoot, cwd, sessionDir, locale));
    } catch (error) {
      if (error instanceof ConfigError) throw new LocalError(error.message, 400);
      throw error;
    }
  });

  app.put("/personal-assistant/session/model-mode", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = requireUserId(text(body, "user_id"));
    const locale = uiLocaleFromRequest(c);
    const mode = modelModeFromBody(body.mode);
    if (!mode) throw new LocalError("模型分配方式无效", 400);
    const visit = personalAssistantVisit(config.userDataRoot, userId);
    const cwd = path.join(visit.root, "cwd");
    const sessionDir = path.join(visit.root, "sessions");
    writeVisitModelMode(sessionDir, mode);
    notifySessionModelChanged({
      userId,
      visitId: PERSONAL_ASSISTANT_ID,
      kind: "personal",
    });
    return json(c, 200, sessionModelBody(config.userDataRoot, cwd, sessionDir, locale));
  });

  app.delete("/personal-assistant/history", async (c) => {
    bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? null);
    await chats.abort(userId, PERSONAL_ASSISTANT_ID, "personal");
    clearPersonalHistory(config.userDataRoot, userId);
    chats.release(userId, PERSONAL_ASSISTANT_ID, "personal");
    approvals.clearSessionAllow(userId, PERSONAL_ASSISTANT_ID);
    clearAgentChatUi(config.userDataRoot, userId, PERSONAL_ASSISTANT_ID);
    return json(c, 200, { cleared: true });
  });

  app.post("/personal-assistant/context", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = requireUserId(text(body, "user_id"));
    await chats.abort(userId, PERSONAL_ASSISTANT_ID, "personal");
    clearPersonalContext(config.userDataRoot, userId);
    chats.release(userId, PERSONAL_ASSISTANT_ID, "personal");
    approvals.clearSessionAllow(userId, PERSONAL_ASSISTANT_ID);
    return json(c, 200, { cleared: true });
  });

  app.post("/personal-assistant/attachments", async (c) => {
    bearer(c);
    // base64 附件 body：放宽到 15MB 附件 + base64 膨胀 + 余量（22MB）
    const body = await readJson(c, { maxBytes: MAX_ATTACHMENT_BODY_BYTES });
    const userId = requireUserId(text(body, "user_id"));
    const [attachment] = parsePromptAttachments({ attachments: [body] });
    if (!attachment) throw new LocalError("请求无效", 400);
    const staged = stageAttachment(personalWorkspaceCwd(config.userDataRoot, userId), attachment);
    return json(c, 200, {
      id: staged.id,
      path: staged.path,
      ref: staged.ref,
      name: staged.name,
      media_type: staged.mediaType,
    });
  });

  app.delete("/personal-assistant/attachments", (c) => {
    bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? null);
    const filePath = c.req.query("path") ?? "";
    removeStagedAttachment(personalWorkspaceCwd(config.userDataRoot, userId), filePath);
    return json(c, 200, { deleted: true });
  });

  /** 大文件直连：按本机路径复制 staging，字节不经 JSON/base64，桌面渲染进程不转码。 */
  app.post("/personal-assistant/attachments/from-path", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = requireUserId(text(body, "user_id"));
    const staged = stageAttachmentFromPath(personalWorkspaceCwd(config.userDataRoot, userId), {
      path: text(body, "path"),
      name: optionalText(body, "name"),
      mediaType: optionalText(body, "media_type"),
    });
    return json(c, 200, {
      id: staged.id,
      path: staged.path,
      ref: staged.ref,
      name: staged.name,
      media_type: staged.mediaType,
    });
  });
  /** 停止当前 turn，并等到 busy 解开（桌面点停止后应先调此接口再重发）。 */
  app.post("/personal-assistant/abort", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = requireUserId(text(body, "user_id"));
    await chats.abort(userId, PERSONAL_ASSISTANT_ID, "personal");
    return json(c, 200, { aborted: true });
  });

  /** 私人助理的 API / Pi 原生会话也支持原生 steer；SDK 会返回 false 走 follow-up。 */
  app.post("/personal-assistant/steer", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = requireUserId(text(body, "user_id"));
    const visit = personalAssistantVisit(config.userDataRoot, userId);
    const model = resolveVisitModelConfig(config.userDataRoot, visit);
    return json(c, 200, await chats.steer(visit, model, promptText(body)));
  });

  app.post("/personal-assistant/prompt", async (c) => {
    const token = bearer(c);
    // inline 图片走 base64 进 body：放宽到附件级上限，默认 1MB 闸只防其他端点
    const body = await readJson(c, { maxBytes: MAX_ATTACHMENT_BODY_BYTES });
    const userId = requireUserId(text(body, "user_id"));
    const locale = uiLocaleFromRequest(c);
    delegation.bindAuth(userId, token);
    try {
      await streamPrompt(
        chats,
        readModel,
        personalAssistantVisit(config.userDataRoot, userId),
        promptText(body),
        c.env.incoming,
        c.env.outgoing,
        promptRewind(body),
        parsePromptAttachments(body),
        config.userDataRoot,
        locale,
      );
    } finally {
      delegation.unbindAuth(userId);
    }
    return RESPONSE_ALREADY_SENT;
  });

  app.get("/personal-assistant/delegations", (c) => {
    bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? null);
    const unseenOnly = c.req.query("unseen") === "1" || c.req.query("unseen") === "true";
    const statusParam = c.req.query("status");
    const status =
      statusParam === "pending_auth" ||
      statusParam === "running" ||
      statusParam === "completed" ||
      statusParam === "failed" ||
      statusParam === "cancelled"
        ? statusParam
        : undefined;
    const fromAgentIdRaw = c.req.query("from_agent_id");
    const fromAgentId =
      typeof fromAgentIdRaw === "string" && fromAgentIdRaw.trim()
        ? fromAgentIdRaw.trim()
        : undefined;
    const tasks = delegation.listTasks(userId, { unseenOnly, status, fromAgentId });
    for (const task of tasks) {
      if (
        !task.wait &&
        !task.notified &&
        (task.status === "completed" || task.status === "failed" || task.status === "cancelled")
      ) {
        delegation.notifyParent(task);
      }
    }
    return json(c, 200, {
      tasks: tasks.map((task) => ({
        id: task.id,
        from_agent_id: task.fromAgentId,
        to_agent_id: task.toAgentId,
        to_agent_name: task.toAgentName,
        brief: task.brief,
        status: task.status,
        wait: task.wait,
        result_summary: task.resultSummary ?? null,
        error: task.error ?? null,
        seen: task.seen,
        notified: task.notified,
        created_at: task.createdAt,
        updated_at: task.updatedAt,
        ...(task.groupId ? { group_id: task.groupId } : {}),
      })),
    });
  });

  app.post("/personal-assistant/delegations/:taskId/ack", async (c) => {
    bearer(c);
    const taskId = c.req.param("taskId");
    const body = await readJson(c);
    const userId = requireUserId(text(body, "user_id"));
    const task = delegation.getTask(taskId);
    if (!task || task.userId !== userId) throw new LocalError("委托任务不存在", 404);
    if (
      !task.wait &&
      !task.notified &&
      (task.status === "completed" || task.status === "failed" || task.status === "cancelled")
    ) {
      delegation.notifyParent(task);
    }
    const updated = delegation.acknowledge(taskId);
    return json(c, 200, {
      id: updated?.id,
      seen: updated?.seen === true,
      notified: updated?.notified === true,
    });
  });

  app.post("/personal-assistant/delegations/:taskId/cancel", async (c) => {
    bearer(c);
    const taskId = c.req.param("taskId");
    const body = await readJson(c);
    const userId = requireUserId(text(body, "user_id"));
    try {
      const task = delegation.cancel(taskId, userId);
      return json(c, 200, {
        id: task.id,
        status: task.status,
        error: task.error ?? null,
      });
    } catch (error) {
      if (error instanceof DelegationError) {
        throw new LocalError(error.message || "委托任务不存在", 404);
      }
      throw error;
    }
  });

  app.get("/personal-assistant/delegations/:taskId/history", async (c) => {
    bearer(c);
    const taskId = c.req.param("taskId");
    const userId = requireUserId(c.req.query("user_id") ?? null);
    const task = delegation.getTask(taskId);
    if (!task || task.userId !== userId) throw new LocalError("委托任务不存在", 404);
    const messages = await delegation.readTaskHistory(taskId, userId);
    return json(c, 200, {
      task: {
        id: task.id,
        status: task.status,
        to_agent_id: task.toAgentId,
        to_agent_name: task.toAgentName,
        brief: task.brief,
        result_summary: task.resultSummary ?? null,
        error: task.error ?? null,
        // 群共享工作区预览与产物 tab 投影：桌面挂到 agentUpArtifacts。
        group_id: task.groupId ?? null,
        artifacts: task.artifacts ?? null,
      },
      messages,
    });
  });

  app.get("/personal-assistant/delegations/:taskId/stream", async (c) => {
    bearer(c);
    const taskId = c.req.param("taskId");
    const userId = requireUserId(c.req.query("user_id") ?? null);
    const task = delegation.getTask(taskId);
    if (!task || task.userId !== userId) throw new LocalError("委托任务不存在", 404);
    const req = c.env.incoming;
    const res = c.env.outgoing;
    const cancel = new AbortController();
    const onClientGone = () => {
      if (res.writableFinished) return;
      cancel.abort();
    };
    req.socket?.once("close", onClientGone);
    res.once("close", onClientGone);
    try {
      const stream = createUIMessageStream({
        execute: async ({ writer }) => {
          const hub = delegation.progress;
          if (
            (task.status === "completed" || task.status === "failed" || task.status === "cancelled") &&
            !hub.isOpen(taskId) &&
            !hub.hasBuffer(taskId)
          ) {
            return;
          }
          await new Promise<void>((resolve, reject) => {
            const { unsubscribe, closed } = hub.subscribe(taskId, (chunk: UIMessageChunk) => {
              try {
                writer.write(chunk);
              } catch (error) {
                unsubscribe();
                reject(error);
              }
            });
            if (closed) {
              resolve();
              return;
            }
            const onAbort = () => {
              unsubscribe();
              reject(cancel.signal.reason ?? new Error("aborted"));
            };
            if (cancel.signal.aborted) {
              onAbort();
              return;
            }
            cancel.signal.addEventListener("abort", onAbort, { once: true });
            const timer = setInterval(() => {
              if (!hub.isOpen(taskId)) {
                clearInterval(timer);
                cancel.signal.removeEventListener("abort", onAbort);
                unsubscribe();
                resolve();
              }
            }, 50);
          });
        },
      });
      await pipeUIMessageStreamToResponse({ response: res, stream });
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return RESPONSE_ALREADY_SENT;
      }
      const message = error instanceof Error && error.message ? error.message : "委托流失败";
      sendNodeJson(res, 500, { error: message });
    } finally {
      req.socket?.off("close", onClientGone);
      res.off("close", onClientGone);
    }
    return RESPONSE_ALREADY_SENT;
  });

  app.get("/personal-assistant/background-jobs", (c) => {
    bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? null);
    const unseenOnly = c.req.query("unseen") === "1" || c.req.query("unseen") === "true";
    const statusParam = c.req.query("status");
    const status =
      statusParam === "pending" ||
      statusParam === "running" ||
      statusParam === "completed" ||
      statusParam === "failed" ||
      statusParam === "cancelled"
        ? statusParam
        : undefined;
    const agentIdRaw = c.req.query("agent_id");
    const agentId =
      typeof agentIdRaw === "string" && agentIdRaw.trim() ? agentIdRaw.trim() : undefined;
    const jobs = backgroundJobs.list(userId, { unseenOnly, status, agentId });
    for (const job of jobs) {
      if (
        !job.notified &&
        (job.status === "completed" || job.status === "failed" || job.status === "cancelled")
      ) {
        backgroundJobs.notifyOwner(job);
      }
    }
    return json(c, 200, {
      jobs: jobs.map((job) => ({
        id: job.id,
        agent_id: job.agentId,
        name: job.name,
        command: job.command,
        status: job.status,
        exit_code: job.exitCode ?? null,
        output_tail: job.outputTail ?? null,
        error: job.error ?? null,
        seen: job.seen,
        notified: job.notified,
        created_at: job.createdAt,
        updated_at: job.updatedAt,
      })),
    });
  });

  app.post("/personal-assistant/background-jobs/:jobId/ack", async (c) => {
    bearer(c);
    const jobId = c.req.param("jobId");
    const body = await readJson(c);
    const userId = requireUserId(text(body, "user_id"));
    const job = backgroundJobs.get(jobId);
    if (!job || job.userId !== userId) throw new LocalError("后台任务不存在", 404);
    if (
      !job.notified &&
      (job.status === "completed" || job.status === "failed" || job.status === "cancelled")
    ) {
      backgroundJobs.notifyOwner(job);
    }
    const updated = backgroundJobs.acknowledge(jobId);
    return json(c, 200, {
      id: updated?.id,
      seen: updated?.seen === true,
      notified: updated?.notified === true,
    });
  });

  app.post("/personal-assistant/background-jobs/:jobId/cancel", async (c) => {
    bearer(c);
    const jobId = c.req.param("jobId");
    const body = await readJson(c);
    const userId = requireUserId(text(body, "user_id"));
    try {
      const job = backgroundJobs.cancel(jobId, userId);
      return json(c, 200, {
        id: job.id,
        status: job.status,
        error: job.error ?? null,
      });
    } catch (error) {
      if (error instanceof BackgroundJobError) {
        throw new LocalError(error.message || "后台任务不存在", 404);
      }
      throw error;
    }
  });
}
