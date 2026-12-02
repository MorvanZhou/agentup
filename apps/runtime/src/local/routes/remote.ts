/** 本机远程 presence：登记设备并 outbound 连 Device Gateway；挂控制台中继。 */

import os from "node:os";

import type { Hono } from "hono";

import { RemoteConsoleRelay } from "../../control/remote/console-relay.js";
import {
  createRemoteDeviceClaim,
  revokeRemoteDevice,
  setRemoteDeviceAllow,
} from "../../control/remote/api.js";
import {
  defaultGatewayWsUrl,
  DevicePresence,
  type DevicePresenceStatus,
} from "../../control/remote/device-presence.js";
import {
  forgetRemoteDevice,
  readRemoteConfig,
  rememberRemoteDisabled,
  rememberRemoteEnabled,
} from "../user/remote-config.js";
import { resolveStartDeviceId } from "../user/resolve-start-device-id.js";
import { bearer, json, type LocalAppDeps, type LocalAppEnv } from "../http.js";

function stopRelay(deps: LocalAppDeps): void {
  deps.remoteConsoleRelay?.stop();
  deps.remoteConsoleRelay = undefined;
}

function readUserId(body: Record<string, unknown>): string {
  return typeof body.user_id === "string" && body.user_id.trim() ? body.user_id.trim() : "";
}

function presenceBody(
  status: DevicePresenceStatus,
  allowRemote?: boolean,
): Record<string, unknown> {
  return {
    ...status,
    ...(typeof allowRemote === "boolean" ? { allow_remote: allowRemote } : {}),
  };
}

async function startPresence(
  deps: LocalAppDeps,
  token: string,
  userId: string,
  opts: { displayName?: string; deviceId?: string } = {},
): Promise<DevicePresenceStatus> {
  const displayName = opts.displayName?.trim() || os.hostname() || "Computer";
  const gatewayWsUrl = defaultGatewayWsUrl(
    deps.config.backendUrl,
    process.env.AGENTUP_DEVICE_GATEWAY_WS_URL ?? "",
  );
  stopRelay(deps);
  deps.devicePresence?.stop();

  let relay: RemoteConsoleRelay | undefined;
  const presence = new DevicePresence({
    backendUrl: deps.config.backendUrl,
    gatewayWsUrl,
    displayName,
    platform: process.platform,
    onMessage: (frame) => relay?.handleFrame(frame),
  });
  deps.devicePresence = presence;
  try {
    const status = await presence.start(token, opts.deviceId);
    relay = new RemoteConsoleRelay({
      userDataRoot: deps.config.userDataRoot,
      userId,
      chats: deps.chats,
      askUser: deps.askUser,
      approvals: deps.approvals,
      shellHang: deps.shellHang,
      presence,
      groupTurns: deps.groupTurns,
      bindAuth: (uid, tok) => deps.delegation.bindAuth(uid, tok),
    });
    relay.start();
    deps.remoteConsoleRelay = relay;
    if (status.deviceId) {
      rememberRemoteEnabled(deps.config.userDataRoot, userId, status.deviceId);
    }
    return status;
  } catch (error) {
    stopRelay(deps);
    throw error;
  }
}

export function registerRemoteRoutes(app: Hono<LocalAppEnv>, deps: LocalAppDeps): void {
  // 本机持久化配置（冷启动恢复用）
  app.get("/local/remote/config", (c) => {
    bearer(c);
    const userId = (c.req.query("user_id") || "").trim();
    if (!userId) {
      return json(c, 400, { error: "user_id required" });
    }
    try {
      const config = readRemoteConfig(deps.config.userDataRoot, userId);
      return json(c, 200, {
        device_id: config.deviceId,
        allow_remote: config.allowRemote,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return json(c, 400, { error: detail });
    }
  });

  app.get("/local/remote/presence", (c) => {
    bearer(c);
    const presence = deps.devicePresence;
    const status = presence?.getStatus() ?? { state: "idle" as const };
    const userId = (c.req.query("user_id") || "").trim();
    if (!userId) {
      return json(c, 200, status);
    }
    try {
      const config = readRemoteConfig(deps.config.userDataRoot, userId);
      return json(
        c,
        200,
        presenceBody(status, config.allowRemote),
      );
    } catch {
      return json(c, 200, status);
    }
  });

  app.post("/local/remote/presence/start", async (c) => {
    const token = bearer(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const displayName =
      typeof body.display_name === "string" && body.display_name.trim()
        ? body.display_name.trim()
        : undefined;
    const requestedId =
      typeof body.device_id === "string" && body.device_id.trim()
        ? body.device_id.trim()
        : undefined;
    const userId = readUserId(body);
    if (!userId) {
      return json(c, 400, { state: "error", detail: "user_id required" });
    }
    // 请求体没带 id 时回落 remote.json，避免控制面再插同名脏设备
    let persistedId: string | null = null;
    try {
      persistedId = readRemoteConfig(deps.config.userDataRoot, userId).deviceId;
    } catch {
      persistedId = null;
    }
    const deviceId = resolveStartDeviceId({
      requested: requestedId,
      persisted: persistedId,
    });
    try {
      const status = await startPresence(deps, token, userId, { displayName, deviceId });
      return json(c, 200, presenceBody(status, true));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return json(c, 502, { state: "error", detail });
    }
  });

  /** 按本机 remote.json：已允许则重新挂 presence，否则只回报配置。 */
  app.post("/local/remote/presence/restore", async (c) => {
    const token = bearer(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const userId = readUserId(body);
    if (!userId) {
      return json(c, 400, { state: "error", detail: "user_id required" });
    }
    let config;
    try {
      config = readRemoteConfig(deps.config.userDataRoot, userId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return json(c, 400, { state: "error", detail });
    }
    if (!config.allowRemote) {
      const status = deps.devicePresence?.getStatus() ?? {
        state: "idle" as const,
        deviceId: config.deviceId ?? undefined,
      };
      return json(c, 200, presenceBody(status, false));
    }
    // 已在线则不必重连
    const current = deps.devicePresence?.getStatus();
    if (current?.state === "online" || current?.state === "connecting") {
      return json(c, 200, presenceBody(current, true));
    }
    try {
      const status = await startPresence(deps, token, userId, {
        deviceId: config.deviceId ?? undefined,
      });
      return json(c, 200, presenceBody(status, true));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return json(c, 502, {
        state: "error",
        detail,
        deviceId: config.deviceId ?? undefined,
        allow_remote: true,
      });
    }
  });

  app.post("/local/remote/presence/stop", async (c) => {
    bearer(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const userId = readUserId(body);
    stopRelay(deps);
    deps.devicePresence?.stop();
    if (userId) {
      try {
        rememberRemoteDisabled(deps.config.userDataRoot, userId);
      } catch {
        /* 非法 user_id 仍停连接 */
      }
    }
    const status = deps.devicePresence?.getStatus() ?? { state: "offline" as const };
    return json(c, 200, presenceBody(status, false));
  });

  // 扫码深链：签发一次性 claim（需已有 device_id）
  app.post("/local/remote/claim", async (c) => {
    const token = bearer(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const deviceId =
      typeof body.device_id === "string" && body.device_id.trim()
        ? body.device_id.trim()
        : deps.devicePresence?.getStatus().deviceId;
    if (!deviceId) {
      return json(c, 400, { error: "没有 device_id，请先开启远程" });
    }
    try {
      const issued = await createRemoteDeviceClaim(deps.config.backendUrl, token, deviceId);
      return json(c, 200, issued);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return json(c, 502, { error: detail });
    }
  });

  app.patch("/local/remote/allow", async (c) => {
    const token = bearer(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const userId = readUserId(body);
    const deviceId =
      typeof body.device_id === "string" && body.device_id.trim()
        ? body.device_id.trim()
        : deps.devicePresence?.getStatus().deviceId ||
          (userId ? readRemoteConfig(deps.config.userDataRoot, userId).deviceId : null) ||
          undefined;
    if (!deviceId) {
      return json(c, 400, { error: "没有 device_id" });
    }
    const allow = body.allow_remote !== false;
    try {
      const patched = await setRemoteDeviceAllow(
        deps.config.backendUrl,
        token,
        deviceId,
        allow,
      );
      if (!allow) {
        stopRelay(deps);
        deps.devicePresence?.stop();
      }
      if (userId) {
        if (allow) rememberRemoteEnabled(deps.config.userDataRoot, userId, deviceId);
        else rememberRemoteDisabled(deps.config.userDataRoot, userId);
      }
      return json(c, 200, patched);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return json(c, 502, { error: detail });
    }
  });

  // 撤销本机设备：停 presence、清 remote.json、控制面 soft revoke
  app.post("/local/remote/revoke", async (c) => {
    const token = bearer(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const userId = readUserId(body);
    if (!userId) {
      return json(c, 400, { error: "user_id required" });
    }
    const deviceId =
      typeof body.device_id === "string" && body.device_id.trim()
        ? body.device_id.trim()
        : deps.devicePresence?.getStatus().deviceId ||
          readRemoteConfig(deps.config.userDataRoot, userId).deviceId ||
          undefined;
    if (!deviceId) {
      return json(c, 400, { error: "没有 device_id" });
    }
    try {
      await revokeRemoteDevice(deps.config.backendUrl, token, deviceId);
      stopRelay(deps);
      deps.devicePresence?.stop();
      forgetRemoteDevice(deps.config.userDataRoot, userId);
      return json(c, 200, { ok: true, device_id: deviceId });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return json(c, 502, { error: detail });
    }
  });
}
