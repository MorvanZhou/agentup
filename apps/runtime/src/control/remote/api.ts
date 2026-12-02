/** 控制面远程设备登记（runtime → backend）。 */

import { requestJson } from "../http.js";

export type RemoteDeviceCredentials = {
  device_id: string;
  device_token: string;
  display_name: string;
  allow_remote: boolean;
};

export type RemoteDeviceClaim = {
  claim: string;
  device_id: string;
  expires_at: string;
};

export async function registerRemoteDevice(
  backendUrl: string,
  token: string,
  body: {
    display_name: string;
    platform?: string;
    allow_remote?: boolean;
    device_id?: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<RemoteDeviceCredentials> {
  const record = await requestJson(
    fetchImpl,
    backendUrl,
    "POST",
    "/v1/remote/devices/register",
    {
      display_name: body.display_name,
      platform: body.platform ?? "",
      allow_remote: body.allow_remote ?? true,
      ...(body.device_id ? { device_id: body.device_id } : {}),
    },
    token,
  );
  return {
    device_id: String(record.device_id ?? ""),
    device_token: String(record.device_token ?? ""),
    display_name: String(record.display_name ?? ""),
    allow_remote: Boolean(record.allow_remote),
  };
}

export async function createRemoteDeviceClaim(
  backendUrl: string,
  token: string,
  deviceId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RemoteDeviceClaim> {
  const record = await requestJson(
    fetchImpl,
    backendUrl,
    "POST",
    `/v1/remote/devices/${encodeURIComponent(deviceId)}/claims`,
    undefined,
    token,
  );
  return {
    claim: String(record.claim ?? ""),
    device_id: String(record.device_id ?? ""),
    expires_at: String(record.expires_at ?? ""),
  };
}

export async function setRemoteDeviceAllow(
  backendUrl: string,
  token: string,
  deviceId: string,
  allowRemote: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<{ device_id: string; allow_remote: boolean }> {
  const record = await requestJson(
    fetchImpl,
    backendUrl,
    "PATCH",
    `/v1/remote/devices/${encodeURIComponent(deviceId)}`,
    { allow_remote: allowRemote },
    token,
  );
  return {
    device_id: String(record.device_id ?? ""),
    allow_remote: Boolean(record.allow_remote),
  };
}

/** 软撤销本机设备登记（列表隐藏、token 失效）。 */
export async function revokeRemoteDevice(
  backendUrl: string,
  token: string,
  deviceId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean }> {
  const record = await requestJson(
    fetchImpl,
    backendUrl,
    "DELETE",
    `/v1/remote/devices/${encodeURIComponent(deviceId)}`,
    undefined,
    token,
  );
  return { ok: record.ok !== false };
}
