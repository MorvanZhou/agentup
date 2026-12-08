import type { Request, Route } from "@playwright/test";

import { json } from "../http";
import type { RuntimeDeps } from "../deps";
import { remoteCounters } from "../remote-counters";

/** e2e runtime mock：登录与远程 presence */
export async function tryAuth(
  deps: RuntimeDeps,
  route: Route,
  request: Request,
  path: string,
  url: URL,
): Promise<boolean> {
      if (request.method() === "POST" && path.startsWith("/auth/oauth/") && path.endsWith("/authorize-url")) {
        await json(route, 200, { url: "https://example.com/oauth-mock" });
        return true;
      }
      if (request.method() === "POST" && path === "/auth/oauth/exchange") {
        // Desktop Web/OAuth loopback 换票：与登录 mock 同一测试账号，避免全套 e2e 改昵称
        await json(route, 200, {
          user_id: "patient-a",
          email: "patient-a@example.com",
          nickname: "patient-a",
          token: "token-a",
          has_avatar: Boolean(deps.accountAvatarUrl),
          avatar_url: deps.accountAvatarUrl,
        });
        return true;
      }
      if (request.method() === "POST" && path === "/auth/desktop/handoff") {
        await json(route, 200, { code: "desktop-bridge-mock" });
        return true;
      }
      if (request.method() === "POST" && path === "/login") {
        if (deps.options?.loginError) {
          await json(route, 401, { error: deps.options.loginError });
          return true;
        }
        const body = request.postDataJSON() as { email?: string };
        const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "patient-a@example.com";
        const nickname = email.split("@")[0] || "patient-a";
        await json(route, 200, {
          user_id: "patient-a",
          email,
          nickname,
          token: "token-a",
          has_avatar: Boolean(deps.accountAvatarUrl),
          avatar_url: deps.accountAvatarUrl,
        });
        return true;
      }
      if (request.method() === "GET" && path === "/me") {
        // 冷启动续签头像：与 PUT /me 同形状，e2e 不模拟过期签名
        await json(route, 200, {
          user_id: "patient-a",
          email: "patient-a@example.com",
          nickname: "patient-a",
          token: "token-a",
          has_avatar: Boolean(deps.accountAvatarUrl),
          avatar_url: deps.accountAvatarUrl,
        });
        return true;
      }
      if (request.method() === "GET" && path === "/local/account-avatar") {
        await json(route, 200, { avatar_url: deps.accountAvatarUrl });
        return true;
      }
      if (request.method() === "PUT" && path === "/me") {
        const body = request.postDataJSON() as { nickname?: string; avatar?: string };
        const nickname = typeof body.nickname === "string" ? body.nickname.trim() : "";
        if (!nickname || nickname !== body.nickname) {
          await json(route, 400, { error: "昵称无效" });
          return true;
        }
        if (typeof body.avatar === "string" && body.avatar.length > 0) {
          deps.accountAvatarUrl = "http://127.0.0.1:8787/statics/users/patient-a/avatar.webp?v=1";
        }
        await json(route, 200, {
          user_id: "patient-a",
          email: "patient-a@example.com",
          nickname,
          token: "token-a",
          has_avatar: Boolean(deps.accountAvatarUrl),
          avatar_url: deps.accountAvatarUrl,
        });
        return true;
      }
      if (request.method() === "POST" && path === "/local/migrate-user") {
        await json(route, 200, { migrated: true });
        return true;
      }
      // 远程 presence / 扫码 claim（设置「远程 / 手机」）
      if (request.method() === "GET" && (path === "/local/remote/config" || path.startsWith("/local/remote/config/"))) {
        await json(route, 200, {
          device_id: deps.remoteAllowE2e ? "dev-e2e-1" : null,
          allow_remote: deps.remoteAllowE2e,
        });
        return true;
      }
      // POST 子路径须写在 GET presence 之前；GET 仅精确匹配（勿 startsWith 吃掉 /start）
      if (request.method() === "POST" && path === "/local/remote/presence/start") {
        const body = (request.postDataJSON() as { user_id?: string }) || {};
        if (!body.user_id) {
          await json(route, 400, { state: "error", detail: "user_id required" });
          return true;
        }
        remoteCounters.start += 1;
        deps.remoteAllowE2e = true;
        await json(route, 200, {
          state: "online",
          deviceId: "dev-e2e-1",
          allow_remote: true,
        });
        return true;
      }
      if (request.method() === "POST" && path === "/local/remote/presence/restore") {
        const body = (request.postDataJSON() as { user_id?: string }) || {};
        if (!body.user_id) {
          await json(route, 400, { state: "error", detail: "user_id required" });
          return true;
        }
        remoteCounters.restore += 1;
        if (!deps.remoteAllowE2e) {
          await json(route, 200, { state: "idle", allow_remote: false });
          return true;
        }
        await json(route, 200, {
          state: "online",
          deviceId: "dev-e2e-1",
          allow_remote: true,
        });
        return true;
      }
      if (request.method() === "POST" && path === "/local/remote/presence/stop") {
        deps.remoteAllowE2e = false;
        await json(route, 200, {
          state: "offline",
          deviceId: "dev-e2e-1",
          allow_remote: false,
        });
        return true;
      }
      if (request.method() === "GET" && path === "/local/remote/presence") {
        await json(route, 200, {
          state: deps.remoteAllowE2e ? "online" : "idle",
          ...(deps.remoteAllowE2e ? { deviceId: "dev-e2e-1" } : {}),
          allow_remote: deps.remoteAllowE2e,
        });
        return true;
      }
      if (request.method() === "POST" && path === "/local/remote/claim") {
        remoteCounters.claim += 1;
        await json(route, 200, {
          claim: "claim-e2e-token",
          device_id: "dev-e2e-1",
          expires_at: "2099-01-01T00:00:00+00:00",
        });
        return true;
      }
      if (request.method() === "PATCH" && path === "/local/remote/allow") {
        const body = (request.postDataJSON() as { allow_remote?: boolean }) || {};
        deps.remoteAllowE2e = body.allow_remote !== false;
        await json(route, 200, {
          device_id: "dev-e2e-1",
          allow_remote: deps.remoteAllowE2e,
        });
        return true;
      }
  return false;
}
