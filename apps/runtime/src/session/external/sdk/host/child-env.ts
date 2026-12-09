/**
 * 本地 Agent App 子进程 env：显式最小集 + 代理/SSL 白名单。
 * SDK 若传入整表 env 常不继承 process.env；勿 ...process.env（会带回其它供应商 Key）。
 */

/** 代理 / SSL：厂商公网请求与本机 CA 常见需要。 */
export const AGENT_SDK_PROXY_ENV_KEYS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
] as const;

const OS_ENV_KEYS = [
  "HOME",
  "USERPROFILE",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TEMP",
  "TMP",
] as const;

function copyDefined(
  source: NodeJS.ProcessEnv,
  keys: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.length > 0) out[key] = value;
  }
  return out;
}

/** 仅透传非空的代理 / SSL 变量。 */
export function pickAgentSdkProxyEnv(
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  return copyDefined(source, AGENT_SDK_PROXY_ENV_KEYS);
}

/** PATH + 本机身份 / locale / 临时目录（不含供应商 Key、不含代理）。 */
export function agentSdkBaseOsEnv(
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const pathKey = process.platform === "win32" ? "Path" : "PATH";
  return {
    [pathKey]: source[pathKey] ?? source.PATH ?? "",
    ...copyDefined(source, OS_ENV_KEYS),
  };
}

/**
 * 厂商专用键 + OS 最小集 + 代理白名单。
 * `vendor` 最后覆盖（如 CODEX_HOME / API Key）；空串不写入。
 */
export function agentSdkChildEnv(
  vendor: Record<string, string | undefined>,
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const merged: Record<string, string | undefined> = {
    ...agentSdkBaseOsEnv(source),
    ...pickAgentSdkProxyEnv(source),
    ...vendor,
  };
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(merged)) {
    if (typeof value === "string" && value.length > 0) out[key] = value;
  }
  return out;
}
