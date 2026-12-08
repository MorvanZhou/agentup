/**
 * 独占一份 @playwright/mcp 上游：握手、关窗重连、动作前 hover+截图、跨客户端串行。
 * 默认连 Desktop Guest CDP（--cdp-endpoint）；遗留开关才起系统浏览器。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import {
  resolveDesiredBrowserEngine,
  shouldRespawnForEngineDrift,
} from "./engine-respawn.mjs";
import {
  isToolError,
  mergeScreenshot,
  parseMessages,
  sleep,
  writeMessage,
} from "./ndjson.mjs";
import { materializeBoundTheaterInit } from "./theater-source.mjs";

const STATE_FILE = "agentup-browser-guest.json";
const ENGINE_FILE = "browser-engine.json";
const HUMAN_CONTROL_FILE = "agentup-browser-human-control.json";

/** @param {string[]} args */
function stripLegacyBrowserArgs(args) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--browser" || a === "--user-data-dir") {
      i += 1;
      continue;
    }
    out.push(a);
  }
  return out;
}

/** @param {string} endpoint */
async function probeCdpAlive(endpoint) {
  if (!endpoint.startsWith("http://127.0.0.1")) return false;
  try {
    const response = await fetch(`${endpoint.replace(/\/$/, "")}/json/version`, {
      signal: AbortSignal.timeout(800),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** @param {unknown} raw */
function normalizeBrowserScope(raw) {
  return typeof raw === "string" ? raw.trim() : "";
}

/** 群 private `group:agent` → 共享键 `group`（与 browser-scope.ts 对齐）。 */
function sharedBrowserScopeOf(scope) {
  const s = normalizeBrowserScope(scope);
  if (!s) return "";
  const i = s.indexOf(":");
  return i > 0 ? s.slice(0, i) : s;
}

/**
 * @param {{ current?: string, privateDefault?: string } | null | undefined} scopeRef
 * @param {unknown} legacyScope
 */
function resolveClientBrowserScope(scopeRef, legacyScope) {
  if (scopeRef && typeof scopeRef === "object") {
    return normalizeBrowserScope(scopeRef.current);
  }
  return normalizeBrowserScope(legacyScope || process.env.AGENTUP_BROWSER_SCOPE);
}

/**
 * Desktop 控制面 JSON 头：带 scope 时路由到该会话主 Tab。
 * @param {string} [scope]
 * @param {Record<string, string>} [extra]
 */
function guestControlHeaders(scope, extra) {
  /** @type {Record<string, string>} */
  const headers = { ...(extra || {}) };
  const s = normalizeBrowserScope(scope);
  if (s) headers["X-AgentUp-Browser-Scope"] = s;
  return headers;
}

/**
 * 读 Desktop 状态文件并 POST /ensure，得到 loopback CDP。
 * 文件里的死端口（Desktop 崩溃残留）一律丢弃。
 * @param {string} root
 * @param {string} [scope]
 * @returns {Promise<string | null>}
 */
async function ensureDesktopGuestCdp(root, scope = "") {
  const statePath = path.join(root, "runtime", STATE_FILE);
  /** @type {{ controlPort?: number, cdpEndpoint?: string } | null} */
  let state = null;
  try {
    state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    state = null;
  }
  const port = typeof state?.controlPort === "number" ? state.controlPort : 0;
  if (port > 0) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/ensure`, {
        method: "POST",
        headers: guestControlHeaders(scope, { "Content-Type": "application/json" }),
        body: JSON.stringify({ scope: normalizeBrowserScope(scope) }),
      });
      if (response.ok) {
        const body = /** @type {{ cdpEndpoint?: string }} */ (await response.json());
        if (
          typeof body.cdpEndpoint === "string" &&
          body.cdpEndpoint.startsWith("http://127.0.0.1") &&
          (await probeCdpAlive(body.cdpEndpoint))
        ) {
          return body.cdpEndpoint;
        }
      }
    } catch {
      // Desktop 未就绪时回落文件（仍须探活）
    }
  }
  const endpoint = state?.cdpEndpoint;
  if (
    typeof endpoint === "string" &&
    endpoint.startsWith("http://127.0.0.1") &&
    (await probeCdpAlive(endpoint))
  ) {
    return endpoint;
  }
  return null;
}

/** @param {string} root */
function readGuestControlPort(root) {
  try {
    const state = JSON.parse(
      fs.readFileSync(path.join(root, "runtime", STATE_FILE), "utf8"),
    );
    return typeof state?.controlPort === "number" ? state.controlPort : 0;
  } catch {
    return 0;
  }
}

/**
 * Guest 宿主导航（避开 Playwright page.goto Frame detached）。
 * @param {string} root
 * @param {string} targetUrl
 * @param {string} [scope]
 */
async function desktopGuestNavigate(root, targetUrl, scope = "") {
  const port = readGuestControlPort(root);
  if (!(port > 0)) {
    throw new Error("Desktop guest browser control unavailable");
  }
  const s = normalizeBrowserScope(scope);
  const ensure = await fetch(`http://127.0.0.1:${port}/ensure`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ scope: s }),
  });
  if (!ensure.ok) {
    throw new Error(`guest /ensure failed: HTTP ${ensure.status}`);
  }
  const response = await fetch(`http://127.0.0.1:${port}/navigate`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ url: targetUrl, scope: s }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`guest /navigate failed: HTTP ${response.status} ${text}`);
  }
  return /** @type {{ url?: string, title?: string, cdpEndpoint?: string }} */ (
    await response.json()
  );
}

/**
 * Guest 宿主 AX snapshot（避开 Playwright MCP 空树 / 卡死）。
 * @param {string} root
 * @param {string} [scope]
 */
async function desktopGuestSnapshot(root, scope = "") {
  const port = readGuestControlPort(root);
  if (!(port > 0)) {
    throw new Error("Desktop guest browser control unavailable");
  }
  const s = normalizeBrowserScope(scope);
  const ensure = await fetch(`http://127.0.0.1:${port}/ensure`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ scope: s }),
  });
  if (!ensure.ok) {
    throw new Error(`guest /ensure failed: HTTP ${ensure.status}`);
  }
  const response = await fetch(`http://127.0.0.1:${port}/snapshot`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ scope: s }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`guest /snapshot failed: HTTP ${response.status} ${text}`);
  }
  return /** @type {{ text?: string, url?: string, title?: string, refCount?: number }} */ (
    await response.json()
  );
}

/**
 * Guest 多 Tab（对齐 Playwright browser_tabs）。
 * @param {string} root
 * @param {Record<string, unknown>} body
 * @param {string} [scope]
 */
async function desktopGuestTabs(root, body, scope = "") {
  const port = readGuestControlPort(root);
  if (!(port > 0)) {
    throw new Error("Desktop guest browser control unavailable");
  }
  const s = normalizeBrowserScope(scope);
  const response = await fetch(`http://127.0.0.1:${port}/tabs`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ ...(body || {}), scope: s }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`guest /tabs failed: HTTP ${response.status} ${text}`);
  }
  return /** @type {{ text?: string, currentId?: string, tabs?: unknown[] }} */ (
    await response.json()
  );
}

/**
 * Guest 宿主按 ref 操作。
 * @param {string} root
 * @param {Record<string, unknown>} body
 * @param {string} [scope]
 */
async function desktopGuestAct(root, body, scope = "") {
  const port = readGuestControlPort(root);
  if (!(port > 0)) {
    throw new Error("Desktop guest browser control unavailable");
  }
  const s = normalizeBrowserScope(scope);
  const response = await fetch(`http://127.0.0.1:${port}/act`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ ...(body || {}), scope: s }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`guest /act failed: HTTP ${response.status} ${text}`);
  }
  return /** @type {{ ok?: boolean, op?: string, ref?: string, url?: string }} */ (
    await response.json()
  );
}

/**
 * Guest 宿主 evaluate（避开 Playwright MCP CDP 卡死）。
 * @param {string} root
 * @param {{ function?: string, ref?: string }} body
 * @param {string} [scope]
 */
async function desktopGuestEvaluate(root, body, scope = "") {
  const port = readGuestControlPort(root);
  if (!(port > 0)) {
    throw new Error("Desktop guest browser control unavailable");
  }
  const s = normalizeBrowserScope(scope);
  const ensure = await fetch(`http://127.0.0.1:${port}/ensure`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ scope: s }),
  });
  if (!ensure.ok) {
    throw new Error(`guest /ensure failed: HTTP ${ensure.status}`);
  }
  const response = await fetch(`http://127.0.0.1:${port}/evaluate`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ ...(body || {}), scope: s }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`guest /evaluate failed: HTTP ${response.status} ${text}`);
  }
  return /** @type {{ text?: string, resultText?: string, url?: string }} */ (
    await response.json()
  );
}

/**
 * @param {string} root
 * @param {string} [scope]
 */
async function desktopGuestBack(root, scope = "") {
  const port = readGuestControlPort(root);
  if (!(port > 0)) throw new Error("Desktop guest browser control unavailable");
  const s = normalizeBrowserScope(scope);
  const ensure = await fetch(`http://127.0.0.1:${port}/ensure`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ scope: s }),
  });
  if (!ensure.ok) throw new Error(`guest /ensure failed: HTTP ${ensure.status}`);
  const response = await fetch(`http://127.0.0.1:${port}/back`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ scope: s }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`guest /back failed: HTTP ${response.status} ${text}`);
  }
  return /** @type {{ url?: string, title?: string }} */ (await response.json());
}

/**
 * @param {string} root
 * @param {Record<string, unknown>} body
 * @param {string} [scope]
 */
async function desktopGuestWait(root, body, scope = "") {
  const port = readGuestControlPort(root);
  if (!(port > 0)) throw new Error("Desktop guest browser control unavailable");
  const s = normalizeBrowserScope(scope);
  const ensure = await fetch(`http://127.0.0.1:${port}/ensure`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ scope: s }),
  });
  if (!ensure.ok) throw new Error(`guest /ensure failed: HTTP ${ensure.status}`);
  const response = await fetch(`http://127.0.0.1:${port}/wait`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ ...(body || {}), scope: s }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`guest /wait failed: HTTP ${response.status} ${text}`);
  }
  return /** @type {{ ok?: boolean, matched?: string, url?: string }} */ (await response.json());
}

/**
 * @param {string} root
 * @param {Record<string, unknown>} body
 * @param {string} [scope]
 */
async function desktopGuestScreenshot(root, body, scope = "") {
  const port = readGuestControlPort(root);
  if (!(port > 0)) throw new Error("Desktop guest browser control unavailable");
  const s = normalizeBrowserScope(scope);
  const ensure = await fetch(`http://127.0.0.1:${port}/ensure`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ scope: s }),
  });
  if (!ensure.ok) throw new Error(`guest /ensure failed: HTTP ${ensure.status}`);
  const response = await fetch(`http://127.0.0.1:${port}/screenshot`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ ...(body || {}), scope: s }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`guest /screenshot failed: HTTP ${response.status} ${text}`);
  }
  return /** @type {{ data?: string, mimeType?: string, text?: string, url?: string }} */ (
    await response.json()
  );
}

/**
 * Guest 宿主 network 列表（避开 Playwright MCP Network 缓冲卡死）。
 * @param {string} root
 * @param {string} [scope]
 */
async function desktopGuestNetwork(root, scope = "") {
  const port = readGuestControlPort(root);
  if (!(port > 0)) throw new Error("Desktop guest browser control unavailable");
  const s = normalizeBrowserScope(scope);
  const ensure = await fetch(`http://127.0.0.1:${port}/ensure`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ scope: s }),
  });
  if (!ensure.ok) throw new Error(`guest /ensure failed: HTTP ${ensure.status}`);
  const response = await fetch(`http://127.0.0.1:${port}/network`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ scope: s }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`guest /network failed: HTTP ${response.status} ${text}`);
  }
  return /** @type {{ text?: string, count?: number, url?: string }} */ (await response.json());
}

/**
 * Guest 宿主 console 列表。
 * @param {string} root
 * @param {{ onlyErrors?: boolean }} [body]
 * @param {string} [scope]
 */
async function desktopGuestConsole(root, body = {}, scope = "") {
  const port = readGuestControlPort(root);
  if (!(port > 0)) throw new Error("Desktop guest browser control unavailable");
  const s = normalizeBrowserScope(scope);
  const ensure = await fetch(`http://127.0.0.1:${port}/ensure`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({ scope: s }),
  });
  if (!ensure.ok) throw new Error(`guest /ensure failed: HTTP ${ensure.status}`);
  const response = await fetch(`http://127.0.0.1:${port}/console`, {
    method: "POST",
    headers: guestControlHeaders(s, { "Content-Type": "application/json" }),
    body: JSON.stringify({
      onlyErrors: body && body.onlyErrors === true,
      scope: s,
    }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`guest /console failed: HTTP ${response.status} ${text}`);
  }
  return /** @type {{ text?: string, count?: number, url?: string }} */ (await response.json());
}

/**
 * @param {string} root
 * @param {string} [scope]
 */
async function guestFollowSnapshotText(root, scope = "") {
  try {
    const shot = await desktopGuestSnapshot(root, scope);
    return typeof shot.text === "string" && shot.text ? `\n${shot.text}` : "";
  } catch {
    return "";
  }
}

/** @param {string} root */
function readEngineChoice(root) {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(path.join(root, "runtime", ENGINE_FILE), "utf8"),
    );
    return parsed?.engine === "system" || parsed?.engine === "guest" ? parsed.engine : null;
  } catch {
    return null;
  }
}

/** @param {string} root */
function readHumanControl(root) {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(path.join(root, "runtime", HUMAN_CONTROL_FILE), "utf8"),
    );
    return parsed?.humanControl === true;
  } catch {
    return false;
  }
}

/**
 * 系统浏览器 PW --init-script：从唯一设计源 theater-init.js 生成 bound（加 control origin）。
 * 与 Guest 宿主 dom-ready 注入读的是同一份文件。
 * @param {string} root
 * @param {string[]} args
 */
function bindInitScriptControlOrigin(root, args) {
  if (!root || !Array.isArray(args) || args.length === 0) return args;
  const port = readGuestControlPort(root);
  if (!(port > 0)) return args;
  const initIdx = args.indexOf("--init-script");
  if (initIdx < 0 || initIdx + 1 >= args.length) return args;
  try {
    const out = materializeBoundTheaterInit(root, `http://127.0.0.1:${port}`);
    const next = [...args];
    next[initIdx + 1] = out;
    return next;
  } catch {
    return args;
  }
}

function parseArgsJson(raw) {
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** @param {string[]} baseArgs */
async function resolveSpawnArgs(baseArgs) {
  const root = (process.env.AGENTUP_BROWSER_USER_DATA_ROOT || "").trim();
  const legacy = process.env.AGENTUP_BROWSER_LEGACY_SYSTEM === "1";
  const choice = root ? readEngineChoice(root) : null;
  const useSystem = legacy || choice === "system";

  if (useSystem) {
    const systemArgs = parseArgsJson(process.env.AGENTUP_BROWSER_SYSTEM_UPSTREAM_ARGS_JSON);
    const resolved = systemArgs && systemArgs.length > 0 ? systemArgs : baseArgs;
    return root ? bindInitScriptControlOrigin(root, resolved) : resolved;
  }

  if (!root) return baseArgs;
  const guestArgs = parseArgsJson(process.env.AGENTUP_BROWSER_GUEST_UPSTREAM_ARGS_JSON);
  // 测例 mock 上游不含 --cdp-endpoint，也未配 GUEST_UPSTREAM_ARGS → 原样转发，勿强求 Desktop CDP
  const usesGuestCdpArgs =
    (guestArgs && guestArgs.includes("--cdp-endpoint")) ||
    baseArgs.includes("--cdp-endpoint");
  if (!usesGuestCdpArgs) {
    return guestArgs && guestArgs.length > 0 ? guestArgs : baseArgs;
  }
  let args = guestArgs && guestArgs.length > 0 ? [...guestArgs] : stripLegacyBrowserArgs([...baseArgs]);
  // CDP relay 仍单份；scope 只影响后续工具打哪张 guest tab
  const endpoint = await ensureDesktopGuestCdp(root);
  if (!endpoint) {
    throw new Error(
      "Desktop guest browser CDP unavailable; open AgentUp Desktop and retry Browser Use.",
    );
  }
  const idx = args.indexOf("--cdp-endpoint");
  if (idx >= 0) {
    args[idx + 1] = endpoint;
  } else {
    const initIdx = args.indexOf("--init-script");
    if (initIdx >= 0) {
      args.splice(initIdx, 0, "--cdp-endpoint", endpoint);
    } else {
      args.push("--cdp-endpoint", endpoint);
    }
  }
  return args;
}

const ACTION_TOOLS = new Set([
  "browser_click",
  "browser_type",
  "browser_fill",
  "browser_fill_form",
  "browser_select_option",
  "browser_hover",
  "browser_drag",
]);

/** 用户已接管时拒掉的工具（Guest / 系统窗同一套） */
const HUMAN_CONTROL_BLOCKED_TOOLS = new Set([
  ...ACTION_TOOLS,
  "browser_snapshot",
  "browser_navigate",
  "browser_navigate_back",
  "browser_evaluate",
  "browser_wait_for",
  "browser_press_key",
  "browser_take_screenshot",
  "browser_tabs",
]);

/** 系统窗 PW 真鼠标/键盘前需短暂抬起剧场遮罩的工具 */
const SYSTEM_CAPTURE_LIFT_TOOLS = new Set([...ACTION_TOOLS, "browser_press_key"]);

/** 截图前先 hover，让剧场指针出现在目标上（hover 本身不再套一层）。 */
const HOVER_BEFORE_SHOT = new Set([
  "browser_click",
  "browser_type",
  "browser_fill",
  "browser_select_option",
  "browser_drag",
]);

/**
 * @typedef {{
 *   kind: 'pass' | 'action' | 'screenshot' | 'rehandshake' | 'internal',
 *   reply?: (msg: any) => void,
 *   originalId?: number|string,
 *   name?: string,
 *   preShot?: any,
 *   restoreCapture?: boolean,
 *   resolve?: (v: any) => void,
 *   reject?: (e: Error) => void,
 * }} PendingMeta
 */

/**
 * @param {{
 *   upstreamCommand: string,
 *   upstreamArgs: string[],
 *   mode: 'standalone' | 'host',
 * }} opts
 */
export function createUpstreamHub(opts) {
  const { upstreamCommand, upstreamArgs, mode } = opts;

  /** @type {import("node:child_process").ChildProcessWithoutNullStreams | null} */
  let child = null;
  let childGeneration = 0;
  let everReady = false;
  let upstreamInitialized = false;
  let shuttingDown = false;
  /** 上次拉起上游时使用的 guest CDP，变了则强制重拉（Desktop 重启换端口）。 */
  let spawnedCdpEndpoint = /** @type {string | null} */ (null);
  /** 上次拉起引擎：guest=连内嵌 CDP；system=本机有窗。审批改引擎后必须重拉。 */
  let spawnedEngine = /** @type {"guest" | "system" | null} */ (null);
  /** @type {Promise<void> | null} */
  let starting = null;
  /** @type {Promise<any> | null} */
  let initializing = null;
  /** @type {{ initializeRequest: any, initializedNotification: any | null, result: any | null } | null} */
  let handshake = null;
  /** @type {Buffer} */
  let fromChild = Buffer.alloc(0);
  /** @type {Map<number|string, PendingMeta>} */
  const pending = new Map();
  let nextBridgeId = 1e9;
  /** @type {Map<number|string, { resolve: (v:any)=>void, reject:(e:Error)=>void }>} */
  const waitingScreenshot = new Map();
  let upstreamChain = Promise.resolve();

  function failPending(reason) {
    for (const [id, waiter] of waitingScreenshot) {
      waitingScreenshot.delete(id);
      waiter.resolve(null);
    }
    let needRestoreCapture = false;
    for (const [id, meta] of pending) {
      pending.delete(id);
      if (meta.restoreCapture) needRestoreCapture = true;
      if (meta.kind === "rehandshake") {
        meta.reject?.(new Error(reason));
        continue;
      }
      if (meta.kind === "screenshot") continue;
      if (meta.kind === "internal") {
        meta.reject?.(new Error(reason));
        continue;
      }
      const clientId = meta.kind === "action" ? meta.originalId : id;
      meta.reply?.({
        jsonrpc: "2.0",
        id: clientId,
        error: { code: -32000, message: reason },
      });
    }
    if (needRestoreCapture) void setTheaterCapture(true);
  }

  function onChildData(chunk) {
    fromChild = Buffer.concat([fromChild, chunk]);
    const parsed = parseMessages(fromChild);
    fromChild = parsed.rest;
    for (const message of parsed.messages) {
      void handleChildMessage(message);
    }
  }

  function attachChild(next) {
    const generation = ++childGeneration;
    child = next;
    fromChild = Buffer.alloc(0);

    next.on("error", (error) => {
      if (generation !== childGeneration) return;
      console.error("browser mcp upstream failed", error);
      if (!everReady && mode === "standalone") {
        process.exit(1);
      }
      child = null;
      failPending(
        `Browser MCP upstream error: ${error instanceof Error ? error.message : String(error)}`,
      );
    });

    next.on("exit", (code, signal) => {
      if (generation !== childGeneration) return;
      child = null;
      fromChild = Buffer.alloc(0);
      if (shuttingDown) {
        if (mode === "host" || mode === "standalone") process.exit(code ?? 0);
        return;
      }
      if (!everReady && mode === "standalone") {
        if (signal) process.kill(process.pid, signal);
        process.exit(code ?? 1);
        return;
      }
      console.error(
        `browser mcp upstream exited (code=${code ?? "null"} signal=${signal ?? "null"}); will relaunch on next request`,
      );
      if (handshake) handshake.result = null;
      everReady = false;
      upstreamInitialized = false;
      failPending("Browser window closed; AgentUp will relaunch Browser Use on the next tool call.");
    });

    next.stdout.on("data", onChildData);
  }

  function cdpEndpointFromArgs(args) {
    const idx = args.indexOf("--cdp-endpoint");
    if (idx < 0) return null;
    const value = args[idx + 1];
    return typeof value === "string" && value.startsWith("http://127.0.0.1") ? value : null;
  }

  function desiredEngine() {
    const root = (process.env.AGENTUP_BROWSER_USER_DATA_ROOT || "").trim();
    const legacy = process.env.AGENTUP_BROWSER_LEGACY_SYSTEM === "1";
    const choice = root ? readEngineChoice(root) : null;
    return resolveDesiredBrowserEngine({ legacySystem: legacy, choice });
  }

  function clearSpawnedUpstream() {
    try {
      child?.kill("SIGTERM");
    } catch {
      // ignore
    }
    child = null;
    everReady = false;
    upstreamInitialized = false;
    if (handshake) handshake.result = null;
    spawnedCdpEndpoint = null;
    spawnedEngine = null;
  }

  async function spawnUpstream() {
    const args = await resolveSpawnArgs(upstreamArgs);
    spawnedCdpEndpoint = cdpEndpointFromArgs(args);
    spawnedEngine = desiredEngine();
    const next = spawn(upstreamCommand, args, {
      stdio: ["pipe", "pipe", "inherit"],
      env: process.env,
      windowsHide: process.platform === "win32" && process.env.AGENTUP_HIDDEN_CONSOLE !== "1",
    });
    attachChild(next);
    return next;
  }

  /**
   * 审批 dock 改了 guest/system：旧上游仍钉着另一套（常见：先预热 guest CDP，再选系统有窗）。
   * 与当前偏好不一致则杀掉，ensureUpstream 再按新引擎拉起。
   */
  function maybeRespawnForEngineDrift() {
    if (!child || child.killed || !spawnedEngine) return;
    const want = desiredEngine();
    if (!shouldRespawnForEngineDrift(spawnedEngine, want)) return;
    console.error(
      `browser mcp engine ${spawnedEngine} → ${want}; relaunching upstream for visible system/guest switch`,
    );
    clearSpawnedUpstream();
  }

  /** Desktop 换了 CDP 端口、或旧 CDP 已死时，即使上游进程还活着也要杀掉重来。 */
  async function maybeRespawnForCdpDrift() {
    const root = (process.env.AGENTUP_BROWSER_USER_DATA_ROOT || "").trim();
    const legacy = process.env.AGENTUP_BROWSER_LEGACY_SYSTEM === "1";
    const choice = root ? readEngineChoice(root) : null;
    if (legacy || choice === "system" || !root) return;
    const endpoint = await ensureDesktopGuestCdp(root);
    const spawnedDead =
      Boolean(spawnedCdpEndpoint) && !(await probeCdpAlive(spawnedCdpEndpoint || ""));
    if (!endpoint) {
      if (spawnedDead || child) {
        console.error("browser mcp guest CDP unavailable; killing stale upstream");
        clearSpawnedUpstream();
      }
      return;
    }
    if (!spawnedCdpEndpoint || (endpoint === spawnedCdpEndpoint && !spawnedDead)) return;
    console.error(
      `browser mcp guest CDP changed ${spawnedCdpEndpoint} → ${endpoint}; relaunching upstream`,
    );
    clearSpawnedUpstream();
  }

  function rehandshakeWithUpstream() {
    if (!handshake?.initializeRequest || !child) {
      return Promise.resolve();
    }
    const request = handshake.initializeRequest;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(request.id);
        reject(new Error("Browser MCP rehandshake timed out"));
      }, 30000);
      pending.set(request.id, {
        kind: "rehandshake",
        resolve: (message) => {
          clearTimeout(timer);
          if (message?.error) {
            reject(new Error(message.error.message || "rehandshake failed"));
            return;
          }
          handshake.result = message.result ?? null;
          everReady = true;
          if (handshake?.initializedNotification) {
            writeMessage(child.stdin, handshake.initializedNotification);
            upstreamInitialized = true;
          } else {
            upstreamInitialized = false;
          }
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      writeMessage(child.stdin, request);
    });
  }

  async function ensureUpstream() {
    if (child && !child.killed) {
      // 先看引擎偏好（审批改 system/guest），再看 guest CDP 端口漂移
      maybeRespawnForEngineDrift();
    }
    if (child && !child.killed) {
      await maybeRespawnForCdpDrift();
    }
    if (child && !child.killed) return;
    if (starting) {
      await starting;
      return;
    }
    starting = (async () => {
      await spawnUpstream();
      if (handshake?.initializeRequest) {
        await rehandshakeWithUpstream();
      }
    })().finally(() => {
      starting = null;
    });
    await starting;
  }

  function requestScreenshot() {
    const id = nextBridgeId++;
    return new Promise((resolve) => {
      if (!child?.stdin) {
        resolve(null);
        return;
      }
      waitingScreenshot.set(id, {
        resolve,
        reject: () => resolve(null),
      });
      pending.set(id, { kind: "screenshot" });
      writeMessage(child.stdin, {
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: {
          name: "browser_take_screenshot",
          arguments: {},
        },
      });
      setTimeout(() => {
        if (!waitingScreenshot.has(id)) return;
        waitingScreenshot.delete(id);
        pending.delete(id);
        resolve(null);
      }, 12000);
    });
  }

  /**
   * 内部调上游工具（带超时）。超时只摘 pending，不保证上游已停——调用方应在卡死时杀进程。
   * @param {string} name
   * @param {Record<string, unknown>} [args]
   * @param {number} [timeoutMs]
   */
  function callUpstreamTool(name, args = {}, timeoutMs = 15000) {
    const id = nextBridgeId++;
    return new Promise((resolve, reject) => {
      if (!child?.stdin) {
        reject(new Error("Browser MCP upstream unavailable"));
        return;
      }
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Browser MCP ${name} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, {
        kind: "internal",
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      writeMessage(child.stdin, {
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: args && typeof args === "object" ? args : {} },
      });
    });
  }

  /** 系统窗：抬起/恢复剧场遮罩，让 PW 真鼠标点到页面 */
  async function setTheaterCapture(on) {
    try {
      await callUpstreamTool(
        "browser_evaluate",
        {
          function: `() => { try { window.__agentupTheaterSetCapture?.(${on ? "true" : "false"}); } catch (_) {} return true; }`,
        },
        5000,
      );
    } catch {
      // 页未灌剧场时不挡动作
    }
  }

  function requestHoverForShot(args) {
    const id = nextBridgeId++;
    return new Promise((resolve) => {
      if (!child?.stdin || !args || typeof args !== "object") {
        resolve(null);
        return;
      }
      const element = typeof args.element === "string" ? args.element : undefined;
      const ref = typeof args.ref === "string" ? args.ref : undefined;
      if (!ref && !element) {
        resolve(null);
        return;
      }
      const hoverArgs = {};
      if (element) hoverArgs.element = element;
      if (ref) hoverArgs.ref = ref;
      pending.set(id, {
        kind: "internal",
        resolve: () => resolve(true),
        reject: () => resolve(null),
      });
      writeMessage(child.stdin, {
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: {
          name: "browser_hover",
          arguments: hoverArgs,
        },
      });
      setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        resolve(null);
      }, 8000);
    });
  }

  async function handleChildMessage(message) {
    if (message && Object.prototype.hasOwnProperty.call(message, "id") && pending.has(message.id)) {
      const meta = pending.get(message.id);
      pending.delete(message.id);

      if (meta.kind === "rehandshake") {
        meta.resolve?.(message);
        return;
      }

      if (meta.kind === "pass") {
        if (meta.restoreCapture) void setTheaterCapture(true);
        if (handshake && message.id === handshake.initializeRequest?.id && message.result) {
          everReady = true;
          handshake.result = message.result;
        }
        meta.reply?.(message);
        return;
      }

      if (meta.kind === "screenshot") {
        const waiter = waitingScreenshot.get(message.id);
        waitingScreenshot.delete(message.id);
        if (waiter) waiter.resolve(message.result ?? null);
        return;
      }

      if (meta.kind === "internal") {
        if (message?.error) meta.reject?.(new Error(message.error.message || "internal call failed"));
        else meta.resolve?.(message?.result ?? null);
        return;
      }

      if (meta.restoreCapture) void setTheaterCapture(true);
      const result = message.result;
      if (!isToolError(result) && meta.preShot) {
        meta.reply?.({
          ...message,
          id: meta.originalId,
          result: mergeScreenshot(result, meta.preShot),
        });
        return;
      }
      meta.reply?.({ ...message, id: meta.originalId });
    }
  }

  /**
   * @param {any} message
   * @param {(msg: any) => void} reply
   */
  /**
   * @param {unknown} message
   * @param {(msg: unknown) => void} reply
   * @param {{ browserScope?: string, scopeRef?: { current: string, privateDefault: string } }} [opts]
   */
  async function handleClientMessage(message, reply, opts = {}) {
    // TCP scopeRef（可被 browser_tabs share/private 改）优先；standalone 回落 env
    const browserScope = resolveClientBrowserScope(
      opts && opts.scopeRef,
      opts && opts.browserScope,
    );
    const run = async () => {
      try {
        await ensureUpstream();
      } catch (error) {
        if (message && Object.prototype.hasOwnProperty.call(message, "id")) {
          reply({
            jsonrpc: "2.0",
            id: message.id,
            error: {
              code: -32000,
              message: error instanceof Error ? error.message : String(error),
            },
          });
        }
        return;
      }

      if (message?.method === "initialize") {
        if (everReady && handshake?.result) {
          reply({
            jsonrpc: "2.0",
            id: message.id,
            result: handshake.result,
          });
          return;
        }
        if (initializing) {
          try {
            const result = await initializing;
            reply({
              jsonrpc: "2.0",
              id: message.id,
              result,
            });
          } catch (error) {
            reply({
              jsonrpc: "2.0",
              id: message.id,
              error: {
                code: -32000,
                message: error instanceof Error ? error.message : String(error),
              },
            });
          }
          return;
        }

        const upstreamId = nextBridgeId++;
        const initForUpstream = { ...message, id: upstreamId };
        handshake = {
          initializeRequest: initForUpstream,
          initializedNotification: handshake?.initializedNotification ?? null,
          result: null,
        };

        initializing = new Promise((resolve, reject) => {
          pending.set(upstreamId, {
            kind: "pass",
            reply: (msg) => {
              if (msg?.error) {
                reject(new Error(msg.error.message || "initialize failed"));
                return;
              }
              if (msg?.result) {
                everReady = true;
                handshake.result = msg.result;
                resolve(msg.result);
              } else {
                reject(new Error("initialize returned empty result"));
              }
            },
          });
          if (!child?.stdin) {
            reject(new Error("Browser MCP upstream unavailable"));
            return;
          }
          writeMessage(child.stdin, initForUpstream);
        }).finally(() => {
          initializing = null;
        });

        try {
          const result = await initializing;
          reply({
            jsonrpc: "2.0",
            id: message.id,
            result,
          });
        } catch (error) {
          reply({
            jsonrpc: "2.0",
            id: message.id,
            error: {
              code: -32000,
              message: error instanceof Error ? error.message : String(error),
            },
          });
        }
        return;
      }

      if (message?.method === "notifications/initialized") {
        if (!handshake) {
          handshake = { initializeRequest: null, initializedNotification: message, result: null };
        } else {
          handshake.initializedNotification = message;
        }
        if (child?.stdin && !upstreamInitialized) {
          writeMessage(child.stdin, message);
          upstreamInitialized = true;
        }
        return;
      }

      const clientId =
        message && Object.prototype.hasOwnProperty.call(message, "id") ? message.id : null;
      const upstreamId = clientId != null ? nextBridgeId++ : null;
      let toUpstream =
        upstreamId != null && message && typeof message === "object"
          ? { ...message, id: upstreamId }
          : message;

      // Guest：导航/关页由宿主接管，避免 Playwright goto 双导航、close 拆掉唯一 Tab
      if (
        toUpstream &&
        toUpstream.method === "tools/call" &&
        toUpstream.params &&
        typeof toUpstream.params.name === "string"
      ) {
        const root = (process.env.AGENTUP_BROWSER_USER_DATA_ROOT || "").trim();
        const legacy = process.env.AGENTUP_BROWSER_LEGACY_SYSTEM === "1";
        const choice = root ? readEngineChoice(root) : null;
        const guestMode = Boolean(root && !legacy && choice !== "system");
        const toolName = toUpstream.params.name;

        if (guestMode && toolName === "browser_close") {
          // 单页 Guest：PW page.close 会拆 context，后续 snapshot/click 全挂；改为空成功
          if (clientId != null) {
            reply({
              jsonrpc: "2.0",
              id: clientId,
              result: {
                content: [
                  {
                    type: "text",
                    text: "OK (guest browser keeps the in-app tab; close is a no-op)",
                  },
                ],
              },
            });
          }
          return;
        }

        // Guest 弱工具：勿再进 PW（易 60s 超时）；明确文案让模型改路
        if (
          guestMode &&
          (toolName === "browser_resize" ||
            toolName === "browser_handle_dialog" ||
            toolName === "browser_file_upload" ||
            toolName === "browser_pdf_save" ||
            toolName === "browser_install")
        ) {
          /** @type {Record<string, string>} */
          const unsupported = {
            browser_resize:
              "OK (guest viewport follows the theater pane; browser_resize is ignored). " +
              "Adjust the Desktop pane width, or switch Browser Use to system browser.",
            browser_handle_dialog:
              "Guest browser does not surface JS alert/confirm/prompt to " +
              "browser_handle_dialog yet. Dismiss in-page, use Take Control, or switch to system browser.",
            browser_file_upload:
              "Guest browser does not support browser_file_upload (no file chooser bridge). " +
              "Use Take Control to pick files, or switch to system browser.",
            browser_pdf_save:
              "Guest browser does not support browser_pdf_save. " +
              "Use system browser / Take Control to print, or capture via browser_take_screenshot.",
            browser_install:
              "OK (guest uses Desktop Chromium; browser_install is a no-op).",
          };
          const text = unsupported[toolName] || `Unsupported on guest: ${toolName}`;
          const asError =
            toolName === "browser_handle_dialog" ||
            toolName === "browser_file_upload" ||
            toolName === "browser_pdf_save";
          if (clientId != null) {
            reply({
              jsonrpc: "2.0",
              id: clientId,
              result: {
                content: [{ type: "text", text: `### Result\n${text}\n` }],
                ...(asError ? { isError: true } : {}),
              },
            });
          }
          return;
        }

        // 用户点了页内「接管控制」：Guest / 系统窗同一落盘，暂停自动化
        if (root && readHumanControl(root) && HUMAN_CONTROL_BLOCKED_TOOLS.has(toolName)) {
          if (clientId != null) {
            reply({
              jsonrpc: "2.0",
              id: clientId,
              error: {
                code: -32000,
                message:
                  "Human has taken control of the browser. Wait until they click “Return to agent” / 「交还 Agent」.",
              },
            });
          }
          return;
        }

        if (guestMode && toolName === "browser_navigate") {
          const targetUrl =
            toUpstream.params.arguments &&
            typeof toUpstream.params.arguments.url === "string"
              ? toUpstream.params.arguments.url
              : "";
          if (targetUrl) {
            try {
              // 宿主 loadURL 完成即结束工具：右侧已可见时不必再卡 Playwright snapshot
              // （旧逻辑改走 snapshot，PW 冷启动/aria 慢时会出现「页已开、工具不结束」）
              const nav = await desktopGuestNavigate(root, targetUrl, browserScope);
              const finalUrl =
                typeof nav.url === "string" && nav.url ? nav.url : targetUrl;
              const title = typeof nav.title === "string" ? nav.title : "";
              if (clientId != null) {
                reply({
                  jsonrpc: "2.0",
                  id: clientId,
                  result: {
                    content: [
                      {
                        type: "text",
                        text:
                          `### Result\n` +
                          `Navigated to ${finalUrl}\n\n` +
                          `### Page state\n` +
                          `- Page URL: ${finalUrl}\n` +
                          `- Page Title: ${title}\n` +
                          `- Note: guest navigate finishes when the in-app tab loads; ` +
                          `call browser_snapshot if you need the accessibility tree.\n`,
                      },
                    ],
                  },
                });
              }
            } catch (error) {
              if (clientId != null) {
                reply({
                  jsonrpc: "2.0",
                  id: clientId,
                  error: {
                    code: -32000,
                    message: error instanceof Error ? error.message : String(error),
                  },
                });
              }
            }
            return;
          }
        }

        if (guestMode && toolName === "browser_snapshot") {
          // 本质修复：宿主导航后 PW MCP snapshot 会空树或卡死；改走宿主 AX + data-agentup-ref
          try {
            const shot = await desktopGuestSnapshot(root, browserScope);
            const text =
              typeof shot.text === "string" && shot.text
                ? shot.text
                : "### Page state\n- Page Snapshot:\n```yaml\n\n```\n";
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                result: { content: [{ type: "text", text }] },
              });
            }
          } catch (error) {
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                error: {
                  code: -32000,
                  message: error instanceof Error ? error.message : String(error),
                },
              });
            }
          }
          return;
        }

        if (guestMode && toolName === "browser_evaluate") {
          const args =
            toUpstream.params.arguments && typeof toUpstream.params.arguments === "object"
              ? toUpstream.params.arguments
              : {};
          try {
            const fn =
              typeof args.function === "string"
                ? args.function
                : typeof args.expression === "string"
                  ? args.expression
                  : "";
            if (!fn.trim()) {
              throw new Error("browser_evaluate requires function");
            }
            const evaluated = await desktopGuestEvaluate(
              root,
              {
                function: fn,
                ref: typeof args.ref === "string" ? args.ref : undefined,
              },
              browserScope,
            );
            const text =
              typeof evaluated.text === "string" && evaluated.text
                ? evaluated.text
                : `### Result\n${evaluated.resultText || ""}\n`;
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                result: { content: [{ type: "text", text }] },
              });
            }
          } catch (error) {
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                error: {
                  code: -32000,
                  message: error instanceof Error ? error.message : String(error),
                },
              });
            }
          }
          return;
        }

        if (guestMode && toolName === "browser_navigate_back") {
          try {
            const nav = await desktopGuestBack(root, browserScope);
            const follow = await guestFollowSnapshotText(root, browserScope);
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                result: {
                  content: [
                    {
                      type: "text",
                      text:
                        `### Result\n` +
                        `OK guest navigate_back` +
                        (nav.url ? ` @ ${nav.url}` : "") +
                        `\n` +
                        follow,
                    },
                  ],
                },
              });
            }
          } catch (error) {
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                error: {
                  code: -32000,
                  message: error instanceof Error ? error.message : String(error),
                },
              });
            }
          }
          return;
        }

        if (guestMode && toolName === "browser_wait_for") {
          const args =
            toUpstream.params.arguments && typeof toUpstream.params.arguments === "object"
              ? toUpstream.params.arguments
              : {};
          try {
            const waited = await desktopGuestWait(root, {
              time: typeof args.time === "number" ? args.time : undefined,
              text: typeof args.text === "string" ? args.text : undefined,
              textGone: typeof args.textGone === "string" ? args.textGone : undefined,
            }, browserScope);
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                result: {
                  content: [
                    {
                      type: "text",
                      text:
                        `### Result\n` +
                        `OK guest wait_for matched=${waited.matched || "ok"}` +
                        (waited.url ? ` @ ${waited.url}` : "") +
                        `\n`,
                    },
                  ],
                },
              });
            }
          } catch (error) {
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                error: {
                  code: -32000,
                  message: error instanceof Error ? error.message : String(error),
                },
              });
            }
          }
          return;
        }

        if (guestMode && toolName === "browser_take_screenshot") {
          const args =
            toUpstream.params.arguments && typeof toUpstream.params.arguments === "object"
              ? toUpstream.params.arguments
              : {};
          try {
            // 有 ref 时先宿主 hover，尽量带动剧场假鼠标
            if (typeof args.ref === "string" && args.ref) {
              try {
                await desktopGuestAct(root, { op: "hover", ref: args.ref }, browserScope);
              } catch {
                /* 截图仍继续 */
              }
            }
            const shot = await desktopGuestScreenshot(root, {
              fullPage: args.fullPage === true,
            }, browserScope);
            /** @type {Array<{ type: string, text?: string, data?: string, mimeType?: string }>} */
            const content = [];
            if (typeof shot.data === "string" && shot.data) {
              content.push({
                type: "image",
                data: shot.data,
                mimeType: typeof shot.mimeType === "string" ? shot.mimeType : "image/png",
              });
            }
            content.push({
              type: "text",
              text:
                typeof shot.text === "string" && shot.text
                  ? shot.text
                  : "### Result\nTook guest screenshot\n",
            });
            if (clientId != null) {
              reply({ jsonrpc: "2.0", id: clientId, result: { content } });
            }
          } catch (error) {
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                error: {
                  code: -32000,
                  message: error instanceof Error ? error.message : String(error),
                },
              });
            }
          }
          return;
        }

        if (guestMode && toolName === "browser_network_requests") {
          try {
            const listed = await desktopGuestNetwork(root, browserScope);
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                result: {
                  content: [
                    {
                      type: "text",
                      text:
                        typeof listed.text === "string" && listed.text
                          ? listed.text
                          : "### Result\n(no network requests since last navigation)\n",
                    },
                  ],
                },
              });
            }
          } catch (error) {
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                error: {
                  code: -32000,
                  message: error instanceof Error ? error.message : String(error),
                },
              });
            }
          }
          return;
        }

        if (guestMode && toolName === "browser_console_messages") {
          const args =
            toUpstream.params.arguments && typeof toUpstream.params.arguments === "object"
              ? toUpstream.params.arguments
              : {};
          try {
            const listed = await desktopGuestConsole(
              root,
              { onlyErrors: args.onlyErrors === true },
              browserScope,
            );
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                result: {
                  content: [
                    {
                      type: "text",
                      text:
                        typeof listed.text === "string" && listed.text
                          ? listed.text
                          : "### Result\n(no console messages since last navigation)\n",
                    },
                  ],
                },
              });
            }
          } catch (error) {
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                error: {
                  code: -32000,
                  message: error instanceof Error ? error.message : String(error),
                },
              });
            }
          }
          return;
        }

        if (guestMode && toolName === "browser_tabs") {
          const args =
            toUpstream.params.arguments && typeof toUpstream.params.arguments === "object"
              ? toUpstream.params.arguments
              : {};
          try {
            if (!root) throw new Error("AGENTUP_BROWSER_USER_DATA_ROOT required");
            const action = typeof args.action === "string" ? args.action : "list";
            // 群成员门：share=整群共用一页；private=回到本人 groupId:agentId
            if (action === "share" || action === "private") {
              const scopeRef = opts && opts.scopeRef;
              const privateDefault = normalizeBrowserScope(
                scopeRef && scopeRef.privateDefault
                  ? scopeRef.privateDefault
                  : process.env.AGENTUP_BROWSER_SCOPE,
              );
              const next =
                action === "share"
                  ? sharedBrowserScopeOf(privateDefault || browserScope)
                  : privateDefault || browserScope;
              if (scopeRef && typeof scopeRef === "object") {
                scopeRef.current = next;
              }
              // ensure 目标 scope 主 Tab；snapshot 带 focus 打开侧栏（勿 navigate blank 抹页）
              const listed = await desktopGuestTabs(root, { action: "list" }, next);
              try {
                await desktopGuestSnapshot(root, next);
              } catch {
                /* 空页亦可 */
              }
              if (clientId != null) {
                reply({
                  jsonrpc: "2.0",
                  id: clientId,
                  result: {
                    content: [
                      {
                        type: "text",
                        text:
                          `### Result\n` +
                          `Browser scope → ${action} (scope=${next || "(default)"})\n` +
                          `Subsequent mcp__browser__* tools use this scope until you switch again.\n` +
                          (typeof listed.text === "string" && listed.text
                            ? `\n${listed.text}`
                            : ""),
                      },
                    ],
                  },
                });
              }
              return;
            }
            const liveScope = resolveClientBrowserScope(
              opts && opts.scopeRef,
              browserScope,
            );
            const tabs = await desktopGuestTabs(root, args, liveScope);
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                result: {
                  content: [
                    {
                      type: "text",
                      text:
                        typeof tabs.text === "string" && tabs.text
                          ? tabs.text
                          : "### Result\nOK\n",
                    },
                  ],
                },
              });
            }
          } catch (error) {
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                error: {
                  code: -32000,
                  message: error instanceof Error ? error.message : String(error),
                },
              });
            }
          }
          return;
        }

        // click/hover/type/fill/select/drag/fill_form/press_key：宿主 ref，不经 PW
        if (
          guestMode &&
          (toolName === "browser_click" ||
            toolName === "browser_hover" ||
            toolName === "browser_type" ||
            toolName === "browser_fill" ||
            toolName === "browser_select_option" ||
            toolName === "browser_drag" ||
            toolName === "browser_fill_form" ||
            toolName === "browser_press_key")
        ) {
          const args =
            toUpstream.params.arguments && typeof toUpstream.params.arguments === "object"
              ? toUpstream.params.arguments
              : {};
          try {
            /** @type {Record<string, unknown>} */
            let actBody;
            if (toolName === "browser_press_key") {
              const key = typeof args.key === "string" ? args.key : "";
              if (!key) throw new Error("browser_press_key requires key");
              actBody = { op: "press", key };
            } else if (toolName === "browser_fill_form") {
              const fields = Array.isArray(args.fields) ? args.fields : [];
              if (!fields.length) throw new Error("browser_fill_form requires fields");
              actBody = { op: "fill_form", fields };
            } else if (toolName === "browser_drag") {
              const ref = typeof args.startRef === "string" ? args.startRef : "";
              const endRef = typeof args.endRef === "string" ? args.endRef : "";
              if (!ref || !endRef) {
                throw new Error("browser_drag requires startRef and endRef");
              }
              actBody = { op: "drag", ref, endRef };
            } else if (toolName === "browser_select_option") {
              const ref = typeof args.ref === "string" ? args.ref : "";
              if (!ref) throw new Error("browser_select_option requires ref");
              const values = Array.isArray(args.values)
                ? args.values.map((v) => String(v))
                : [];
              actBody = { op: "select", ref, values };
            } else {
              const ref = typeof args.ref === "string" ? args.ref : "";
              if (!ref) {
                throw new Error(`${toolName} requires ref from guest browser_snapshot`);
              }
              const op =
                toolName === "browser_click"
                  ? "click"
                  : toolName === "browser_hover"
                    ? "hover"
                    : toolName === "browser_fill"
                      ? "fill"
                      : "type";
              actBody = {
                op,
                ref,
                text: typeof args.text === "string" ? args.text : undefined,
                submit: args.submit === true,
              };
            }
            const acted = await desktopGuestAct(root, actBody, browserScope);
            const follow = await guestFollowSnapshotText(root, browserScope);
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                result: {
                  content: [
                    {
                      type: "text",
                      text:
                        `### Result\n` +
                        `OK guest ${String(actBody.op)}` +
                        (acted.url ? ` @ ${acted.url}` : "") +
                        `\n` +
                        follow,
                    },
                  ],
                },
              });
            }
          } catch (error) {
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                error: {
                  code: -32000,
                  message: error instanceof Error ? error.message : String(error),
                },
              });
            }
          }
          return;
        }
      }

      // 系统窗路径：PW 真鼠标会被剧场遮罩挡住，动作前后短暂抬起
      const liftRoot = (process.env.AGENTUP_BROWSER_USER_DATA_ROOT || "").trim();
      const liftLegacy = process.env.AGENTUP_BROWSER_LEGACY_SYSTEM === "1";
      const liftChoice = liftRoot ? readEngineChoice(liftRoot) : null;
      const systemMode = Boolean(liftRoot && (liftLegacy || liftChoice === "system"));
      const liftCapture =
        systemMode &&
        toUpstream &&
        toUpstream.method === "tools/call" &&
        toUpstream.params &&
        typeof toUpstream.params.name === "string" &&
        SYSTEM_CAPTURE_LIFT_TOOLS.has(toUpstream.params.name);

      if (
        toUpstream &&
        toUpstream.method === "tools/call" &&
        toUpstream.params &&
        typeof toUpstream.params.name === "string" &&
        ACTION_TOOLS.has(toUpstream.params.name)
      ) {
        let preShot = null;
        try {
          // 系统窗：先抬起遮罩，再 hover/截图/动作（否则 PW 点在 overlay 上）
          if (liftCapture) await setTheaterCapture(false);
          if (HOVER_BEFORE_SHOT.has(toUpstream.params.name)) {
            // hover 瞬移坐标；页内剧场指针会对大位移做 ~320ms glide，这里等滑完再截图
            await requestHoverForShot(toUpstream.params.arguments);
            await sleep(340);
          }
          preShot = await requestScreenshot();
        } catch {
          preShot = null;
        }
        pending.set(upstreamId, {
          kind: "action",
          originalId: clientId,
          name: toUpstream.params.name,
          preShot,
          reply,
          restoreCapture: liftCapture,
        });
      } else if (upstreamId != null) {
        if (liftCapture) {
          try {
            await setTheaterCapture(false);
          } catch {
            /* ignore */
          }
        }
        pending.set(upstreamId, {
          kind: "pass",
          reply: (msg) => reply({ ...msg, id: clientId }),
          restoreCapture: liftCapture,
        });
      }

      if (!child?.stdin) {
        if (clientId != null) {
          reply({
            jsonrpc: "2.0",
            id: clientId,
            error: { code: -32000, message: "Browser MCP upstream unavailable" },
          });
        }
        return;
      }
      writeMessage(child.stdin, toUpstream);
    };

    const done = upstreamChain.then(run, run);
    upstreamChain = done.catch(() => undefined);
    await done;
  }

  function markShuttingDown() {
    shuttingDown = true;
  }

  function killUpstream(signal = "SIGTERM") {
    try {
      child?.stdin?.end();
    } catch {
      // ignore
    }
    try {
      child?.kill(signal);
    } catch {
      // ignore
    }
  }

  return {
    handleClientMessage,
    spawnUpstream,
    markShuttingDown,
    killUpstream,
    get child() {
      return child;
    },
  };
}
