/**
 * 独占一份 open-computer-use 上游：握手、重连、默认不打断编排。
 *
 * 实验结论（2026-11-28 直测 OCU 1.1.3 + 个人微信 macOS）：
 * - OCU 默认 press_key（不指定 key_method）在目标 App 已是前台时能进微信搜索框；sky_key 不行。
 * - type_text 在微信搜索框上诚实失败（不在 AX 树里）；改为 UTF-8 剪贴板，再 cmd+a、cmd+v（先清空再贴，避免接到残留关键字后面）。
 * - 搜索框有字但左侧仍是最近会话是正常的；Return 才打开命中会话。不要在这一步当成失败。
 * - `open -b/-a` 激活前台不需要 Accessibility。
 *
 * Host 职责：
 * - 非 WeChat：坐标/键盘默认升 sky_click / sky_key（后台不打断）；禁 global（无接管）。
 * - WeChat 键盘：未接管 → 结构化失败（禁止后台 sky_key 假成功）；已接管 → `open` 激活前台 → OCU 默认按键。打字是 UTF-8 剪贴板后 cmd+a、cmd+v。
 * - 默认禁止 agent_display（藏窗）；连接结束 restore。
 */
import { spawn } from "node:child_process";
import process from "node:process";

import {
  isToolError,
  mergeScreenshot,
  parseMessages,
  toolErrorResult,
  writeMessage,
} from "./ndjson.mjs";
import {
  activateApp,
  restoreFrontmost,
  setClipboard,
  takeoverFlagEnabled,
} from "./desktop-focus.mjs";

/** 会改桌面状态的写工具（须可操作会话）。 */
const WRITE_TOOLS = new Set([
  "click",
  "sky_click",
  "type_text",
  "sky_key",
  "press_key",
  "drag",
  "scroll",
  "set_value",
  "perform_secondary_action",
]);

/** 观察类：list_apps / 纯 get_app_state 不强制 park（get_app_state 自带 placement 时除外）。 */
const OBSERVE_TOOLS = new Set(["list_apps", "get_app_state"]);

const CODE_TAKEOVER_REQUIRED = "computer.takeover_required";
const CODE_FAKE_SEARCH = "computer.wechat_search_unverified";
const CODE_PRIVATE_DISPLAY_BLOCKED = "computer.private_display_blocked";

/**
 * @typedef {{
 *   kind: 'pass' | 'action' | 'screenshot' | 'rehandshake' | 'internal',
 *   reply?: (msg: any) => void,
 *   originalId?: number|string,
 *   name?: string,
 *   preShot?: any,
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

  /** @type {Map<string, { parked: boolean, previousFrontmost: string }>} */
  const appSessions = new Map();

  function takeoverEnabled() {
    return takeoverFlagEnabled(process.env.AGENTUP_COMPUTER_USER_DATA_ROOT || "");
  }

  function appKey(app) {
    return typeof app === "string" && app.trim() ? app.trim() : "";
  }

  function isWeChatApp(app) {
    const a = appKey(app).toLowerCase();
    if (!a) return false;
    return (
      a.includes("wechat") ||
      a.includes("weixin") ||
      a.includes("微信") ||
      a === "com.tencent.xinwechat"
    );
  }

  function sessionOf(app) {
    const key = appKey(app);
    if (!key) return null;
    let s = appSessions.get(key);
    if (!s) {
      // previousFrontmost：接管前记录的前台 App，restore 时交还焦点
      s = {
        parked: false,
        previousFrontmost: "",
      };
      appSessions.set(key, s);
    }
    return s;
  }

  function isRaiseAction(name, args) {
    if (name !== "perform_secondary_action") return false;
    const action = String(args?.action ?? args?.secondary_action ?? "").toLowerCase();
    return action === "raise";
  }

  function wantsGlobal(args) {
    const method = String(args?.click_method ?? args?.method ?? "").toLowerCase();
    return method === "global";
  }

  function failPending(reason) {
    for (const [id, waiter] of waitingScreenshot) {
      waitingScreenshot.delete(id);
      waiter.resolve(null);
    }
    for (const [id, meta] of pending) {
      pending.delete(id);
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
      console.error("computer mcp upstream failed", error);
      if (!everReady && mode === "standalone") {
        process.exit(1);
      }
      child = null;
      failPending(
        `Computer MCP upstream error: ${error instanceof Error ? error.message : String(error)}`,
      );
    });

    next.on("exit", (code, signal) => {
      if (generation !== childGeneration) return;
      child = null;
      fromChild = Buffer.alloc(0);
      // 上游死了：park 态失效
      for (const s of appSessions.values()) s.parked = false;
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
        `computer mcp upstream exited (code=${code ?? "null"} signal=${signal ?? "null"}); will relaunch on next request`,
      );
      if (handshake) handshake.result = null;
      everReady = false;
      upstreamInitialized = false;
      failPending("Computer Use upstream exited; AgentUp will relaunch on the next tool call.");
    });

    next.stdout.on("data", onChildData);
  }

  function spawnUpstream() {
    const next = spawn(upstreamCommand, upstreamArgs, {
      stdio: ["pipe", "pipe", "inherit"],
      env: process.env,
      windowsHide: process.platform === "win32" && process.env.AGENTUP_HIDDEN_CONSOLE !== "1",
    });
    attachChild(next);
    return next;
  }

  function rehandshakeWithUpstream() {
    if (!handshake?.initializeRequest || !child) {
      return Promise.resolve();
    }
    const request = handshake.initializeRequest;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(request.id);
        reject(new Error("Computer MCP rehandshake timed out"));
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
    if (child && !child.killed) return;
    if (starting) {
      await starting;
      return;
    }
    starting = (async () => {
      spawnUpstream();
      if (handshake?.initializeRequest) {
        await rehandshakeWithUpstream();
      }
    })().finally(() => {
      starting = null;
    });
    await starting;
  }

  function callUpstreamTool(name, args, timeoutMs = 15000) {
    const id = nextBridgeId++;
    return new Promise((resolve, reject) => {
      if (!child?.stdin) {
        reject(new Error("Computer MCP upstream unavailable"));
        return;
      }
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Computer MCP internal ${name} timed out`));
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

  /**
   * 默认不自动 park。
   * agent_display 会把窗挪到用户看不见的私有屏——用户就点不开微信（prod 已踩）。
   * Codex 式「不打断」靠 sky_click/sky_key（可不抢前台、不挪真鼠标），不必藏窗。
   * 仅当 AGENTUP_COMPUTER_AUTO_PARK=1，或调用方显式 window_placement=agent_display 时才 park。
   */
  function autoParkEnabled() {
    return process.env.AGENTUP_COMPUTER_AUTO_PARK === "1";
  }

  async function ensureParked(app) {
    if (!autoParkEnabled()) return;
    const key = appKey(app);
    if (!key) return;
    const s = sessionOf(key);
    if (!s || s.parked) return;
    try {
      await callUpstreamTool("get_app_state", {
        app: key,
        window_placement: "agent_display",
        include_ax: false,
      });
      s.parked = true;
    } catch (error) {
      console.error(
        `computer theater park failed for ${key}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async function restoreApp(app) {
    const key = appKey(app);
    if (!key) return;
    const s = sessionOf(key);
    if (!s?.parked) return;
    try {
      await callUpstreamTool("get_app_state", {
        app: key,
        window_placement: "restore",
        include_ax: false,
      });
    } catch (error) {
      console.error(
        `computer theater restore failed for ${key}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      s.parked = false;
    }
  }

  async function restoreAllParked() {
    const apps = [...appSessions.entries()].filter(([, s]) => s.parked).map(([a]) => a);
    for (const app of apps) {
      await restoreApp(app);
    }
  }

  /**
   * 改写写操作参数：升 sky_*、禁 global（无接管时）。
   * 非 WeChat 走原 sky_* 默认；WeChat 键盘由编排段单独处理（见下）。
   * @returns {{ ok: true, name: string, args: Record<string, unknown> } | { ok: false, error: ReturnType<typeof toolErrorResult> }}
   */
  function rewriteWriteCall(name, rawArgs) {
    const args =
      rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
        ? { ...rawArgs }
        : {};
    const takeover = takeoverEnabled();

    if (isRaiseAction(name, args) && !takeover) {
      return {
        ok: false,
        error: toolErrorResult(
          CODE_TAKEOVER_REQUIRED,
          "默认 Computer Use 不抢前台。请先开启「接管模式」（capability:computer-use-takeover）后再 Raise。",
          "Default Computer Use stays in the background. Enable takeover mode before Raise.",
        ),
      };
    }

    if (wantsGlobal(args) && !takeover) {
      return {
        ok: false,
        error: toolErrorResult(
          CODE_TAKEOVER_REQUIRED,
          "禁止 click_method:global（会移动真鼠标）。未开接管时请用 sky_click；或开启接管模式。",
          "click_method:global is blocked (moves the real pointer). Use sky_click, or enable takeover.",
        ),
      };
    }

    // OCU 没有独立 sky_click / sky_key 工具名；方法写在 click_method / key_method 上。
    // 误把工具名改成 sky_* 会得到 unsupportedTool("sky_click")（prod 已踩）。
    let toolName = name;
    if (name === "sky_click") {
      toolName = "click";
      if (!args.click_method) args.click_method = "sky_click";
    } else if (name === "sky_key") {
      // 无法区分 type_text vs press_key；有 text 当打字，否则按键
      toolName = typeof args.text === "string" ? "type_text" : "press_key";
      if (!args.key_method) args.key_method = "sky_key";
    }

    // macOS：缺省 / auto → 升 sky_* 参数（已显式合法 method 则保留）
    if (process.platform === "darwin" || process.env.AGENTUP_COMPUTER_FORCE_SKY === "1") {
      if (toolName === "click") {
        const method = String(args.click_method ?? args.method ?? "").toLowerCase();
        if (!method || method === "auto") args.click_method = "sky_click";
      }
      if (toolName === "type_text" || toolName === "press_key") {
        const method = String(args.key_method ?? args.input_method ?? args.method ?? "").toLowerCase();
        if (!method || method === "auto") args.key_method = "sky_key";
      }
    }

    return { ok: true, name: toolName, args };
  }

  function fakeSearchFailure(app) {
    return toolErrorResult(
      CODE_FAKE_SEARCH,
      `后台无法激活「${app}」全局搜索（sky_key 对微信假成功，prod 已踩）。请开启「接管模式」；开启后 Host 会用 open 把微信拉到前台，再按 cmd+f（Win: ctrl+f）走 OCU 默认按键搜人。`,
      `Background mode cannot activate search in ${app} (sky_key fakes success). Enable takeover; Host will open WeChat to the foreground, then cmd/ctrl+f via OCU default key.`,
    );
  }

  function privateDisplayBlocked(app) {
    return toolErrorResult(
      CODE_PRIVATE_DISPLAY_BLOCKED,
      `已禁止把「${app || "目标应用"}」挪到私有屏（agent_display）——用户前台会点不开窗口。默认留在真实桌面，用 sky_click/sky_key；搜人/搜群请开接管后 Raise。`,
      `Moving windows to agent_display is blocked (users cannot click them). Stay on the real desktop with sky_*; for WeChat search, enable takeover and Raise.`,
    );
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

      // action
      let result = message.result;
      if (!isToolError(result) && meta.preShot) {
        result = mergeScreenshot(result, meta.preShot);
      }

      if (message?.error) {
        meta.reply?.({ ...message, id: meta.originalId });
        return;
      }
      meta.reply?.({ ...message, id: meta.originalId, result });
    }
  }

  /**
   * @param {any} message
   * @param {(msg: any) => void} reply
   */
  async function handleClientMessage(message, reply) {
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
            reject(new Error("Computer MCP upstream unavailable"));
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

      // tools/call 编排
      if (
        message?.method === "tools/call" &&
        message.params &&
        typeof message.params.name === "string"
      ) {
        const rawName = message.params.name;
        const rawArgs =
          message.params.arguments && typeof message.params.arguments === "object"
            ? message.params.arguments
            : {};
        const app = appKey(rawArgs.app);

        // get_app_state：默认禁止 agent_display（Agent 自调会把微信藏掉）；restore 清标记
        if (rawName === "get_app_state") {
          const placement = String(rawArgs.window_placement || "");
          if (placement === "agent_display" && !autoParkEnabled()) {
            // 若已 park 过，顺带 restore，避免窗卡在私有屏
            if (app) {
              const s = sessionOf(app);
              if (s?.parked) {
                try {
                  await restoreApp(app);
                } catch {
                  // ignore
                }
              }
            }
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                result: privateDisplayBlocked(app),
              });
            }
            return;
          }
          if (placement === "restore" && app) {
            const s = sessionOf(app);
            if (s) {
              s.parked = false;
              // 交还焦点给接管前的 App
              const prev = s.previousFrontmost;
              s.previousFrontmost = "";
              if (prev) void restoreFrontmost(prev);
            }
          }
        }

        if (WRITE_TOOLS.has(rawName)) {
          const rewritten = rewriteWriteCall(rawName, rawArgs);
          if (!rewritten.ok) {
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                result: rewritten.error,
              });
            }
            return;
          }

          const { name, args } = rewritten;
          const sess = app ? sessionOf(app) : null;

          // 默认不 park；仅显式开关才把窗挪到私有屏（否则用户前台点不开）
          if (app && !isRaiseAction(name, args) && autoParkEnabled()) {
            await ensureParked(app);
          }

          // —— WeChat 键盘 / Raise：实验验证后的简化路径 ——
          // OCU 默认 press_key（不指定 key_method）在微信已是前台时能进搜索框；sky_key 不行。
          // type_text 在微信搜索框上诚实失败（不在 AX 树里）；UTF-8 剪贴板后 cmd+a、cmd+v。
          // `open -b/-a` 激活前台不需要 Accessibility。
          const wechatKeyboard =
            Boolean(app) &&
            isWeChatApp(app) &&
            (name === "press_key" ||
              name === "type_text" ||
              name === "sky_key" ||
              isRaiseAction(name, args));

          if (wechatKeyboard) {
            // 未开接管：结构化失败，禁止后台 sky_key 假成功
            if (!takeoverEnabled()) {
              if (clientId != null) {
                reply({
                  jsonrpc: "2.0",
                  id: clientId,
                  result: isRaiseAction(name, args)
                    ? rewritten.error ?? fakeSearchFailure(app)
                    : fakeSearchFailure(app),
                });
              }
              return;
            }

            // 接管：open 把微信拉到前台（真实 key window）
            try {
              if (sess) sess.parked = false;
              await activateApp(app);
            } catch (error) {
              if (clientId != null) {
                reply({
                  jsonrpc: "2.0",
                  id: clientId,
                  result: toolErrorResult(
                    CODE_TAKEOVER_REQUIRED,
                    `接管前台失败（open 激活微信失败）：${error instanceof Error ? error.message : String(error)}`,
                    `Takeover foreground failed (open): ${error instanceof Error ? error.message : String(error)}`,
                  ),
                });
              }
              return;
            }

            // Raise：Host 已把微信拉到前台，OCU AX Raise 无用，直接回成功
            if (isRaiseAction(name, args)) {
              if (clientId != null) {
                reply({
                  jsonrpc: "2.0",
                  id: clientId,
                  result: {
                    content: [
                      {
                        type: "text",
                        text: `已把「${app}」激活到前台（接管模式）。`,
                      },
                    ],
                  },
                });
              }
              return;
            }

            // 键盘：转发 OCU 默认按键（剥掉 key_method，不传 sky_key）
            const fwdArgs = { ...args };
            delete fwdArgs.key_method;
            delete fwdArgs.input_method;
            if (typeof fwdArgs.method === "string") delete fwdArgs.method;

            // type_text / sky_key(带 text)：微信搜索框不在 AX 树。
            // 实测：先 cmd+a 清掉框里残留，再 cmd+v 贴上 UTF-8 剪贴板，Return 才会打开命中会话。
            if (name === "type_text" || (name === "sky_key" && typeof args.text === "string")) {
              const text = String(args.text ?? "");
              try {
                await setClipboard(text);
              } catch (error) {
                if (clientId != null) {
                  reply({
                    jsonrpc: "2.0",
                    id: clientId,
                    result: toolErrorResult(
                      CODE_TAKEOVER_REQUIRED,
                      `接管键盘失败（写剪贴板失败）：${error instanceof Error ? error.message : String(error)}`,
                      `Takeover keyboard failed (clipboard): ${error instanceof Error ? error.message : String(error)}`,
                    ),
                  });
                }
                return;
              }
              const selectArgs = { ...fwdArgs, key: "cmd+a" };
              delete selectArgs.text;
              try {
                const selected = await callUpstreamTool("press_key", selectArgs, 12000);
                if (isToolError(selected)) {
                  if (clientId != null) {
                    reply({ jsonrpc: "2.0", id: clientId, result: selected });
                  }
                  return;
                }
              } catch (error) {
                if (clientId != null) {
                  reply({
                    jsonrpc: "2.0",
                    id: clientId,
                    result: toolErrorResult(
                      CODE_TAKEOVER_REQUIRED,
                      `接管键盘失败（清空搜索框失败）：${error instanceof Error ? error.message : String(error)}`,
                      `Takeover keyboard failed (select-all): ${error instanceof Error ? error.message : String(error)}`,
                    ),
                  });
                }
                return;
              }
              fwdArgs.key = "cmd+v";
              delete fwdArgs.text;
              const upstreamId = nextBridgeId++;
              pending.set(upstreamId, {
                kind: "action",
                originalId: clientId,
                name: "press_key",
                preShot: null,
                reply,
              });
              if (!child?.stdin) {
                pending.delete(upstreamId);
                if (clientId != null) {
                  reply({
                    jsonrpc: "2.0",
                    id: clientId,
                    error: { code: -32000, message: "Computer MCP upstream unavailable" },
                  });
                }
                return;
              }
              writeMessage(child.stdin, {
                jsonrpc: "2.0",
                id: upstreamId,
                method: "tools/call",
                params: { name: "press_key", arguments: fwdArgs },
              });
              return;
            }

            // press_key / sky_key(无 text)：直接转发 OCU 默认按键
            const upstreamId = nextBridgeId++;
            pending.set(upstreamId, {
              kind: "action",
              originalId: clientId,
              name,
              preShot: null,
              reply,
            });
            if (!child?.stdin) {
              pending.delete(upstreamId);
              if (clientId != null) {
                reply({
                  jsonrpc: "2.0",
                  id: clientId,
                  error: { code: -32000, message: "Computer MCP upstream unavailable" },
                });
              }
              return;
            }
            writeMessage(child.stdin, {
              jsonrpc: "2.0",
              id: upstreamId,
              method: "tools/call",
              params: { name, arguments: fwdArgs },
            });
            return;
          }

          // —— 非 WeChat 写工具：原 sky_* 默认路径 ——
          const upstreamId = nextBridgeId++;
          let preShot = null;
          if (app) {
            try {
              preShot = await callUpstreamTool(
                "get_app_state",
                { app, include_ax: false },
                12000,
              );
            } catch {
              preShot = null;
            }
          }

          pending.set(upstreamId, {
            kind: "action",
            originalId: clientId,
            name,
            preShot,
            reply,
          });

          if (!child?.stdin) {
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                error: { code: -32000, message: "Computer MCP upstream unavailable" },
              });
            }
            return;
          }
          writeMessage(child.stdin, {
            jsonrpc: "2.0",
            id: upstreamId,
            method: "tools/call",
            params: { name, arguments: args },
          });
          return;
        }

        // 观察工具直通（仍换 id）
        if (OBSERVE_TOOLS.has(rawName) || !WRITE_TOOLS.has(rawName)) {
          const upstreamId = clientId != null ? nextBridgeId++ : null;
          const toUpstream =
            upstreamId != null ? { ...message, id: upstreamId } : message;
          if (upstreamId != null) {
            pending.set(upstreamId, {
              kind: "pass",
              reply: (msg) => reply({ ...msg, id: clientId }),
            });
          }
          if (!child?.stdin) {
            if (clientId != null) {
              reply({
                jsonrpc: "2.0",
                id: clientId,
                error: { code: -32000, message: "Computer MCP upstream unavailable" },
              });
            }
            return;
          }
          writeMessage(child.stdin, toUpstream);
          return;
        }
      }

      // 其它 JSON-RPC
      const upstreamId = clientId != null ? nextBridgeId++ : null;
      const toUpstream =
        upstreamId != null && message && typeof message === "object"
          ? { ...message, id: upstreamId }
          : message;
      if (upstreamId != null) {
        pending.set(upstreamId, {
          kind: "pass",
          reply: (msg) => reply({ ...msg, id: clientId }),
        });
      }
      if (!child?.stdin) {
        if (clientId != null) {
          reply({
            jsonrpc: "2.0",
            id: clientId,
            error: { code: -32000, message: "Computer MCP upstream unavailable" },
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
    restoreAllParked,
    get child() {
      return child;
    },
  };
}
