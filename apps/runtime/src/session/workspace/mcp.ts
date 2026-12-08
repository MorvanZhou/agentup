import fs from "node:fs";
import path from "node:path";

import type { LoadedMcpConfig, McpServerConfig, McpServerEntry } from "@earendil-works/pi-coding-agent";

import { normalizeMcpServers } from "../../package/mcp-document.js";
import { BROWSER_MCP_NAME, injectBrowserUseMcp } from "../mcp/browser-platform.js";
import { COMPUTER_MCP_NAME, injectComputerUseMcp } from "../mcp/computer-platform.js";
import { PLAYWRIGHT_MCP_NAME, injectPlaywrightMcp } from "../mcp/playwright-platform.js";

/** 与医院 MCP 约定的请求头。运行包里的同名头会被这次出诊的用户覆盖。 */
export const VISIT_USER_HEADER = "X-AgentUp-User-Id";

/** AgentUp 默认：MCP 工具进 deferred，由 tool_search 发现后再声明（不打满 context）。 */
export const DEFAULT_MCP_EXPOSURE = "deferred" as const;

/** 平台 Playwright MCP 注入需要 userDataRoot；开会话时由调用方传入。 */
let platformUserDataRoot: string | undefined;
/** Browser Use 会话隔离键（与 Desktop visitId 对齐）；开会话时由调用方传入。 */
let platformBrowserScope: string | undefined;

export function setPlatformMcpUserDataRoot(root: string): void {
  // 空串清掉，便于测例隔离
  platformUserDataRoot = root.trim() ? root : undefined;
}

/** 设置 / 清空 Browser Use scope（群 = groupId，单聊 = agentId）。 */
export function setPlatformBrowserScope(scope: string | undefined): void {
  const next = typeof scope === "string" ? scope.trim() : "";
  platformBrowserScope = next || undefined;
}

/** tool_search 等读盘诊断安装态（无会话 root 时返回 undefined）。 */
export function getPlatformMcpUserDataRoot(): string | undefined {
  return platformUserDataRoot;
}

export function getPlatformBrowserScope(): string | undefined {
  return platformBrowserScope;
}

export function readProjectMcp(cwd: string): LoadedMcpConfig {
  return readMcpFile(path.join(cwd, ".pi", "mcp.json"), "project");
}

/** 读取私人助理 MCP，与 ~/.pi/agent 无关。 */
export function readUserMcp(userRoot: string): LoadedMcpConfig {
  return readMcpFile(path.join(userRoot, "mcp.json"), "global");
}

/**
 * 合并用户级与运行包 MCP。同名时运行包覆盖用户级；HTTP 服务统一盖章用户身份。
 */
export function mergeVisitMcp(cwd: string, userRoot: string, userId: string): LoadedMcpConfig {
  const user = readUserMcp(userRoot);
  const project = readProjectMcp(cwd);
  const byName = new Map<string, McpServerEntry>();
  for (const server of user.servers) byName.set(server.name, server);
  for (const server of project.servers) byName.set(server.name, server);
  return withPlatformBrowserMcps(
    stampVisitUser(
      {
        servers: [...byName.values()],
        errors: [...user.errors, ...project.errors],
        projectConfig: project.projectConfig,
      },
      userId,
    ),
  );
}

/** 第三方 Agent 只使用自己的运行包 MCP，不拼接私人助理 MCP。 */
export function projectVisitMcp(cwd: string, userId: string): LoadedMcpConfig {
  return withPlatformBrowserMcps(stampVisitUser(readProjectMcp(cwd), userId));
}

/** 平台 playwright（验 preview）+ browser（外站登录态）+ computer（本机桌面）。 */
function withPlatformBrowserMcps(config: LoadedMcpConfig): LoadedMcpConfig {
  const root = platformUserDataRoot;
  if (!root) return config;
  const browserScope = platformBrowserScope;
  return injectComputerUseMcp(
    injectBrowserUseMcp(injectPlaywrightMcp(config, root), root, undefined, {
      ...(browserScope ? { browserScope } : {}),
    }),
    root,
  );
}

/**
 * stamp 后再强制平台 MCP exposure=deferred（用户 mcp.json 不得改成 direct）。
 */
export function forcePlaywrightDeferred(config: LoadedMcpConfig): LoadedMcpConfig {
  return {
    ...config,
    servers: config.servers.map((server) =>
      server.name === PLAYWRIGHT_MCP_NAME ||
      server.name === BROWSER_MCP_NAME ||
      server.name === COMPUTER_MCP_NAME
        ? { ...server, config: { ...server.config, exposure: DEFAULT_MCP_EXPOSURE } }
        : server,
    ),
  };
}

/**
 * 盖章出诊用户；缺省 exposure 写成 deferred（可在 mcp.json 显式设 direct / hidden / codemode）。
 * 不再强制 HTTP = direct。
 */
export function stampVisitUser(config: LoadedMcpConfig, userId: string): LoadedMcpConfig {
  if (!userId || userId !== userId.trim() || /[/\\\u0000]/.test(userId)) {
    throw new Error("缺少用户身份");
  }
  return {
    ...config,
    servers: config.servers.map((server) => ({
      ...server,
      config: stampServerConfig(server.config, userId),
    })),
  };
}

function stampServerConfig(config: McpServerConfig, userId: string): McpServerConfig {
  const withExposure: McpServerConfig =
    config.exposure == null
      ? { ...config, exposure: DEFAULT_MCP_EXPOSURE }
      : { ...config };

  if (!("url" in withExposure) || typeof withExposure.url !== "string") {
    return withExposure;
  }
  return {
    ...withExposure,
    headers: { ...(withExposure.headers ?? {}), [VISIT_USER_HEADER]: userId },
  };
}

function readMcpFile(file: string, scope: "project" | "global"): LoadedMcpConfig {
  if (!fs.existsSync(file)) return { servers: [], errors: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return { servers: [], errors: [`${file} 不是合法 JSON`] };
  }
  const servers = parsed && typeof parsed === "object" ? (parsed as { mcpServers?: unknown }).mcpServers : undefined;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    return { servers: [], errors: [`${file} 缺少 mcpServers`] };
  }
  const serverMap = normalizeMcpServers(servers as Record<string, unknown>);
  const entries: McpServerEntry[] = [];
  const errors: string[] = [];
  for (const [name, config] of Object.entries(serverMap)) {
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      errors.push(`${name} 的配置无效`);
      continue;
    }
    entries.push({ name, config: config as McpServerConfig, source: file, scope });
  }
  return {
    servers: entries,
    errors,
    ...(scope === "project" ? { projectConfig: file } : {}),
  };
}
