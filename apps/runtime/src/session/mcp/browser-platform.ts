import fs from "node:fs";

import type { McpServerEntry } from "@earendil-works/pi-coding-agent";

import { ensureBrowserTheaterAssets } from "./browser-theater/ensure-assets.js";
import {
  ensureGuestBrowserCdpEndpoint,
  readGuestBrowserState,
} from "./guest-browser-cdp.js";
import { resolveBrowserEngineChoice } from "./browser-engine-choice.js";
import {
  resolveBrowserUseLaunch,
  resolveGuestCdpLaunch,
  resolveLegacySystemBrowserLaunch,
  type BrowserUseLaunch,
  type BrowserUseLaunchHost,
} from "./browser-use-launch.js";
import {
  ensurePlaywrightBrowsers,
  ensurePlaywrightMcpInstalled,
  playwrightBrowsersDir,
  playwrightMcpLaunchPath,
} from "./playwright-platform.js";

export {
  browserUseCandidatePaths,
  browserUseProfileDir,
  normalizeBrowserPath,
  resolveBrowserUseLaunch,
  resolveGuestCdpLaunch,
  resolveLegacySystemBrowserLaunch,
  type BrowserUseEngine,
  type BrowserUseLaunch,
  type BrowserUseLaunchHost,
} from "./browser-use-launch.js";

export {
  ensureGuestBrowserCdpEndpoint,
  guestBrowserStatePath,
  readGuestBrowserState,
  GUEST_BROWSER_STATE_FILE,
} from "./guest-browser-cdp.js";

/** 平台 Browser Use MCP 名（外站登录态；强制 deferred）。 */
export const BROWSER_MCP_NAME = "browser";

function syncCdpFromState(userDataRoot: string): string | null {
  const state = readGuestBrowserState(userDataRoot);
  const endpoint = state?.cdpEndpoint;
  if (typeof endpoint === "string" && endpoint.startsWith("http://127.0.0.1")) {
    return endpoint;
  }
  return null;
}

/**
 * 上游 @playwright/mcp 参数（含剧场 init-script）。
 * 默认 `--cdp-endpoint` 连 Desktop 内嵌 Guest；遗留开关下才起系统浏览器 profile。
 */
export function browserUpstreamArgs(
  userDataRoot: string,
  host?: BrowserUseLaunchHost,
): string[] {
  const theater = ensureBrowserTheaterAssets(userDataRoot);
  const launch = resolveBrowserUseProfileLaunch(userDataRoot, host);
  if (launch.profileDir) {
    fs.mkdirSync(launch.profileDir, { recursive: true });
  }
  return [...launch.mcpArgs, "--init-script", theater.initScript];
}

/** 解析当前选用的引擎与 profile / CDP（审批人选 / legacy env / 默认 guest）。 */
export function resolveBrowserUseProfileLaunch(
  userDataRoot: string,
  host?: BrowserUseLaunchHost,
): BrowserUseLaunch {
  const resolvedHost = host ?? {
    platform: process.platform,
    env: process.env,
    existsSync: (filePath: string) => fs.existsSync(filePath),
  };
  const engine = resolveBrowserEngineChoice(userDataRoot, {
    readFileSync: (filePath, encoding) => fs.readFileSync(filePath, encoding),
    writeFileSync: (filePath, data, encoding) => fs.writeFileSync(filePath, data, encoding),
    mkdirSync: (dir, opts) => {
      fs.mkdirSync(dir, opts);
    },
    existsSync: (filePath) => fs.existsSync(filePath),
    env: resolvedHost.env,
  });
  if (engine === "system" || resolvedHost.env.AGENTUP_BROWSER_LEGACY_SYSTEM === "1") {
    return resolveLegacySystemBrowserLaunch(userDataRoot, resolvedHost);
  }
  return resolveBrowserUseLaunch(userDataRoot, resolvedHost, syncCdpFromState(userDataRoot));
}

/**
 * 厂商 SDK / Pi 共用的 stdio MCP 形。
 * 经 mcp-bridge：真窗剧场 init-script + 动作前自动截图并入结果。
 * 设 `AGENTUP_BROWSER_USER_DATA_ROOT` → 连本机单例宿主（多会话共享一份 Guest CDP），
 * 避免并行会话抢同一浏览器。
 * 上游：`execPath playwright-mcp-launch.js <userDataRoot> ...mcpArgs`（禁 npx/.cmd）。
 */
export function browserStdioConfig(
  userDataRoot: string,
  host?: BrowserUseLaunchHost,
  opts?: { browserScope?: string },
): {
  command: string;
  args: string[];
  env: Record<string, string>;
  exposure: "deferred";
} {
  const theater = ensureBrowserTheaterAssets(userDataRoot);
  const resolvedHost = host ?? {
    platform: process.platform,
    env: process.env,
    existsSync: (filePath: string) => fs.existsSync(filePath),
  };
  const guestLaunch = resolveGuestCdpLaunch(syncCdpFromState(userDataRoot) || "http://127.0.0.1:0");
  if (guestLaunch.profileDir) {
    fs.mkdirSync(guestLaunch.profileDir, { recursive: true });
  }
  const systemLaunch = resolveLegacySystemBrowserLaunch(userDataRoot, resolvedHost);
  if (systemLaunch.profileDir) {
    fs.mkdirSync(systemLaunch.profileDir, { recursive: true });
  }
  const guestArgs = [
    playwrightMcpLaunchPath(),
    userDataRoot,
    ...guestLaunch.mcpArgs,
    "--init-script",
    theater.initScript,
  ];
  const systemArgs = [
    playwrightMcpLaunchPath(),
    userDataRoot,
    ...systemLaunch.mcpArgs,
    "--init-script",
    theater.initScript,
  ];
  // 按当前偏好选默认 args；theater 启动前仍会按 browser-engine.json 再切一次
  const preferred = resolveBrowserEngineChoice(userDataRoot, {
    readFileSync: (filePath, encoding) => fs.readFileSync(filePath, encoding),
    writeFileSync: (filePath, data, encoding) => fs.writeFileSync(filePath, data, encoding),
    mkdirSync: (dir, opts) => {
      fs.mkdirSync(dir, opts);
    },
    existsSync: (filePath) => fs.existsSync(filePath),
    env: resolvedHost.env,
  });
  const upstreamArgs = preferred === "system" ? systemArgs : guestArgs;
  const env: Record<string, string> = {
    AGENTUP_BROWSER_USER_DATA_ROOT: userDataRoot,
    AGENTUP_BROWSER_UPSTREAM_COMMAND: process.execPath,
    AGENTUP_BROWSER_UPSTREAM_ARGS_JSON: JSON.stringify(upstreamArgs),
    AGENTUP_BROWSER_GUEST_UPSTREAM_ARGS_JSON: JSON.stringify(guestArgs),
    AGENTUP_BROWSER_SYSTEM_UPSTREAM_ARGS_JSON: JSON.stringify(systemArgs),
  };
  const browserScope =
    typeof opts?.browserScope === "string" ? opts.browserScope.trim() : "";
  if (browserScope) {
    // 与 Desktop visitId 对齐：多会话各绑 agent-scope-*，避免抢同一 current tab
    env.AGENTUP_BROWSER_SCOPE = browserScope;
  }
  if (systemLaunch.needsBundledChromium) {
    env.PLAYWRIGHT_BROWSERS_PATH = playwrightBrowsersDir(userDataRoot);
    env.AGENTUP_BROWSER_ENSURE_BROWSERS = "1";
  }
  return {
    command: process.execPath,
    args: [theater.bridge],
    env,
    exposure: "deferred",
  };
}

/** Pi LoadedMcpConfig 条目：平台注入，强制 deferred。 */
export function browserMcpEntry(
  userDataRoot: string,
  host?: BrowserUseLaunchHost,
  opts?: { browserScope?: string },
): McpServerEntry {
  const stdio = browserStdioConfig(userDataRoot, host, opts);
  return {
    name: BROWSER_MCP_NAME,
    source: "agentup:platform",
    scope: "global",
    config: {
      command: stdio.command,
      args: stdio.args,
      env: stdio.env,
      exposure: "deferred",
    },
  };
}

/** 合并平台 Browser Use：同名强制覆盖为 deferred 平台条目。 */
export function injectBrowserUseMcp<T extends { servers: McpServerEntry[] }>(
  config: T,
  userDataRoot: string,
  host?: BrowserUseLaunchHost,
  opts?: { browserScope?: string },
): T {
  const entry = browserMcpEntry(userDataRoot, host, opts);
  const servers = config.servers.filter((server) => server.name !== BROWSER_MCP_NAME);
  servers.push(entry);
  // 与 playwright 共用本地包；预热安装，bridge 重拉上游时 launch 仍会 ensure
  void ensurePlaywrightMcpInstalled(userDataRoot).catch(() => undefined);
  const launch = resolveBrowserUseProfileLaunch(userDataRoot, host);
  if (launch.needsBundledChromium) {
    void ensurePlaywrightBrowsers(userDataRoot).catch(() => undefined);
  }
  // 预热 Desktop Guest CDP（失败则 theater 启动时再 ensure）
  void ensureGuestBrowserCdpEndpoint(userDataRoot).catch(() => undefined);
  return { ...config, servers };
}
