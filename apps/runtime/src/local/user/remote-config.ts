/**
 * 本机远程开关落盘：users/<userId>/remote.json。
 * 云侧 allow_remote 为镜像；冷启动按本文件恢复 presence。
 */

import fs from "node:fs";
import path from "node:path";

export type RemoteLocalConfig = {
  deviceId: string | null;
  allowRemote: boolean;
};

export class RemoteConfigError extends Error {}

export function emptyRemoteConfig(): RemoteLocalConfig {
  return { deviceId: null, allowRemote: false };
}

/** 读取用户级远程配置；缺文件 / 坏档按未开启。 */
export function readRemoteConfig(userDataRoot: string, userId: string): RemoteLocalConfig {
  validateUserId(userId);
  const file = remoteConfigPath(userDataRoot, userId);
  if (!fs.existsSync(file)) return emptyRemoteConfig();
  try {
    return validate(JSON.parse(fs.readFileSync(file, "utf8")) as unknown);
  } catch {
    return emptyRemoteConfig();
  }
}

/** 原子写入用户级远程配置。 */
export function writeRemoteConfig(
  userDataRoot: string,
  userId: string,
  value: RemoteLocalConfig,
): RemoteLocalConfig {
  validateUserId(userId);
  const config = validate(value);
  const file = remoteConfigPath(userDataRoot, userId);
  const temporary = `${file}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(temporary, `${JSON.stringify(serialize(config), null, 2)}\n`, {
    mode: 0o600,
  });
  fs.renameSync(temporary, file);
  return config;
}

/** 开启远程成功后：记下 device_id 与 allow=true。 */
export function rememberRemoteEnabled(
  userDataRoot: string,
  userId: string,
  deviceId: string,
): RemoteLocalConfig {
  const id = deviceId.trim();
  if (!id) throw new RemoteConfigError("device_id 无效");
  return writeRemoteConfig(userDataRoot, userId, { deviceId: id, allowRemote: true });
}

/** 关闭远程：保留 device_id，allow=false。 */
export function rememberRemoteDisabled(
  userDataRoot: string,
  userId: string,
): RemoteLocalConfig {
  const current = readRemoteConfig(userDataRoot, userId);
  return writeRemoteConfig(userDataRoot, userId, {
    deviceId: current.deviceId,
    allowRemote: false,
  });
}

/** 撤销登记：清空 device_id，下次开启会重新 register。 */
export function forgetRemoteDevice(
  userDataRoot: string,
  userId: string,
): RemoteLocalConfig {
  return writeRemoteConfig(userDataRoot, userId, {
    deviceId: null,
    allowRemote: false,
  });
}

export function remoteConfigPath(userDataRoot: string, userId: string): string {
  return path.join(userDataRoot, "users", userId, "remote.json");
}

function serialize(config: RemoteLocalConfig): Record<string, unknown> {
  return {
    version: 1,
    device_id: config.deviceId,
    allow_remote: config.allowRemote,
  };
}

function validate(value: unknown): RemoteLocalConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RemoteConfigError("远程配置无效");
  }
  const record = value as Record<string, unknown>;
  const rawId = record.device_id ?? record.deviceId;
  let deviceId: string | null = null;
  if (typeof rawId === "string" && rawId.trim()) {
    deviceId = rawId.trim();
  } else if (rawId != null && rawId !== "") {
    throw new RemoteConfigError("远程配置无效");
  }
  const rawAllow = record.allow_remote ?? record.allowRemote;
  if (typeof rawAllow !== "boolean") {
    throw new RemoteConfigError("远程配置无效");
  }
  return { deviceId, allowRemote: rawAllow };
}

function validateUserId(userId: string): void {
  if (!userId || userId === "." || userId === ".." || /[/\\\u0000]/.test(userId)) {
    throw new RemoteConfigError("user_id 无效");
  }
}
