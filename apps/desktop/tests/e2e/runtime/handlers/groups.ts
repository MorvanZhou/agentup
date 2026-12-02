import type { Request, Route } from "@playwright/test";

import { json } from "../http";
import type { RuntimeDeps } from "../deps";

/** e2e runtime mock：群聊 */
export async function tryGroups(
  deps: RuntimeDeps,
  route: Route,
  request: Request,
  path: string,
  url: URL,
): Promise<boolean> {
      // ── 群聊 mock（e2e：群附件 / 芯片缩略预览） ──
      if (request.method() === "GET" && path === "/groups") {
        await json(route, 200, { groups: deps.groupRooms });
        return true;
      }
      if (request.method() === "GET" && /^\/groups\/[^/]+$/.test(path)) {
        const groupId = path.split("/")[2]!;
        const room = deps.groupRooms.find((item) => item.id === groupId);
        if (!room) {
          await json(route, 404, { error: "找不到群" });
          return true;
        }
        await json(route, 200, { group: room, liveTurnId: "" });
        return true;
      }
      if (request.method() === "PUT" && /^\/groups\/[^/]+$/.test(path)) {
        const groupId = path.split("/")[2]!;
        const room = deps.groupRooms.find((item) => item.id === groupId);
        if (!room) {
          await json(route, 404, { error: "找不到群" });
          return true;
        }
        const body = request.postDataJSON() as { title?: string };
        if (typeof body.title === "string") room.title = body.title.trim() || room.title;
        await json(route, 200, { group: room });
        return true;
      }
      if (request.method() === "PUT" && /^\/groups\/[^/]+\/members$/.test(path)) {
        const groupId = path.split("/")[2]!;
        const room = deps.groupRooms.find((item) => item.id === groupId);
        if (!room) {
          await json(route, 404, { error: "找不到群" });
          return true;
        }
        const body = request.postDataJSON() as { members?: unknown; defaultHolderId?: unknown };
        if (Array.isArray(body.members)) room.members = body.members;
        if (typeof body.defaultHolderId === "string" && body.defaultHolderId.trim()) {
          room.defaultHolderId = body.defaultHolderId.trim();
        }
        await json(route, 200, { group: room });
        return true;
      }
      if (request.method() === "PUT" && /^\/groups\/[^/]+\/model-mode$/.test(path)) {
        const groupId = path.split("/")[2]!;
        const room = deps.groupRooms.find((item) => item.id === groupId);
        if (!room) {
          await json(route, 404, { error: "找不到群" });
          return true;
        }
        const body = request.postDataJSON() as { mode?: string };
        room.modelMode = body.mode === "per_agent" || body.mode === "perAgent" ? "perAgent" : "unified";
        await json(route, 200, { group: room });
        return true;
      }
      if (request.method() === "PUT" && /^\/groups\/[^/]+\/model$/.test(path)) {
        const groupId = path.split("/")[2]!;
        const room = deps.groupRooms.find((item) => item.id === groupId);
        if (!room) {
          await json(route, 404, { error: "找不到群" });
          return true;
        }
        const body = request.postDataJSON() as { template_id?: string; model_id?: string };
        room.model = { templateId: body.template_id ?? "", modelId: body.model_id ?? "" };
        await json(route, 200, { group: room });
        return true;
      }
      if (request.method() === "POST" && /^\/groups\/[^/]+\/messages$/.test(path)) {
        const groupId = path.split("/")[2] ?? "";
        const room = deps.groupRooms.find((item) => item.id === groupId);
        if (!room) {
          await json(route, 404, { error: "找不到群" });
          return true;
        }
        const body = request.postDataJSON() as { text?: string };
        const lines = Array.isArray(room.lines) ? [...room.lines] : [];
        lines.push({
          id: `line-${lines.length + 1}`,
          role: "user",
          authorId: "patient-a",
          text: typeof body.text === "string" ? body.text : "",
          at: Date.now(),
        });
        room.lines = lines;
        await json(route, 200, { room, liveTurnId: "" });
        return true;
      }
      if (request.method() === "POST" && /^\/groups\/[^/]+\/attachments$/.test(path)) {
        // staging 成功：固定返回带 id 后缀的图片附件（`<stem>_<id>.<ext>` 格式）
        const body = request.postDataJSON() as { name?: string };
        await json(route, 200, {
          id: "94319ddb",
          path: "ATTACHMENTS/cover_94319ddb.png",
          ref: "@ATTACHMENTS/cover_94319ddb.png",
          name: body.name ?? "cover.png",
          media_type: "image/png",
        });
        return true;
      }
      if (request.method() === "GET" && /^\/groups\/[^/]+\/workspace\/file$/.test(path)) {
        const filePath = url.searchParams.get("path") ?? "";
        if (!filePath.endsWith(".png")) {
          await json(route, 200, { path: filePath, kind: "binary", size: 1 });
          return true;
        }
        // 1x1 PNG：供芯片缩略经 dataURL 渲染
        await json(route, 200, {
          path: filePath,
          kind: "image",
          size: 70,
          media_type: "image/png",
          data_base64:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKsMIQAAAABJRU5ErkJggg==",
        });
        return true;
      }
  return false;
}
