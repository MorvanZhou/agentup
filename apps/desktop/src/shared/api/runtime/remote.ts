/** 本机远程 presence / 扫码 claim。 */

import type { RuntimeHttp } from "./http";

export type RemotePresenceStatus = {
  state: "idle" | "connecting" | "online" | "offline" | "error";
  deviceId?: string;
  detail?: string;
  /** 本机 remote.json；有 user_id 查询或 start/restore 时带回 */
  allowRemote?: boolean;
};

export type RemoteLocalConfig = {
  deviceId: string | null;
  allowRemote: boolean;
};

export type RemoteClaimIssued = {
  claim: string;
  deviceId: string;
  expiresAt: string;
};

function readPresence(record: Record<string, unknown>): RemotePresenceStatus {
  const state = String(record.state || "idle");
  const allowed = new Set(["idle", "connecting", "online", "offline", "error"]);
  const allowRaw = record.allow_remote ?? record.allowRemote;
  return {
    state: (allowed.has(state) ? state : "idle") as RemotePresenceStatus["state"],
    deviceId: typeof record.deviceId === "string"
      ? record.deviceId
      : typeof record.device_id === "string"
        ? record.device_id
        : undefined,
    detail: typeof record.detail === "string" ? record.detail : undefined,
    allowRemote: typeof allowRaw === "boolean" ? allowRaw : undefined,
  };
}

export async function remoteLocalConfig(
  http: RuntimeHttp,
  token: string,
  userId: string,
): Promise<RemoteLocalConfig> {
  const record = await http.request(
    `/local/remote/config?user_id=${encodeURIComponent(userId)}`,
    token,
  );
  const rawId = record.device_id ?? record.deviceId;
  return {
    deviceId: typeof rawId === "string" && rawId.trim() ? rawId.trim() : null,
    allowRemote: Boolean(record.allow_remote ?? record.allowRemote),
  };
}

export async function remotePresenceStatus(
  http: RuntimeHttp,
  token: string,
  userId?: string,
): Promise<RemotePresenceStatus> {
  const path = userId
    ? `/local/remote/presence?user_id=${encodeURIComponent(userId)}`
    : "/local/remote/presence";
  return readPresence(await http.request(path, token));
}

export async function remotePresenceStart(
  http: RuntimeHttp,
  token: string,
  body: { displayName?: string; deviceId?: string; userId?: string } = {},
): Promise<RemotePresenceStatus> {
  return readPresence(
    await http.request(
      "/local/remote/presence/start",
      token,
      {
        ...(body.displayName ? { display_name: body.displayName } : {}),
        ...(body.deviceId ? { device_id: body.deviceId } : {}),
        ...(body.userId ? { user_id: body.userId } : {}),
      },
      "POST",
    ),
  );
}

/** 按本机 remote.json 恢复 presence（冷启动 / 换票后）。 */
export async function remotePresenceRestore(
  http: RuntimeHttp,
  token: string,
  userId: string,
): Promise<RemotePresenceStatus> {
  return readPresence(
    await http.request(
      "/local/remote/presence/restore",
      token,
      { user_id: userId },
      "POST",
    ),
  );
}

export async function remotePresenceStop(
  http: RuntimeHttp,
  token: string,
  userId?: string,
): Promise<RemotePresenceStatus> {
  return readPresence(
    await http.request(
      "/local/remote/presence/stop",
      token,
      userId ? { user_id: userId } : {},
      "POST",
    ),
  );
}

export async function remoteCreateClaim(
  http: RuntimeHttp,
  token: string,
  deviceId?: string,
): Promise<RemoteClaimIssued> {
  const record = await http.request(
    "/local/remote/claim",
    token,
    deviceId ? { device_id: deviceId } : {},
    "POST",
  );
  return {
    claim: String(record.claim ?? ""),
    deviceId: String(record.device_id ?? record.deviceId ?? ""),
    expiresAt: String(record.expires_at ?? record.expiresAt ?? ""),
  };
}

export async function remoteSetAllow(
  http: RuntimeHttp,
  token: string,
  allowRemote: boolean,
  opts: { deviceId?: string; userId?: string } = {},
): Promise<{ deviceId: string; allowRemote: boolean }> {
  const record = await http.request(
    "/local/remote/allow",
    token,
    {
      allow_remote: allowRemote,
      ...(opts.deviceId ? { device_id: opts.deviceId } : {}),
      ...(opts.userId ? { user_id: opts.userId } : {}),
    },
    "PATCH",
  );
  return {
    deviceId: String(record.device_id ?? ""),
    allowRemote: Boolean(record.allow_remote),
  };
}

/** 撤销本机远程登记（云侧 + remote.json）。 */
export async function remoteRevokeDevice(
  http: RuntimeHttp,
  token: string,
  opts: { deviceId?: string; userId: string },
): Promise<{ ok: boolean; deviceId: string }> {
  const record = await http.request(
    "/local/remote/revoke",
    token,
    {
      user_id: opts.userId,
      ...(opts.deviceId ? { device_id: opts.deviceId } : {}),
    },
    "POST",
  );
  return {
    ok: record.ok !== false,
    deviceId: String(record.device_id ?? opts.deviceId ?? ""),
  };
}
