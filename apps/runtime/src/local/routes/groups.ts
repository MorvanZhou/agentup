import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import type { Hono } from "hono";
import { createUIMessageStream, pipeUIMessageStreamToResponse, type UIMessageChunk } from "ai";

import { unrecruitTeam } from "../../control/client.js";
import { BackendClientError } from "../../control/errors.js";
import { DelegationError } from "../../session/delegation/index.js";
import { tryEnabledModelRef } from "../../config/provider/index.js";
import { modelModeFromBody } from "../../session/model/assignment.js";
import { notifySessionModelChanged } from "../../session/model/notify.js";
import { applyMemberChange, GroupError, type GroupMember } from "../../session/group/index.js";
import { clearGroupWorkspace, ensureGroupWorkspace } from "../../session/group/workspace.js";
import { pageItems, parseTranscriptPageQuery, TRANSCRIPT_PAGE_SIZE } from "../../session/transcript-page.js";
import type { GroupRoom } from "../../session/group/types.js";
import { MAX_ATTACHMENT_BODY_BYTES, parsePromptAttachments, removeStagedAttachment, stageAttachment, stageAttachmentFromPath } from "../../session/workspace/attachments.js";
import { reconcileGroups, pushGroupDelete, pushGroupMeta, pushGroupTitle } from "../group-cloud.js";
import { resolveGroupMembers } from "../group-member-names.js";
import { ensureSyncedGroupMembers } from "../group-member-sync.js";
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

export function registerGroupRoutes(app: Hono<LocalAppEnv>, deps: LocalAppDeps): void {
  app.get("/groups", async (c) => {
    const token = bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    const locale = uiLocaleFromRequest(c);
    const localRooms = deps.groupTurns.list(userId);
    // 云端↔本机元数据 reconcile：缺壳则下拉；本机有云端无则补传；游客 401 跳过
    // 拉壳前先 sync 成员运行包（与 team recruit 同形），否则跨设备只有壳+头像、无法开聊
    await reconcileGroups(deps.config.backendUrl, token, localRooms, async (cloud) => {
      await ensureSyncedGroupMembers({
        userDataRoot: deps.config.userDataRoot,
        backendUrl: deps.config.backendUrl,
        token,
        userId,
        agentIds: cloud.members,
        locale,
      });
      deps.groups.ensureFromCloud({
        id: cloud.groupId,
        userId,
        title: cloud.title,
        members: resolveGroupMembers(deps.config.userDataRoot, userId, cloud.members),
      });
    });
    // 已有群壳但缺投影（历史只落壳）：列表时补 sync，修好跨设备半拉状态
    for (const room of deps.groupTurns.list(userId)) {
      const agentIds = room.members.map((member) => member.agentId);
      await ensureSyncedGroupMembers({
        userDataRoot: deps.config.userDataRoot,
        backendUrl: deps.config.backendUrl,
        token,
        userId,
        agentIds,
        locale,
      });
      // sync 后把仍是 agentId 的显示名换成投影名片（只改本机，不打云）
      const resolved = resolveGroupMembers(deps.config.userDataRoot, userId, agentIds);
      const namesImproved = resolved.some(
        (member, index) => member.name !== room.members[index]?.name,
      );
      if (namesImproved) {
        deps.groups.store.setMembers(userId, room.id, resolved, room.defaultHolderId);
      }
    }
    const rooms = deps.groupTurns.list(userId);
    return json(c, 200, {
      groups: rooms.map((room) => {
        const page = deps.groupTurns.linePage(userId, room.id, { limit: TRANSCRIPT_PAGE_SIZE });
        return { ...room, lines: page.lines, linesHasMore: page.hasMore };
      }),
    });
  });

  app.post("/groups", async (c) => {
    const token = bearer(c);
    const body = await readJson(c);
    const userId = text(body, "user_id");
    const title = typeof body.title === "string" ? body.title : "";
    const members = parseMembers(body.members);
    const defaultHolderId = optionalAgentId(body.defaultHolderId);
    try {
      const room = deps.groups.create({ userId, title, members, defaultHolderId });
      try {
        await pushGroupMeta(deps.config.backendUrl, token, room);
      } catch (error) {
        deps.groups.remove(userId, room.id);
        rethrowCloud(error);
      }
      return json(c, 200, { group: pagedRoom(room) });
    } catch (error) {
      rethrow(error);
    }
  });

  app.get("/groups/:groupId", (c) => {
    bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    const groupId = c.req.param("groupId");
    try {
      return json(c, 200, {
        group: deps.groupTurns.view(userId, groupId),
        liveTurnId: deps.groupTurns.liveTurnId(userId, groupId),
      });
    } catch (error) {
      rethrow(error);
    }
  });

  /** 改群名：先算权威 title 写控制面，成功后再改本机索引。 */
  app.put("/groups/:groupId", async (c) => {
    const token = bearer(c);
    const body = await readJson(c);
    const userId = text(body, "user_id");
    const groupId = c.req.param("groupId");
    if (typeof body.title !== "string") throw new LocalError("群名称无效", 400);
    try {
      const current = deps.groups.store.peek(userId, groupId);
      const resolved =
        body.title.trim() || current.members.map((member) => member.name).join("、");
      try {
        await pushGroupTitle(deps.config.backendUrl, token, {
          id: groupId,
          title: resolved,
          members: current.members,
        });
      } catch (error) {
        rethrowCloud(error);
      }
      const room = deps.groups.rename(userId, groupId, body.title);
      return json(c, 200, { group: pagedRoom(room) });
    } catch (error) {
      rethrow(error);
    }
  });

  /** 改成员（可顺带改默认执掌者）：先 upsert 控制面元信息，成功后再写本机；云失败不落盘。 */
  app.put("/groups/:groupId/members", async (c) => {
    const token = bearer(c);
    const body = await readJson(c);
    const userId = text(body, "user_id");
    const groupId = c.req.param("groupId");
    const members = parseMembers(body.members);
    const defaultHolderId = optionalAgentId(body.defaultHolderId);
    try {
      const current = deps.groups.store.peek(userId, groupId);
      // 先本地校验（含 busy），再推云，避免无效名单打到控制面
      const preview = applyMemberChange(current, members, defaultHolderId);
      try {
        await pushGroupMeta(deps.config.backendUrl, token, {
          id: groupId,
          title: current.title,
          members: preview.members,
        });
      } catch (error) {
        rethrowCloud(error);
      }
      const room = deps.groups.setMembers(userId, groupId, members, defaultHolderId);
      return json(c, 200, { group: pagedRoom(room) });
    } catch (error) {
      rethrow(error);
    }
  });

  /** 只改这间群的统一 / 单配，不上传、也不改成员的一对一模型。 */
  app.put("/groups/:groupId/model-mode", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = text(body, "user_id");
    const groupId = c.req.param("groupId");
    const mode = modelModeFromBody(body.mode);
    if (!mode) throw new LocalError("模型分配方式无效", 400);
    try {
      const room = deps.groups.setModelMode(userId, groupId, mode);
      notifySessionModelChanged({ userId, visitId: groupId, kind: "group" });
      return json(c, 200, { group: pagedRoom(room) });
    } catch (error) {
      rethrow(error);
    }
  });

  /** 只改这间群的统一模型，不改成员私聊，也不上传。 */
  app.put("/groups/:groupId/model", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = text(body, "user_id");
    const groupId = c.req.param("groupId");
    const templateId = text(body, "template_id");
    const modelId = text(body, "model_id");
    const connectionId = optionalText(body, "connection_id");
    if (!templateId || !modelId) throw new LocalError("模型无效", 400);
    const ref = tryEnabledModelRef(deps.config.userDataRoot, {
      templateId,
      modelId,
      ...(connectionId ? { connectionId } : {}),
    });
    if (!ref) throw new LocalError("模型未启用", 400);
    try {
      const room = deps.groups.setModel(userId, groupId, ref);
      notifySessionModelChanged({ userId, visitId: groupId, kind: "group" });
      return json(c, 200, { group: pagedRoom(room) });
    } catch (error) {
      rethrow(error);
    }
  });

  app.get("/groups/:groupId/turn-stream", async (c) => {
    bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    const groupId = c.req.param("groupId");
    const req = c.env.incoming;
    const res = c.env.outgoing;
    try {
      deps.groupTurns.view(userId, groupId);
    } catch (error) {
      rethrow(error);
    }
    const cancel = new AbortController();
    const onClientGone = () => {
      if (res.writableFinished) return;
      cancel.abort();
    };
    req.socket?.once("close", onClientGone);
    res.once("close", onClientGone);
    try {
      const open = deps.groupTurns.isTurnOpen(userId, groupId);
      res.setHeader("x-group-turn-open", open ? "1" : "0");
      res.setHeader("access-control-expose-headers", "x-group-turn-open");
      const stream = createUIMessageStream({
        execute: async ({ writer }) => {
          await deps.groupTurns.follow(
            userId,
            groupId,
            (chunk: UIMessageChunk) => writer.write(chunk),
            cancel.signal,
          );
        },
      });
      await pipeUIMessageStreamToResponse({ response: res, stream });
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return RESPONSE_ALREADY_SENT;
      }
      const message = error instanceof Error && error.message ? error.message : "回合流失败";
      sendNodeJson(res, 500, { error: message });
    } finally {
      req.socket?.off("close", onClientGone);
      res.off("close", onClientGone);
    }
    return RESPONSE_ALREADY_SENT;
  });

  app.get("/groups/:groupId/lines", (c) => {
    bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    const groupId = c.req.param("groupId");
    const query = parseTranscriptPageQuery(c.req.query("limit"), c.req.query("before"));
    if (!query) throw new LocalError("请求无效", 400);
    const limit = query.full ? TRANSCRIPT_PAGE_SIZE : query.limit;
    const beforeId = query.full ? undefined : query.beforeId;
    try {
      const page = deps.groupTurns.linePage(userId, groupId, { limit, beforeId });
      return json(c, 200, { lines: page.lines, hasMore: page.hasMore });
    } catch (error) {
      rethrow(error);
    }
  });

  app.post("/groups/:groupId/messages", async (c) => {
    const token = bearer(c);
    const body = await readJson(c);
    const userId = text(body, "user_id");
    const groupId = c.req.param("groupId");
    const locale = uiLocaleFromRequest(c);
    try {
      // 发消息前再补 sync：列表未到或曾失败时，开聊路径与单聊 resolveVisit 对齐
      const peek = deps.groups.store.peek(userId, groupId);
      await ensureSyncedGroupMembers({
        userDataRoot: deps.config.userDataRoot,
        backendUrl: deps.config.backendUrl,
        token,
        userId,
        agentIds: peek.members.map((member) => member.agentId),
        locale,
      });
      deps.delegation.bindAuth(userId, token);
      const room = deps.groupTurns.post(userId, groupId, text(body, "text"));
      return json(c, 200, { room: pagedRoom(room), liveTurnId: deps.groupTurns.liveTurnId(userId, groupId) });
    } catch (error) {
      rethrow(error);
    }
  });

  app.post("/groups/:groupId/messages/:messageId", async (c) => {
    const token = bearer(c);
    const body = await readJson(c);
    const userId = text(body, "user_id");
    const groupId = c.req.param("groupId");
    const messageId = c.req.param("messageId");
    const locale = uiLocaleFromRequest(c);
    try {
      const peek = deps.groups.store.peek(userId, groupId);
      await ensureSyncedGroupMembers({
        userDataRoot: deps.config.userDataRoot,
        backendUrl: deps.config.backendUrl,
        token,
        userId,
        agentIds: peek.members.map((member) => member.agentId),
        locale,
      });
      deps.delegation.bindAuth(userId, token);
      const room = await deps.groupTurns.edit(userId, groupId, messageId, text(body, "text"));
      return json(c, 200, { room: pagedRoom(room), liveTurnId: deps.groupTurns.liveTurnId(userId, groupId) });
    } catch (error) {
      rethrow(error);
    }
  });

  app.post("/groups/:groupId/tasks", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = text(body, "user_id");
    try {
      const group = await deps.groups.assign(
        userId,
        c.req.param("groupId"),
        text(body, "to_agent_id"),
        text(body, "brief"),
      );
      return json(c, 200, { group: pagedRoom(group) });
    } catch (error) {
      rethrow(error);
    }
  });

  app.post("/groups/:groupId/queue/:queueId/cancel", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = text(body, "user_id");
    try {
      return json(c, 200, {
        group: pagedRoom(
          deps.groups.cancelQueue(userId, c.req.param("groupId"), c.req.param("queueId")),
        ),
      });
    } catch (error) {
      rethrow(error);
    }
  });

  app.post("/groups/:groupId/stop", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = text(body, "user_id");
    const groupId = c.req.param("groupId");
    try {
      const group = await deps.groupTurns.stop(userId, groupId);
      return json(c, 200, { group: pagedRoom(group), liveTurnId: deps.groupTurns.liveTurnId(userId, groupId) });
    } catch (error) {
      rethrow(error);
    }
  });

  app.post("/groups/:groupId/context", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = text(body, "user_id");
    const groupId = c.req.param("groupId");
    try {
      return json(c, 200, {
        room: pagedRoom(await deps.groupTurns.clearContext(userId, groupId)),
        liveTurnId: deps.groupTurns.liveTurnId(userId, groupId),
      });
    } catch (error) {
      rethrow(error);
    }
  });

  app.post("/groups/:groupId/workspace/clear", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = requireUserId(text(body, "user_id"));
    const groupId = c.req.param("groupId") ?? "";
    try {
      deps.groupTurns.touch(userId, groupId);
      clearGroupWorkspace(deps.config.userDataRoot, userId, groupId, body.include_work === true);
      return json(c, 200, { cleared: true });
    } catch (error) {
      rethrow(error);
    }
  });

  app.delete("/groups/:groupId", async (c) => {
    const token = bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    const groupId = c.req.param("groupId") ?? "";
    try {
      // 删前读 sourceTeamId：市场「已加群」跟当前本机群绑定，不能只清本地。
      let sourceTeamId: string | null = null;
      try {
        const room = deps.groups.store.peek(userId, groupId);
        const raw = typeof room.sourceTeamId === "string" ? room.sourceTeamId.trim() : "";
        sourceTeamId = raw || null;
      } catch (error) {
        if (!(error instanceof GroupError)) throw error;
      }
      await pushGroupDelete(deps.config.backendUrl, token, groupId);
      await deps.groupTurns.remove(userId, groupId);
      if (sourceTeamId) {
        const stillHas = deps.groups
          .list(userId)
          .some(
            (room) =>
              typeof room.sourceTeamId === "string" &&
              room.sourceTeamId.trim() === sourceTeamId,
          );
        if (!stillHas) {
          try {
            await unrecruitTeam(deps.config.backendUrl, token, sourceTeamId);
          } catch (error) {
            // 已解除或历史脏台账：本机群已删，不因控制面 403 挡删群结果
            if (!(error instanceof BackendClientError && error.status === 403)) {
              rethrow(error);
            }
          }
        }
      }
      return json(c, 200, { deleted: true });
    } catch (error) {
      rethrow(error);
    }
  });

  app.post("/groups/:groupId/attachments", async (c) => {
    bearer(c);
    // base64 附件 body：放宽到 15MB 附件 + base64 膨胀 + 余量（22MB）
    const body = await readJson(c, { maxBytes: MAX_ATTACHMENT_BODY_BYTES });
    const userId = requireUserId(text(body, "user_id"));
    const groupId = c.req.param("groupId");
    try {
      deps.groupTurns.touch(userId, groupId);
      const [attachment] = parsePromptAttachments({ attachments: [body] });
      if (!attachment) throw new LocalError("请求无效", 400);
      const workspace = ensureGroupWorkspace(deps.config.userDataRoot, userId, groupId);
      const staged = stageAttachment(workspace.root, attachment);
      return json(c, 200, {
        id: staged.id,
        path: staged.path,
        ref: staged.ref,
        name: staged.name,
        media_type: staged.mediaType,
      });
    } catch (error) {
      rethrow(error);
    }
  });

  /** 大文件直连：按本机路径复制 staging，字节不经 JSON/base64，桌面渲染进程不转码。 */
  app.post("/groups/:groupId/attachments/from-path", async (c) => {
    bearer(c);
    const body = await readJson(c);
    const userId = requireUserId(text(body, "user_id"));
    const groupId = c.req.param("groupId");
    try {
      deps.groupTurns.touch(userId, groupId);
      const workspace = ensureGroupWorkspace(deps.config.userDataRoot, userId, groupId);
      const staged = stageAttachmentFromPath(workspace.root, {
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
    } catch (error) {
      rethrow(error);
    }
  });

  app.delete("/groups/:groupId/attachments", (c) => {
    bearer(c);
    const userId = requireUserId(c.req.query("user_id") ?? "");
    const groupId = c.req.param("groupId");
    try {
      deps.groupTurns.touch(userId, groupId);
      const workspace = ensureGroupWorkspace(deps.config.userDataRoot, userId, groupId);
      removeStagedAttachment(workspace.root, c.req.query("path") ?? "");
      return json(c, 200, { deleted: true });
    } catch (error) {
      rethrow(error);
    }
  });
}

function pagedRoom(room: GroupRoom): GroupRoom & { linesHasMore: boolean } {
  const page = pageItems(room.lines, { limit: TRANSCRIPT_PAGE_SIZE });
  return { ...room, lines: page.items, linesHasMore: page.hasMore };
}

function parseMembers(value: unknown): GroupMember[] {
  if (!Array.isArray(value)) throw new LocalError("成员无效", 400);
  return value.map((item) => {
    if (!item || typeof item !== "object") throw new LocalError("成员无效", 400);
    const record = item as { agentId?: unknown; name?: unknown };
    if (typeof record.agentId !== "string" || typeof record.name !== "string") {
      throw new LocalError("成员无效", 400);
    }
    return { agentId: record.agentId, name: record.name };
  });
}

/** 缺省或非字符串 → undefined（由 create / applyMemberChange 回落）；空串当未传。 */
function optionalAgentId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function rethrow(error: unknown): never {
  if (error instanceof GroupError || error instanceof DelegationError) throw new LocalError(error.message, 400);
  rethrowCloud(error);
}

function rethrowCloud(error: unknown): never {
  if (error instanceof BackendClientError) {
    throw new LocalError(error.message, error.status >= 400 && error.status < 600 ? error.status : 502);
  }
  throw error;
}
