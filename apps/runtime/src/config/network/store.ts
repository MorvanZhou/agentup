/**
 * 本机网络 / 代理：settings/network.json（机级，非账号 preferences）。
 * 产品面只暴露一个代理 URL；落盘后展开为 HTTP(S)_PROXY，本机默认 NO_PROXY。
 */

import fs from "node:fs";
import path from "node:path";

import { AGENT_SDK_PROXY_ENV_KEYS } from "../../session/external/sdk/host/child-env.js";

export type NetworkProxyMode = "system" | "custom" | "off";

export type NetworkSettings = {
  mode: NetworkProxyMode;
  /** 自定义代理唯一地址；system/off 可为空 */
  proxyUrl: string;
};

export class NetworkConfigError extends Error {}

const PROXY_URL_MAX = 512;
const DEFAULT_NO_PROXY = "localhost,127.0.0.1,::1";

export function emptyNetworkSettings(): NetworkSettings {
  return { mode: "system", proxyUrl: "" };
}

export function networkConfigPath(userDataRoot: string): string {
  return path.join(userDataRoot, "settings", "network.json");
}

/** 读 settings/network.json；缺文件 / 坏档按 system。 */
export function readNetworkSettings(userDataRoot: string): NetworkSettings {
  const file = networkConfigPath(userDataRoot);
  if (!fs.existsSync(file)) return emptyNetworkSettings();
  try {
    return validateNetworkSettings(JSON.parse(fs.readFileSync(file, "utf8")) as unknown);
  } catch {
    return emptyNetworkSettings();
  }
}

/** 原子写入；校验失败抛 NetworkConfigError。 */
export function writeNetworkSettings(
  userDataRoot: string,
  value: NetworkSettings,
): NetworkSettings {
  const config = validateNetworkSettings(value);
  const file = networkConfigPath(userDataRoot);
  const temporary = `${file}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(temporary, `${JSON.stringify(serializeNetworkSettings(config), null, 2)}\n`, {
    mode: 0o600,
  });
  fs.renameSync(temporary, file);
  return config;
}

export function serializeNetworkSettings(config: NetworkSettings): Record<string, unknown> {
  return {
    version: 1,
    mode: config.mode,
    proxy_url: config.proxyUrl,
  };
}

export function validateNetworkSettings(value: unknown): NetworkSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new NetworkConfigError("网络配置无效");
  }
  const record = value as Record<string, unknown>;
  const mode = parseMode(record.mode);
  // 新字段 proxy_url；兼容首版多字段盘（取第一个非空）
  const proxyUrl = optionalProxyUrl(
    record.proxy_url ??
      record.proxyUrl ??
      record.http_proxy ??
      record.httpProxy ??
      record.https_proxy ??
      record.httpsProxy ??
      record.all_proxy ??
      record.allProxy,
    "代理地址",
  );
  if (mode === "custom" && !proxyUrl) {
    throw new NetworkConfigError("自定义代理须填写代理地址");
  }
  return { mode, proxyUrl };
}

function parseMode(raw: unknown): NetworkProxyMode {
  if (raw === "system" || raw === "custom" || raw === "off") return raw;
  throw new NetworkConfigError("网络配置 mode 无效");
}

function optionalProxyUrl(raw: unknown, label: string): string {
  if (raw == null || raw === "") return "";
  if (typeof raw !== "string") throw new NetworkConfigError(`${label}无效`);
  const value = raw.trim();
  if (!value) return "";
  if (value.length > PROXY_URL_MAX) throw new NetworkConfigError(`${label}过长`);
  if (!/^https?:\/\/|^socks5h?:\/\//i.test(value)) {
    throw new NetworkConfigError(`${label}须以 http://、https:// 或 socks5:// 开头`);
  }
  return value;
}

/** API / Desktop 用的扁平 body（snake_case）。 */
export function networkSettingsBody(config: NetworkSettings): Record<string, unknown> {
  return serializeNetworkSettings(config);
}

/** 启动时拍快照：之后切回 system 可恢复 shell 继承值。 */
let shellProxySnapshot: Record<string, string> | null = null;

export function captureShellProxySnapshot(
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const snap: Record<string, string> = {};
  for (const key of AGENT_SDK_PROXY_ENV_KEYS) {
    const value = source[key];
    if (typeof value === "string" && value.length > 0) snap[key] = value;
  }
  shellProxySnapshot = snap;
  return snap;
}

export function getShellProxySnapshot(): Record<string, string> {
  return { ...(shellProxySnapshot ?? {}) };
}

/** 按配置改写 process.env 的代理白名单键（热更新后续 SDK child）。 */
export function applyNetworkSettingsToProcessEnv(
  config: NetworkSettings,
  env: NodeJS.ProcessEnv = process.env,
): void {
  clearProxyKeys(env);
  if (config.mode === "system") {
    Object.assign(env, getShellProxySnapshot());
    return;
  }
  if (config.mode === "off") return;
  const url = config.proxyUrl.trim();
  if (!url) return;
  // 单 URL → 常用环境变量；本机服务默认不经代理
  env.HTTP_PROXY = url;
  env.http_proxy = url;
  env.HTTPS_PROXY = url;
  env.https_proxy = url;
  env.ALL_PROXY = url;
  env.all_proxy = url;
  env.NO_PROXY = DEFAULT_NO_PROXY;
  env.no_proxy = DEFAULT_NO_PROXY;
}

function clearProxyKeys(env: NodeJS.ProcessEnv): void {
  for (const key of AGENT_SDK_PROXY_ENV_KEYS) {
    delete env[key];
  }
}

/** 启动：拍快照 → 读盘 → apply。幂等可重复调用。 */
export function bootstrapNetworkEnv(userDataRoot: string): NetworkSettings {
  if (!shellProxySnapshot) captureShellProxySnapshot();
  const settings = readNetworkSettings(userDataRoot);
  applyNetworkSettingsToProcessEnv(settings);
  return settings;
}
