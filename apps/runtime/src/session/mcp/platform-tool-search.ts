import {
  createToolSearchExtension,
  type AgentSession,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";

import {
  diagnoseComputerUseInstall,
  ensureComputerUseInstalled,
  invalidateComputerUseInstall,
} from "./computer-platform.js";
import {
  diagnosePlaywrightMcpInstall,
  ensurePlaywrightMcpInstalled,
  invalidatePlaywrightMcpInstall,
} from "./playwright-platform.js";
import { getPlatformMcpUserDataRoot } from "../workspace/mcp.js";
import { pruneFeedToolResultImages } from "../history/prune-feed-images.js";

/** 平台 Browser Use / Playwright / Computer Use MCP 工具名前缀。 */
export const PLATFORM_BROWSER_MCP_PREFIX = "mcp__browser__";
export const PLATFORM_PLAYWRIGHT_MCP_PREFIX = "mcp__playwright__";
export const PLATFORM_COMPUTER_MCP_PREFIX = "mcp__computer__";

/** tool_search 装 computer 套件时的共用说明（读屏唯一源 + 禁旁路截屏）。 */
export const COMPUTER_SUITE_SCREENSHOT_BLURB =
  "platform computer suite (accessibility-first). Prefer element refs from get_app_state; screenshots are inline images in tool results — read those, never OS screencapture/crop/CGWindow. Use for native desktop apps — do not call mcp__browser__* / mcp__playwright__* for that task";

/** 带图的 computer tool_result 前缀；与 usage-prompt 对齐，每回合提醒一次。 */
export const COMPUTER_SCREENSHOT_RESULT_HINT =
  "[AgentUp] Screenshot is the inline image part of this tool result — read it here for coords/evidence; do not re-screenshot only to reconfirm. Do not search disk for PNGs; never OS screencapture / AppleScript / CGWindow / ScreenCaptureKit / custom crop (wrong coordinates; often Electron/AgentUp or blank). If unclear, call get_app_state again.";

/** 带图的 browser / playwright tool_result 前缀；证据在本条 image，勿满盘搜 PNG。 */
export const BROWSER_SCREENSHOT_RESULT_HINT =
  "[AgentUp] Screenshot is the inline image part of this tool result — read it here as evidence; do not re-screenshot only to reconfirm. Do not search disk for PNGs with find/shell; keep using mcp__browser__* for web pages — do not switch to mcp__computer__* or OS screencapture for screenshots.";
/** headed browser suite 加载文案里的截图提醒（与 BROWSER_SCREENSHOT_RESULT_HINT 对齐）。 */
export const BROWSER_SUITE_SCREENSHOT_BLURB =
  "Screenshots are inline images in tool results — read those; do not search disk for PNGs. Skip browser_console_messages unless debugging JS/network errors (easy to time out).";

const PLATFORM_PREFIXES = [
  PLATFORM_BROWSER_MCP_PREFIX,
  PLATFORM_PLAYWRIGHT_MCP_PREFIX,
  PLATFORM_COMPUTER_MCP_PREFIX,
] as const;

export type PlatformMcpPrefix = (typeof PLATFORM_PREFIXES)[number];

/** 会话内钉住的平台套件：一旦用过，跨回合保持可执行，避免关窗后 not found → 误用 playwright。 */
export type PlatformPinState = {
  pinned: Set<PlatformMcpPrefix>;
  lastSearchQuery: string;
};

export function createPlatformPinState(): PlatformPinState {
  return { pinned: new Set(), lastSearchQuery: "" };
}

/** 若是平台 browser / playwright / computer MCP 工具，返回其前缀。 */
export function platformMcpPrefix(toolName: string): PlatformMcpPrefix | undefined {
  for (const prefix of PLATFORM_PREFIXES) {
    if (toolName.startsWith(prefix)) return prefix;
  }
  return undefined;
}

/**
 * A：`tool_search`（或其它 setActive）已点到任一平台 browser/playwright 工具时，
 * 把同前缀已注册工具一次装齐，避免下回合再搜 click/type。
 */
export function expandPlatformMcpSuites(activeToolNames: string[], allToolNames: string[]): string[] {
  const prefixes = new Set<PlatformMcpPrefix>();
  for (const name of activeToolNames) {
    const prefix = platformMcpPrefix(name);
    if (prefix) prefixes.add(prefix);
  }
  if (prefixes.size === 0) return activeToolNames;
  const extra = allToolNames.filter((name) => {
    for (const prefix of prefixes) {
      if (name.startsWith(prefix)) return true;
    }
    return false;
  });
  return [...new Set([...activeToolNames, ...extra])];
}

/**
 * 外站登录态优先 browser：普通 browser 搜索不要只激活 playwright。
 * 显式 playwright / preview / headless / localhost 仍走 playwright。
 */
export function preferBrowserSuite(
  query: string,
  toolNames: string[],
  allToolNames: string[],
  pinned: ReadonlySet<PlatformMcpPrefix>,
): string[] {
  const browserAll = allToolNames.filter((name) => name.startsWith(PLATFORM_BROWSER_MCP_PREFIX));
  const playwrightAll = allToolNames.filter((name) => name.startsWith(PLATFORM_PLAYWRIGHT_MCP_PREFIX));
  const wantsPlaywright = queryWantsPlaywright(query);
  const wantsBrowser = queryWantsBrowser(query) || pinned.has(PLATFORM_BROWSER_MCP_PREFIX);
  // 明确桌面 computer：不要把 BM25 误命中的 playwright 拐成 headed browser
  const wantsComputerOnly = queryWantsComputer(query) && !wantsBrowser && !wantsPlaywright;

  // 已钉住 browser：除非本次明确要 playwright，否则丢掉 playwright、保 browser 整套
  if (
    pinned.has(PLATFORM_BROWSER_MCP_PREFIX) &&
    browserAll.length > 0 &&
    !wantsPlaywright &&
    !wantsComputerOnly
  ) {
    return [
      ...new Set([
        ...toolNames.filter((name) => !name.startsWith(PLATFORM_PLAYWRIGHT_MCP_PREFIX)),
        ...browserAll,
      ]),
    ];
  }

  // 明确只要 playwright
  if (wantsPlaywright && !wantsBrowser) {
    if (playwrightAll.length === 0) return toolNames;
    return [
      ...new Set([
        ...toolNames.filter((name) => !name.startsWith(PLATFORM_BROWSER_MCP_PREFIX)),
        ...playwrightAll,
      ]),
    ];
  }

  // 模糊 / 偏 browser：有 browser 工具时，不要只装 playwright（computer 查询除外）
  const activatingPw = toolNames.some((name) => name.startsWith(PLATFORM_PLAYWRIGHT_MCP_PREFIX));
  const activatingBr = toolNames.some((name) => name.startsWith(PLATFORM_BROWSER_MCP_PREFIX));
  if (
    browserAll.length > 0 &&
    activatingPw &&
    !activatingBr &&
    !wantsPlaywright &&
    !wantsComputerOnly
  ) {
    return [
      ...new Set([
        ...toolNames.filter((name) => !name.startsWith(PLATFORM_PLAYWRIGHT_MCP_PREFIX)),
        ...browserAll,
      ]),
    ];
  }

  // 钉住或命中 browser 时补齐整套
  if (wantsBrowser && browserAll.length > 0) {
    return [...new Set([...toolNames, ...browserAll])];
  }

  return toolNames;
}

export function queryWantsPlaywright(query: string): boolean {
  const q = query.toLowerCase();
  return (
    /\bplaywright\b/.test(q) ||
    /\bheadless\b/.test(q) ||
    /\bpreview_url\b/.test(q) ||
    /\blocalhost\b/.test(q) ||
    /\b127\.0\.0\.1\b/.test(q)
  );
}

export function queryWantsBrowser(query: string): boolean {
  const q = query.toLowerCase();
  // 裸 "browser" 或中文登录态场景；排除已明确 playwright 的由 prefer 分支处理
  return (
    /\bbrowser\b/.test(q) ||
    /browser_use/.test(q) ||
    /headed/.test(q) ||
    /登录/.test(query) ||
    /外站/.test(query)
  );
}

/** 本机桌面 / 原生 App（非网页）场景。 */
export function queryWantsComputer(query: string): boolean {
  const q = query.toLowerCase();
  return (
    /\bcomputer\b/.test(q) ||
    /computer_use/.test(q) ||
    /computer-use/.test(q) ||
    /\bdesktop\b/.test(q) ||
    /accessibility/.test(q) ||
    /桌面/.test(query) ||
    /本机应用/.test(query) ||
    /系统设置/.test(query)
  );
}

/**
 * 桌面 Computer Use：搜到或钉住时补齐 `mcp__computer__*`，不与 browser 互斥。
 */
export function preferComputerSuite(
  query: string,
  toolNames: string[],
  allToolNames: string[],
  pinned: ReadonlySet<PlatformMcpPrefix>,
): string[] {
  const computerAll = allToolNames.filter((name) => name.startsWith(PLATFORM_COMPUTER_MCP_PREFIX));
  if (computerAll.length === 0) return toolNames;
  const wants =
    queryWantsComputer(query) ||
    pinned.has(PLATFORM_COMPUTER_MCP_PREFIX) ||
    toolNames.some((name) => name.startsWith(PLATFORM_COMPUTER_MCP_PREFIX));
  if (!wants) return toolNames;
  return [...new Set([...toolNames, ...computerAll])];
}

type NamedTool = { name: string };

/**
 * pin = 执行权：loop `context.tools` = 声明集 ∪（callables 中前缀已钉住的平台工具）。
 * 未 pin 的 deferred（如只搜了 browser 时的 computer）不得并入，避免盲暴露整表。
 * 消掉「tabs 在 active、navigate 只在 registry」的不对称——不依赖 active 是否碰巧含某个名字。
 */
export function resolvePinnedPlatformLoopTools<T extends NamedTool>(
  declared: readonly T[],
  callables: readonly T[],
  pinned: ReadonlySet<PlatformMcpPrefix>,
): T[] {
  const byName = new Map<string, T>();
  for (const tool of declared) byName.set(tool.name, tool);
  if (pinned.size === 0) return [...byName.values()];
  for (const tool of callables) {
    const prefix = platformMcpPrefix(tool.name);
    if (!prefix || !pinned.has(prefix)) continue;
    if (byName.has(tool.name)) continue;
    byName.set(tool.name, tool);
  }
  return [...byName.values()];
}

/**
 * @deprecated 请用 `resolvePinnedPlatformLoopTools`（必须带 pin）。
 * 无 pin 时不再盲并全部 deferred，只回声明集。
 */
export function mergePlatformDeferredCallables<T extends NamedTool>(
  declared: readonly T[],
  callables: readonly T[],
  pinned: ReadonlySet<PlatformMcpPrefix> = new Set(),
): T[] {
  return resolvePinnedPlatformLoopTools(declared, callables, pinned);
}

/** 把已钉住的平台套件写回 active，避免下回合 toolsRemoved 后 not found。 */
export function ensurePinnedPlatformSuites(session: AgentSession, pinned: ReadonlySet<PlatformMcpPrefix>): void {
  if (pinned.size === 0) return;
  const active = session.getActiveToolNames();
  const all = session.getAllTools().map((tool) => tool.name);
  const extra: string[] = [];
  for (const prefix of pinned) {
    for (const name of all) {
      if (name.startsWith(prefix)) extra.push(name);
    }
  }
  if (extra.length === 0) return;
  const next = [...new Set([...active, ...extra])];
  if (sameNameSet(active, next)) return;
  session.setActiveToolsByName(next);
}

/**
 * 替换股票 `createToolSearchExtension`：挂钩 `setActiveTools`，
 * 命中平台 browser/playwright 时展开整套，并优先 browser（防误用无登录态 playwright）。
 * 同步改写 tool_search 返回文案——否则模型仍按 BM25 文案去调 playwright，有窗永远不会 execute。
 *
 * 执行权在 pin：`installDeferredPlatformToolRescue` 于 snapshot / prepareRequest /
 * prepareNextTurn 把已钉住套件并进 loop tools。改写 not-found 文案不是成功路径。
 */
export function createPlatformToolSearchExtension(state: PlatformPinState = createPlatformPinState()): ExtensionFactory {
  const stock = createToolSearchExtension();
  return (pi) => {
    // 回合开始前：若已钉住平台套件，等 deferred MCP 注册完再激活（Pi 默认只等 direct）
    pi.on("before_agent_start", async () => {
      if (state.pinned.size === 0) return;
      await waitForPinnedPlatformTools(pi, state, 15_000);
      activatePinnedOnHost(pi, state);
    });

    // 记下 tool_search 的 query；平台工具点名时提前钉住并激活整套（本回合可能已冻结，仍利下一次）
    pi.on("tool_call", (event) => {
      if (event.toolName === "tool_search") {
        const query = (event.input as { query?: unknown } | undefined)?.query;
        state.lastSearchQuery = typeof query === "string" ? query : "";
        return;
      }
      const prefix = platformMcpPrefix(event.toolName);
      if (!prefix) return;
      state.pinned.add(prefix);
      const all = pi.getAllTools().map((tool) => tool.name);
      if (!all.some((name) => name.startsWith(prefix))) return;
      let next = expandPlatformMcpSuites([...pi.getActiveTools(), event.toolName], all);
      next = preferBrowserSuite(state.lastSearchQuery, next, all, state.pinned);
      next = preferComputerSuite(state.lastSearchQuery, next, all, state.pinned);
      pi.setActiveTools(next);
    });

    const setActive = pi.setActiveTools.bind(pi);
    pi.setActiveTools = (toolNames: string[]) => {
      const all = pi.getAllTools().map((tool) => tool.name);
      let next = expandPlatformMcpSuites(toolNames, all);
      next = preferBrowserSuite(state.lastSearchQuery, next, all, state.pinned);
      // computer 与 browser/playwright 不互斥；搜到或已钉住时补齐整套
      next = preferComputerSuite(state.lastSearchQuery, next, all, state.pinned);
      for (const name of next) {
        const prefix = platformMcpPrefix(name);
        if (prefix) state.pinned.add(prefix);
      }
      setActive(next);
    };

    pi.on("tool_result", (event) => {
      // 注意：immediate「not found」不会进到这里；此分支只覆盖真执行后的错误 / tool_search 文案 / computer 读屏提醒
      if (event.isError) {
        const healed = rewritePlatformToolNotFound(event, pi, state);
        if (healed) return healed;
      }
      if (event.toolName === "tool_search" && !event.isError) {
        return rewriteToolSearchResult(event, pi, state);
      }
      // 带图的 computer / browser 结果：前缀提醒「只认本条 inline image」，阻断满盘搜 PNG / OS 截屏旁路
      const hinted =
        prefixComputerScreenshotHint(event) ?? prefixBrowserScreenshotHint(event);
      if (!hinted) return;
      // 与 Pi ToolResultEventResult.content 对齐（保留原 image 部件）
      return { content: hinted.content as typeof event.content, details: hinted.details };
    });

    if (typeof stock === "function") stock(pi);
  };
}

type PlatformToolHost = {
  getAllTools: () => Array<{ name: string; description?: string }>;
  getActiveTools: () => string[];
  setActiveTools: (toolNames: string[]) => void;
};

/** 已钉住的前缀是否都已出现在 registry（MCP 已连上并 registerTools）。 */
export function pinnedPlatformToolsReady(
  allToolNames: readonly string[],
  pinned: ReadonlySet<PlatformMcpPrefix>,
): boolean {
  if (pinned.size === 0) return true;
  for (const prefix of pinned) {
    if (!allToolNames.some((name) => name.startsWith(prefix))) return false;
  }
  return true;
}

/**
 * deferred MCP 在 session_start 后台连，首 prompt 默认不等。
 * 已钉住 browser/computer 时轮询 registry，避免历史点名 → immediate not found。
 */
export async function waitForPinnedPlatformTools(
  pi: Pick<PlatformToolHost, "getAllTools">,
  state: PlatformPinState,
  timeoutMs = 15_000,
): Promise<boolean> {
  if (state.pinned.size === 0) return true;
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (true) {
    const all = pi.getAllTools().map((tool) => tool.name);
    if (pinnedPlatformToolsReady(all, state.pinned)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function activatePinnedOnHost(pi: PlatformToolHost, state: PlatformPinState): void {
  if (state.pinned.size === 0) return;
  const all = pi.getAllTools().map((tool) => tool.name);
  if (!pinnedPlatformToolsReady(all, state.pinned)) return;
  const extra = all.filter((name) => {
    const prefix = platformMcpPrefix(name);
    return prefix !== undefined && state.pinned.has(prefix);
  });
  if (extra.length === 0) return;
  let next = expandPlatformMcpSuites([...pi.getActiveTools(), ...extra], all);
  next = preferBrowserSuite(state.lastSearchQuery, next, all, state.pinned);
  next = preferComputerSuite(state.lastSearchQuery, next, all, state.pinned);
  pi.setActiveTools(next);
}

type ToolResultContent = Array<{ type: string; text?: string } | Record<string, unknown>>;

type ToolSearchResultEvent = {
  content: ToolResultContent;
  details?: unknown;
};

type ToolSearchHost = {
  getAllTools: () => Array<{ name: string; description?: string }>;
  getActiveTools: () => string[];
  /** not-found 自愈写回 active；纯文案改写可不提供 */
  setActiveTools?: (toolNames: string[]) => void;
};

/** 从错误正文解析 `Error: Tool mcp__browser__… not found`（可带引号）。 */
export function parsePlatformToolNotFound(text: string): string | undefined {
  const match = /Tool\s+'?(mcp__(?:browser|playwright|computer)__[\w.-]+)'?\s+not found/i.exec(text);
  return match?.[1];
}

function toolResultText(content: ToolResultContent): string {
  return content
    .map((part) => (typeof part === "object" && part && "text" in part && typeof part.text === "string" ? part.text : ""))
    .filter(Boolean)
    .join("\n");
}

type PlatformNotFoundEvent = {
  toolName: string;
  isError?: boolean;
  content: ToolResultContent;
  /** 真 MCP 结果会带 server/tool；有则禁止改写成 active-set heal */
  details?: unknown;
};

/**
 * 仅改写 Pi 精确文案 `Tool mcp__… not found`（声明/loop 未挂上）。
 * - 已有 `details.server` → 真 MCP 执行错误，原样保留（勿把 guest/上游 not found 盖成 heal）。
 * - 已在 active → 同样视为执行层问题，不改写。
 * - registry 已有且未 active → pin + 写回 active，下一 LLM 轮靠 prepare* 并进 loop。
 * - 尚未注册 → 引导 tool_search；禁拐 playwright。
 */
export function rewritePlatformToolNotFound(
  event: PlatformNotFoundEvent,
  pi: ToolSearchHost,
  state: PlatformPinState,
): { content: Array<{ type: "text"; text: string }>; details: { healed: boolean; loaded: string[] } } | undefined {
  if (!event.isError) return undefined;
  // 真 MCP 已执行：绝不能盖掉真实错误（线上曾把 execute 失败误判成 active-set 死循环）
  const rawDetails = event.details;
  if (rawDetails && typeof rawDetails === "object" && "server" in rawDetails && (rawDetails as { server?: unknown }).server) {
    return undefined;
  }
  const body = toolResultText(event.content);
  // 只认 Pi prepareToolCall 精确句式；禁止 /not found/i 误伤 Element/Method not found
  const missing = parsePlatformToolNotFound(body);
  if (!missing) return undefined;
  const prefix = platformMcpPrefix(missing);
  if (!prefix) return undefined;

  state.pinned.add(prefix);
  const active = pi.getActiveTools();
  // 已在 active：loop 缺工具不是根因，保留原错误给模型
  if (active.includes(missing)) return undefined;

  const all = pi.getAllTools().map((tool) => tool.name);
  const suite = all.filter((name) => name.startsWith(prefix));

  if (suite.length > 0) {
    const next = expandPlatformMcpSuites([...active, missing], all);
    pi.setActiveTools?.(next);
    const label =
      prefix === PLATFORM_BROWSER_MCP_PREFIX
        ? "headed Browser Use"
        : prefix === PLATFORM_COMPUTER_MCP_PREFIX
          ? "Computer Use"
          : "Playwright";
    return {
      content: [
        {
          type: "text",
          text:
            `Tool \`${missing}\` was missing from the loop tool set; the platform ${label} suite is now pinned (${suite.length} tools). ` +
            `Retry the SAME tool on the next model turn — prepareRequest/prepareNextTurn merge pinned suites into executable tools. ` +
            `Do NOT call tool_search again and do NOT switch to mcp__playwright__* for logged-in sites.`,
        },
      ],
      details: { healed: true, loaded: suite },
    };
  }

  return {
    content: [
      {
        type: "text",
        text:
          `Tool \`${missing}\` is not registered yet (platform MCP may still be connecting). ` +
          `Call tool_search once with query \`${prefix === PLATFORM_COMPUTER_MCP_PREFIX ? "computer" : "browser"}\`, then retry the SAME tool on the next model turn. ` +
          `Do NOT use mcp__playwright__* for logged-in sites — headless has no that login.`,
      },
    ],
    details: { healed: false, loaded: [] },
  };
}

/** 把 tool_search 结果改成真实应使用的平台套件（computer / headed browser 分流）。 */
export function rewriteToolSearchResult(
  event: ToolSearchResultEvent,
  pi: ToolSearchHost,
  state: PlatformPinState,
): { content: Array<{ type: "text"; text: string }>; details: { loaded: string[] } } | undefined {
  const allInfos = pi.getAllTools();
  const allNames = allInfos.map((tool) => tool.name);
  const browserAll = allNames.filter((name) => name.startsWith(PLATFORM_BROWSER_MCP_PREFIX));
  const computerAll = allNames.filter((name) => name.startsWith(PLATFORM_COMPUTER_MCP_PREFIX));
  const details = (event.details ?? {}) as { loaded?: string[] };
  const loaded = Array.isArray(details.loaded) ? details.loaded : [];
  const query = state.lastSearchQuery;
  const wantsPw = queryWantsPlaywright(query);
  const wantsBr = queryWantsBrowser(query) || state.pinned.has(PLATFORM_BROWSER_MCP_PREFIX);
  const wantsComputer = queryWantsComputer(query) || state.pinned.has(PLATFORM_COMPUTER_MCP_PREFIX);
  const loadedPw = loaded.some((name) => name.startsWith(PLATFORM_PLAYWRIGHT_MCP_PREFIX));
  const loadedBr = loaded.some((name) => name.startsWith(PLATFORM_BROWSER_MCP_PREFIX));
  const loadedComputer = loaded.some((name) => name.startsWith(PLATFORM_COMPUTER_MCP_PREFIX));

  // 桌面 computer：优先改写为 computer 套件（BM25 常误命中 playwright/browser）
  if (wantsComputer && !wantsBr && !wantsPw) {
    if (computerAll.length === 0) {
      const text = computerSuiteUnavailableMessage();
      return { content: [{ type: "text", text }], details: { loaded: [] } };
    }
    const active = new Set(pi.getActiveTools());
    const report = computerAll.filter((name) => active.has(name));
    const names = report.length > 0 ? report : computerAll;
    return {
      content: [
        {
          type: "text",
          text: formatLoadedSuite(
            names,
            allInfos,
            COMPUTER_SUITE_SCREENSHOT_BLURB,
          ),
        },
      ],
      details: { loaded: names },
    };
  }

  // 要 headed browser 但 registry 里没有：说清楚，禁止改用 playwright
  if ((wantsBr || (!wantsPw && !wantsComputer && loadedPw)) && browserAll.length === 0) {
    const text = browserSuiteUnavailableMessage();
    return {
      content: [{ type: "text", text }],
      details: { loaded: [] },
    };
  }

  // 应走 browser：改写为 browser 套件列表（即使 BM25 只命中了 playwright）
  // 注意：仅当「本次 query 只要 computer」时跳过；曾 pin computer 不得挡住搜 browser
  // （线上：搜 browser… 却因 computer pin 落到 computer 套件 / 裸 playwright 文案）
  const queryComputerOnly =
    queryWantsComputer(query) && !queryWantsBrowser(query) && !wantsPw;
  if (
    browserAll.length > 0 &&
    !wantsPw &&
    !queryComputerOnly &&
    (wantsBr || loadedPw || state.pinned.has(PLATFORM_BROWSER_MCP_PREFIX))
  ) {
    const active = new Set(pi.getActiveTools());
    const report = browserAll.filter((name) => active.has(name));
    const names = report.length > 0 ? report : browserAll;
    const text =
      `Loaded ${names.length} tool${names.length === 1 ? "" : "s"} (platform headed browser suite). ` +
      `${BROWSER_SUITE_SCREENSHOT_BLURB} Use these — do not call mcp__playwright__* for logged-in sites:\n` +
      formatToolLines(names, allInfos);
    return {
      content: [{ type: "text", text }],
      details: { loaded: names },
    };
  }

  // 已同时加载两者且未明确要 playwright：删掉文案里的 playwright，避免模型跟错
  if (loadedBr && loadedPw && !wantsPw && !wantsComputer) {
    const names = loaded.filter((name) => !name.startsWith(PLATFORM_PLAYWRIGHT_MCP_PREFIX));
    if (names.length === 0) return undefined;
    const text =
      `Loaded ${names.length} tool${names.length === 1 ? "" : "s"}. Prefer mcp__browser__* for logged-in sites. ` +
      `${BROWSER_SUITE_SCREENSHOT_BLURB}\n` +
      formatToolLines(names, allInfos);
    return {
      content: [{ type: "text", text }],
      details: { loaded: names },
    };
  }

  // computer 已加载但文案可能混了别的：钉住/命中时收成 computer 列表
  if (loadedComputer && wantsComputer && computerAll.length > 0) {
    const active = new Set(pi.getActiveTools());
    const report = computerAll.filter((name) => active.has(name));
    const names = report.length > 0 ? report : computerAll;
    return {
      content: [
        {
          type: "text",
          text: formatLoadedSuite(
            names,
            allInfos,
            COMPUTER_SUITE_SCREENSHOT_BLURB,
          ),
        },
      ],
      details: { loaded: names },
    };
  }

  return undefined;
}

type ComputerHintEvent = {
  toolName: string;
  isError?: boolean;
  content: ToolResultContent;
  details?: unknown;
};

function toolResultHasImage(content: ToolResultContent): boolean {
  return content.some(
    (part) => typeof part === "object" && part !== null && (part as { type?: string }).type === "image",
  );
}

function toolResultAlreadyHasScreenshotHint(content: ToolResultContent): boolean {
  return content.some((part) => {
    if (typeof part !== "object" || part === null) return false;
    const text = (part as { type?: string; text?: string }).text;
    return (
      (part as { type?: string }).type === "text" &&
      typeof text === "string" &&
      text.includes("[AgentUp] Screenshot is the inline image part")
    );
  });
}

/**
 * 若 computer 工具结果含 image，在 content 前插入读屏提醒。
 * 无图 / 非 computer / 已提醒过 → undefined（不改写）。
 */
export function prefixComputerScreenshotHint(
  event: ComputerHintEvent,
): { content: ToolResultContent; details?: unknown } | undefined {
  if (event.isError) return undefined;
  if (!event.toolName.startsWith(PLATFORM_COMPUTER_MCP_PREFIX)) return undefined;
  const content = Array.isArray(event.content) ? event.content : [];
  if (!toolResultHasImage(content) || toolResultAlreadyHasScreenshotHint(content)) return undefined;
  // 前缀 text + 原 content（含 image）；调用方按 Pi 事件 content 类型断言
  return {
    content: [{ type: "text", text: COMPUTER_SCREENSHOT_RESULT_HINT }, ...content],
    details: event.details,
  };
}

/**
 * 若 browser / playwright 工具结果含 image，在 content 前插入「读本条 image、勿满盘搜」提醒。
 * 无图 / 非 browser·playwright / 已提醒过 → undefined（不改写）。
 */
export function prefixBrowserScreenshotHint(
  event: ComputerHintEvent,
): { content: ToolResultContent; details?: unknown } | undefined {
  if (event.isError) return undefined;
  const isBrowserish =
    event.toolName.startsWith(PLATFORM_BROWSER_MCP_PREFIX) ||
    event.toolName.startsWith(PLATFORM_PLAYWRIGHT_MCP_PREFIX);
  if (!isBrowserish) return undefined;
  const content = Array.isArray(event.content) ? event.content : [];
  if (!toolResultHasImage(content) || toolResultAlreadyHasScreenshotHint(content)) return undefined;
  return {
    content: [{ type: "text", text: BROWSER_SCREENSHOT_RESULT_HINT }, ...content],
    details: event.details,
  };
}

function formatToolLines(
  names: string[],
  allInfos: Array<{ name: string; description?: string }>,
): string {
  const descByName = new Map(allInfos.map((tool) => [tool.name, tool.description ?? ""] as const));
  return names
    .map((name) => {
      const desc = (descByName.get(name) ?? "").trim().split(/\r?\n/)[0] ?? "";
      return desc ? `- ${name}: ${desc}` : `- ${name}`;
    })
    .join("\n");
}

function formatLoadedSuite(
  names: string[],
  allInfos: Array<{ name: string; description?: string }>,
  blurb: string,
): string {
  return `Loaded ${names.length} tool${names.length === 1 ? "" : "s"} (${blurb}):\n${formatToolLines(names, allInfos)}`;
}

/** 同进程内坏包重装只踢一次，避免模型连搜多次打爆 npm。 */
const reinstallKicked = new Set<string>();

/** 坏包时踢一次重装（异步）；文案与「还在启动」分流，避免模型 Sleep 空转。 */
function kickPlaywrightReinstall(root: string): void {
  // Vitest：corrupt 文案单测会立刻 rm 临时目录；后台 npm 在 Win 上锁目录 EPERM。
  if (process.env.VITEST === "true") return;
  const key = `pw:${root}`;
  if (reinstallKicked.has(key)) return;
  reinstallKicked.add(key);
  void (async () => {
    invalidatePlaywrightMcpInstall(root);
    await ensurePlaywrightMcpInstalled(root);
  })().catch(() => {
    reinstallKicked.delete(key);
  });
}

function kickComputerReinstall(root: string): void {
  if (process.env.VITEST === "true") return;
  const key = `cu:${root}`;
  if (reinstallKicked.has(key)) return;
  reinstallKicked.add(key);
  void (async () => {
    invalidateComputerUseInstall(root);
    await ensureComputerUseInstalled(root);
  })().catch(() => {
    reinstallKicked.delete(key);
  });
}

function browserSuiteUnavailableMessage(): string {
  const root = getPlatformMcpUserDataRoot();
  const disk = root ? diagnosePlaywrightMcpInstall(root) : "absent";
  if (disk === "corrupt" && root) {
    kickPlaywrightReinstall(root);
    return (
      "Platform headed Browser Use (`mcp__browser__*`) install is incomplete/corrupt " +
      "(e.g. missing playwright-core zipBundle). AgentUp is reinstalling now — wait briefly, " +
      "then `tool_search` once with query `browser`. Do NOT use `mcp__playwright__*` for logged-in sites — " +
      "headless has no that login."
    );
  }
  return (
    "Platform headed Browser Use (`mcp__browser__*`) is not registered right now " +
    "(MCP may still be starting, or the headed server dropped). Do NOT use `mcp__playwright__*` " +
    "for logged-in sites — headless has no that login. Retry `tool_search` with query `browser` shortly; " +
    "once listed, call `mcp__browser__browser_navigate` (closing the window only pauses Chrome — " +
    "the next call relaunches the same profile)."
  );
}

function computerSuiteUnavailableMessage(): string {
  const root = getPlatformMcpUserDataRoot();
  const disk = root ? diagnoseComputerUseInstall(root) : "absent";
  if (disk === "corrupt" && root) {
    kickComputerReinstall(root);
    return (
      "Platform Computer Use (`mcp__computer__*`) install is incomplete/corrupt " +
      "(CLI or native binary missing). AgentUp is reinstalling now — wait briefly, " +
      "then `tool_search` once with query `computer`. Do NOT use `mcp__browser__*` / `mcp__playwright__*` " +
      "for native desktop apps; on macOS grant Accessibility + Screen Recording to Open Computer Use."
    );
  }
  return (
    "Platform Computer Use (`mcp__computer__*`) is not registered right now " +
    "(MCP may still be starting, or open-computer-use failed to launch). " +
    "Do NOT use `mcp__browser__*` / `mcp__playwright__*` for native desktop apps. " +
    "Retry `tool_search` with query `computer` shortly; on macOS grant Accessibility + Screen Recording to Open Computer Use."
  );
}

type AgentWithSnapshot = {
  createContextSnapshot: () => { messages: unknown[]; tools: NamedTool[] };
  prepareRequest?: (
    request: { context?: { messages?: unknown[]; tools?: NamedTool[] }; [key: string]: unknown },
    signal?: AbortSignal,
  ) => Promise<{ context?: { messages?: unknown[]; tools?: NamedTool[]; [key: string]: unknown }; [key: string]: unknown } | undefined>;
  prepareNextTurnWithContext?: (
    turn: { context: { messages?: unknown[]; tools?: NamedTool[]; [key: string]: unknown }; [key: string]: unknown },
    signal?: AbortSignal,
  ) => Promise<{ context?: { messages?: unknown[]; tools?: NamedTool[]; [key: string]: unknown }; [key: string]: unknown } | undefined>;
};

type SessionInternals = {
  agent?: AgentWithSnapshot;
  _getCallableTools?: () => NamedTool[];
};

/** 从 session 取 deferred callables（无则空）。 */
function sessionCallableTools(internals: SessionInternals, session: AgentSession): NamedTool[] {
  return typeof internals._getCallableTools === "function"
    ? internals._getCallableTools.call(session)
    : [];
}

/**
 * 把已 pin 的平台套件并进某次 loop context.tools（prepare* / snapshot 共用）。
 * 先从 messages 补钉，再 resolve——盖写 active.slice() 之后仍能找回 navigate。
 */
export function mergePinnedIntoLoopContext<T extends { messages?: unknown[]; tools?: NamedTool[] }>(
  context: T,
  callables: readonly NamedTool[],
  state: PlatformPinState,
): T {
  if (Array.isArray(context.messages)) seedPinsFromMessages(state, context.messages);
  const declared = Array.isArray(context.tools) ? context.tools : [];
  return {
    ...context,
    tools: resolvePinnedPlatformLoopTools(declared, callables, state.pinned),
  };
}

/**
 * 喂模型视图剥旧截图（账本不动）。prepare* / createContextSnapshot 出口共用。
 */
export function applyFeedImagePruneToContext<T extends { messages?: unknown[]; [key: string]: unknown }>(
  context: T,
): T {
  if (!Array.isArray(context.messages)) return context;
  const messages = pruneFeedToolResultImages(context.messages);
  if (messages === context.messages) return context;
  return { ...context, messages };
}
/**
 * 会话建好后挂上：pin = 执行权。
 * 在 AgentSession 自身 wrap 之后再包 snapshot / prepareRequest / prepareNextTurn，
 * 保证每次刷新 loop tools 都按 pin∪callables 合并（不被 active.slice() 盖掉）。
 * 测里若 mock 了无 agent 的 session，安静跳过。
 */
export function installDeferredPlatformToolRescue(
  session: AgentSession,
  state: PlatformPinState = createPlatformPinState(),
): () => void {
  // Pi 把 createContextSnapshot / _getCallableTools 标成 private，运行时仍可挂补丁
  const internals = session as unknown as SessionInternals;
  const agent = internals.agent;
  if (!agent || typeof agent.createContextSnapshot !== "function") return () => {};

  // 续会话：transcript 已恢复的 active 名 + 历史消息写回 pin（进程重启后内存 pin 为空）
  seedPinsFromNames(state, session.getActiveToolNames());
  try {
    seedPinsFromMessages(state, session.messages ?? []);
  } catch {
    // messages 未就绪时忽略，createContextSnapshot 还会再扫
  }
  ensurePinnedPlatformSuites(session, state.pinned);

  const originalSnapshot = agent.createContextSnapshot.bind(agent);
  agent.createContextSnapshot = () => {
    // 关窗 / 新回合前先把钉住的套件写回 active（声明集）
    ensurePinnedPlatformSuites(session, state.pinned);
    const snap = originalSnapshot();
    ensurePinnedPlatformSuites(session, state.pinned);
    // pin 工具后再剥历史截图，只改可喂视图
    return applyFeedImagePruneToContext(
      mergePinnedIntoLoopContext(snap, sessionCallableTools(internals, session), state),
    );
  };

  /** ensurePinned 后再读 agent.state.tools，避免仍用 prepare 里那份过期 active.slice()。 */
  const pinMergeContext = (context: { messages?: unknown[]; tools?: NamedTool[]; [key: string]: unknown }) => {
    ensurePinnedPlatformSuites(session, state.pinned);
    const agentState = (internals.agent as { state?: { tools?: NamedTool[] } } | undefined)?.state;
    const fresh = Array.isArray(agentState?.tools) ? agentState.tools.slice() : (context.tools ?? []);
    return applyFeedImagePruneToContext(
      mergePinnedIntoLoopContext(
        { ...context, tools: fresh },
        sessionCallableTools(internals, session),
        state,
      ),
    );
  };

  // AgentSession._installAgentRequestProjection 已用 active.slice() 写 tools；我们最后再按 pin 并入
  const previousPrepareRequest = agent.prepareRequest?.bind(agent);
  agent.prepareRequest = async (request, signal) => {
    const result = await previousPrepareRequest?.(request, signal);
    if (!result) {
      const ctx = request.context;
      if (!ctx) return result;
      return { context: pinMergeContext(ctx) };
    }
    const ctx = result.context ?? request.context;
    if (!ctx) return result;
    return {
      ...result,
      context: pinMergeContext(ctx),
    };
  };

  const previousPrepareNext = agent.prepareNextTurnWithContext?.bind(agent);
  agent.prepareNextTurnWithContext = async (turn, signal) => {
    const result = await previousPrepareNext?.(turn, signal);
    if (!result) {
      return { context: pinMergeContext(turn.context) };
    }
    const ctx = result.context ?? turn.context;
    return {
      ...result,
      context: pinMergeContext(ctx),
    };
  };

  if (typeof session.subscribe !== "function") return () => {};

  // 真跑到平台工具时钉住 + sticky 激活整套（声明集）；下一 prepare* 靠 pin 并执行集
  return session.subscribe((event) => {
    if (event.type !== "tool_execution_start") return;
    const prefix = platformMcpPrefix(event.toolName);
    if (!prefix) return;
    state.pinned.add(prefix);
    stickyActivatePlatformSuite(session, event.toolName);
  });
}

/** 从工具名列表恢复 pin（续会话 / sticky）。 */
export function seedPinsFromNames(state: PlatformPinState, names: readonly string[]): void {
  for (const name of names) {
    const prefix = platformMcpPrefix(name);
    if (prefix) state.pinned.add(prefix);
  }
}

/**
 * 从 snapshot / transcript 消息里扫平台工具名（assistant tool_use、user tool_result 旁的历史调用）。
 * 进程重启后 active 可能已被 toolsRemoved，靠历史钉住才能自愈。
 */
export function seedPinsFromMessages(state: PlatformPinState, messages: readonly unknown[]): void {
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    // Pi toolResult：工具名在消息顶层 toolName，不在 content
    const topName = (message as { toolName?: unknown; name?: unknown }).toolName ?? (message as { name?: unknown }).name;
    if (typeof topName === "string") seedPinsFromNames(state, [topName]);
    const content = (message as { content?: unknown }).content;
    if (typeof content === "string") {
      const hit = parsePlatformToolNotFound(content);
      if (hit) seedPinsFromNames(state, [hit]);
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (!part || typeof part !== "object") continue;
      const name = (part as { name?: unknown; toolName?: unknown }).name ?? (part as { toolName?: unknown }).toolName;
      if (typeof name === "string") seedPinsFromNames(state, [name]);
      const text = (part as { text?: unknown }).text;
      if (typeof text === "string") {
        const hit = parsePlatformToolNotFound(text);
        if (hit) seedPinsFromNames(state, [hit]);
      }
    }
  }
}

/** 把同前缀平台套件并进 active（下回合声明生效）。 */
export function stickyActivatePlatformSuite(session: AgentSession, toolName: string): void {
  if (!platformMcpPrefix(toolName)) return;
  const active = session.getActiveToolNames();
  const all = session.getAllTools().map((tool) => tool.name);
  const next = expandPlatformMcpSuites([...active, toolName], all);
  if (sameNameSet(active, next)) return;
  session.setActiveToolsByName(next);
}

function sameNameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((name) => set.has(name));
}
