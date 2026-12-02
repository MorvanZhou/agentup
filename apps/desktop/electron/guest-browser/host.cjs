/**
 * 互动列内嵌浏览器宿主：共享 persist:agentup-browser partition + WebContentsView 池。
 * Agent 活动 Tab 另起 loopback CDP，供 runtime mcp__browser__* 连接。
 */
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { app, session, WebContentsView } = require("electron");

const {
  clampGuestBounds,
  isIgnorableGuestLoadError,
  normalizeGuestBrowserUrl,
  shouldSkipAgentBlankNavigate,
  shouldBlockGuestKeyInput,
} = require("./url.cjs");
const {
  AGENT_TAB_ID,
  formatAgentTabsListText,
  isAgentGuestId,
  newAgentTabId,
  nextCurrentAfterClose,
  registerAgentTabId,
  removeAgentTabId,
  resolveAgentTabSelect,
  resolveWindowOpenCoalesce,
} = require("./agent-tabs.cjs");
const {
  applyGuestSessionFingerprint,
  guestFingerprintInitSource,
} = require("./guest-fingerprint.cjs");
const { startGuestBrowserCdpRelay } = require("./cdp.cjs");
const { CAPTURE_AX_SOURCE, buildActSource, buildEvaluateSource } = require("./guest-ax.cjs");

const PARTITION = "persist:agentup-browser";
const STATE_FILE = "agentup-browser-guest.json";
const HUMAN_CONTROL_FILE = "agentup-browser-human-control.json";
/** 隐藏时移出视口，避免钉在 (0,0) 被当成「跳到左侧」。 */
const HIDDEN_BOUNDS = { x: -10000, y: -10000, width: 0, height: 0 };
/** theater-init 通过 console 上报接管态 */
const HUMAN_CONTROL_LOG = /\[agentup-theater\]\s*human-control=([01])/;

/**
 * @param {{
 *   getWindow: () => import('electron').BrowserWindow | null,
 *   userDataRoot: () => string,
 *   sendToRenderer: (channel: string, payload: unknown) => void,
 *   isFileAllowed?: (filePath: string) => boolean,
 *   logInfo?: (m: string) => void,
 *   logError?: (m: string) => void,
 * }} deps
 */
function createGuestBrowserHost(deps) {
  const logInfo = deps.logInfo || (() => {});
  const logError = deps.logError || (() => {});
  /** @type {Map<string, { view: import('electron').WebContentsView, role: string, visible: boolean }>} */
  const entries = new Map();
  /** Agent 工具可见的 Tab 序（含 agent-active 与 popup agent-tab-*）。 */
  let agentTabIds = /** @type {string[]} */ ([AGENT_TAB_ID]);
  /** browser_tabs / 控制面当前操作的 Agent guest id（对齐 PW current，默认不随 popup 自动切）。 */
  let agentCurrentId = AGENT_TAB_ID;
  /**
   * 同 opener 短时连发 window.open（JS + target=_blank）合并到同一 guest。
   * 必须在任何 await 之前写入 Map，否则两次同步连发都会以为「没有 recent」各建一页。
   * @type {Map<string, { id: string, url: string, at: number, ready?: Promise<void> }>}
   */
  const recentWindowOpenByOpener = new Map();
  /** @type {ReturnType<typeof startGuestBrowserCdpRelay> | null} */
  let cdpRelay = null;
  /** @type {import('node:http').Server | null} */
  let controlServer = null;
  let controlPort = 0;
  let disposed = false;
  /** Agent Tab：页内 Take Control；false=挡用户键盘，true=放行 */
  let agentHumanControl = false;

  const guestSession = session.fromPartition(PARTITION);
  // 表面指纹：Chrome 风 UA / Client Hints / Accept-Language（去 Electron）
  const fingerprintLocale =
    typeof app.getLocale === "function" ? app.getLocale() : "en-US";
  const fingerprint = applyGuestSessionFingerprint(guestSession, {
    platform: process.platform,
    chromeVersion: process.versions.chrome,
    locale: fingerprintLocale,
  });
  const fingerprintInit = guestFingerprintInitSource({
    platform: process.platform,
    locale: fingerprintLocale,
  });
  if (fingerprint.userAgent) {
    logInfo(`guest fingerprint UA=${fingerprint.userAgent.slice(0, 72)}…`);
  }

  function currentAgentId() {
    if (agentCurrentId && entries.has(agentCurrentId)) return agentCurrentId;
    if (entries.has(AGENT_TAB_ID)) return AGENT_TAB_ID;
    return agentCurrentId || AGENT_TAB_ID;
  }

  function rememberAgentTab(id) {
    agentTabIds = registerAgentTabId(agentTabIds, id);
  }

  function listAgentTabStates() {
    return agentTabIds
      .map((id) => getState(id))
      .filter((st) => Boolean(st))
      .map((st) => ({
        id: st.id,
        url: st.url,
        title: st.title,
      }));
  }

  function stateFilePath() {
    return path.join(deps.userDataRoot(), "runtime", STATE_FILE);
  }

  function humanControlFilePath() {
    return path.join(deps.userDataRoot(), "runtime", HUMAN_CONTROL_FILE);
  }

  async function writeStateFile() {
    const dir = path.dirname(stateFilePath());
    await fsp.mkdir(dir, { recursive: true });
    const payload = {
      controlPort,
      cdpEndpoint: cdpRelay?.endpoint || "",
      agentTabId: currentAgentId(),
      agentTabIds: [...agentTabIds],
      updatedAt: Date.now(),
    };
    await fsp.writeFile(stateFilePath(), JSON.stringify(payload, null, 2), "utf8");
  }

  /** 页内 Take Control 开关 → 内存旗标 + 落盘，供键盘门控与 runtime theater 拒工具。 */
  async function writeHumanControl(humanControl) {
    agentHumanControl = Boolean(humanControl);
    const dir = path.dirname(humanControlFilePath());
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(
      humanControlFilePath(),
      JSON.stringify({ humanControl: agentHumanControl, updatedAt: Date.now() }, null, 2),
      "utf8",
    );
  }

  /**
   * 唯一设计源：与 runtime ensureBrowserTheaterAssets / 系统窗 PW --init-script 同一路径
   * `<userDataRoot>/runtime/browser-theater/theater-init.js`（禁止另写一份 Guest 专用 UI）。
   */
  function readTheaterInitSource() {
    const filePath = path.join(deps.userDataRoot(), "runtime", "browser-theater", "theater-init.js");
    try {
      return fs.readFileSync(filePath, "utf8");
    } catch {
      return null;
    }
  }

  /** 与系统窗 bound 相同：指纹 prelude + 可选 control origin + canonical theater-init.js。 */
  function theaterInjectPayload() {
    const source = readTheaterInitSource();
    if (!source) return null;
    const origin = controlPort > 0 ? `http://127.0.0.1:${controlPort}` : "";
    const originPrelude =
      origin && !source.trimStart().startsWith("window.__agentupTheaterControlOrigin=")
        ? `window.__agentupTheaterControlOrigin=${JSON.stringify(origin)};\n`
        : "";
    // 指纹脚本在剧场前注入；源码已带标记则不重复叠
    const fpPrelude = source.includes("__agentupGuestFingerprint") ? "" : fingerprintInit;
    return fpPrelude + originPrelude + source;
  }

  /**
   * Guest 导航不经 Playwright，PW --init-script 不会灌页；宿主每次 dom-ready 补注剧场。
   * @param {import('electron').WebContents} wc
   */
  function injectTheater(wc) {
    if (!wc || wc.isDestroyed()) return;
    const payload = theaterInjectPayload();
    if (!payload) return;
    void wc.executeJavaScript(payload, true).catch((error) => {
      logError(
        `guest theater inject: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  function emitState(id) {
    const entry = entries.get(id);
    if (!entry || entry.view.webContents.isDestroyed()) return;
    const wc = entry.view.webContents;
    deps.sendToRenderer("agentup:guest-browser-state", {
      id,
      url: wc.getURL() || "about:blank",
      title: wc.getTitle() || "",
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack(),
      canGoForward: wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward(),
      visible: entry.visible,
      role: entry.role,
    });
  }

  function attachViewListeners(id, view) {
    const wc = view.webContents;
    const bump = () => emitState(id);
    wc.on("did-navigate", bump);
    wc.on("did-navigate-in-page", bump);
    wc.on("page-title-updated", bump);
    wc.on("did-start-loading", bump);
    wc.on("did-stop-loading", bump);
    // 每页就绪灌剧场（指针 / 呼吸边框 / Take Control）；与 PW init-script 互补
    wc.on("dom-ready", () => injectTheater(wc));
    // Electron 38+：首参为 Event（含 message）；旧签名仍可能是 (e, level, message)
    wc.on("console-message", (eventOrMessage, maybeLevel, maybeMessage) => {
      let text = "";
      if (eventOrMessage && typeof eventOrMessage === "object" && "message" in eventOrMessage) {
        text = String(eventOrMessage.message ?? "");
      } else if (typeof maybeMessage === "string") {
        text = maybeMessage;
      } else if (typeof eventOrMessage === "string") {
        text = eventOrMessage;
      }
      const match = HUMAN_CONTROL_LOG.exec(text);
      if (!match) return;
      void writeHumanControl(match[1] === "1").catch((error) => {
        logError(
          `guest human-control: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    });
    // Agent 系 Tab：未接管时挡用户键盘（鼠标由页内 overlay pointer-events 挡）
    if (isAgentGuestId(id)) {
      wc.on("before-input-event", (event, input) => {
        if (shouldBlockGuestKeyInput(agentHumanControl, input && input.type)) {
          event.preventDefault();
        }
      });
    }
    wc.setWindowOpenHandler(({ url }) => {
      // Agent：新开托管 Tab（对齐 system 多页）；人工 browser：仍折回当前页
      void handleWindowOpen(id, typeof url === "string" ? url : "").catch((error) => {
        logError(
          `guest window.open: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
      return { action: "deny" };
    });
    wc.on("will-navigate", (event, url) => {
      const checked = normalizeGuestBrowserUrl(url, { isFileAllowed: deps.isFileAllowed });
      if (!checked.ok) {
        event.preventDefault();
        logError(`guest-browser 拒导航：${checked.error} url=${url}`);
      }
    });
    wc.session.setPermissionRequestHandler((_wc, _permission, callback) => {
      callback(false);
    });
  }

  function ensureAttachedToWindow(view) {
    const win = deps.getWindow();
    if (!win || win.isDestroyed()) return;
    const children = win.contentView.children || [];
    if (!children.includes(view)) {
      win.contentView.addChildView(view);
    }
  }

  /**
   * @param {import('electron').WebContents} webContents
   * @param {string} url
   */
  async function loadUrlSafe(webContents, url) {
    try {
      await webContents.loadURL(url);
    } catch (error) {
      // 竞态换页 / about:blank 被取消等：吞掉即可，勿打「可忽略」刷屏
      if (isIgnorableGuestLoadError(error)) return;
      throw error;
    }
  }

  /**
   * window.open / target=_blank：Agent 系开新 guest Tab；人工系仍同页跳转。
   * 同 opener 短时连发（B 站等：JS open + a[target=_blank]）合并为一页，避免侧栏多出空/重复 Tab。
   * @param {string} openerId
   * @param {string} rawUrl
   */
  async function handleWindowOpen(openerId, rawUrl) {
    const opener = entries.get(openerId);
    const agentOpener = isAgentGuestId(openerId) || opener?.role === "agent";
    const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
    if (!agentOpener) {
      if (trimmed) await navigate(openerId, trimmed);
      return;
    }
    let navUrl = "about:blank";
    if (trimmed && trimmed !== "about:blank") {
      const checked = normalizeGuestBrowserUrl(trimmed, { isFileAllowed: deps.isFileAllowed });
      if (!checked.ok) {
        logError(`guest window.open 拒 URL：${checked.error} url=${trimmed}`);
        return;
      }
      navUrl = checked.url;
    }
    const recent = recentWindowOpenByOpener.get(openerId);
    const decision = resolveWindowOpenCoalesce(recent || null, navUrl);
    if (decision.coalesce && recent) {
      // 等首开 create 完成，再按需导航；勿再 tab-opened
      if (recent.ready) await recent.ready;
      if (decision.navigateTo && entries.has(recent.id)) {
        await navigate(recent.id, decision.navigateTo);
        recent.url = decision.navigateTo;
        recent.at = Date.now();
        await writeStateFile();
        emitState(recent.id);
      }
      return;
    }
    // 同步占位：必须在 await create 之前，堵住同刻第二次 open
    const newId = newAgentTabId();
    /** @type {(() => void) | null} */
    let settleReady = null;
    const ready = new Promise((resolve) => {
      settleReady = resolve;
    });
    recentWindowOpenByOpener.set(openerId, { id: newId, url: navUrl, at: Date.now(), ready });
    try {
      await create({ id: newId, role: "agent", url: navUrl });
      rememberAgentTab(newId);
      await writeStateFile();
      deps.sendToRenderer("agentup:guest-browser-tab-opened", {
        id: newId,
        url: navUrl,
        openerId,
        currentId: currentAgentId(),
      });
    } finally {
      if (settleReady) settleReady();
      const slot = recentWindowOpenByOpener.get(openerId);
      if (slot && slot.id === newId) {
        slot.ready = undefined;
      }
    }
  }

  /**
   * @param {{ id?: string, url?: string, role?: string }} input
   */
  async function create(input = {}) {
    if (disposed) throw new Error("guest-browser 已销毁");
    const id = typeof input.id === "string" && input.id.trim() ? input.id.trim() : randomUUID();
    if (entries.has(id)) {
      // 已存在：仅当目标 URL 与当前不同才导航，避免 resize/重复 create 触发 ERR_ABORTED
      if (typeof input.url === "string" && input.url.trim()) {
        const next = input.url.trim();
        const existing = entries.get(id);
        const current =
          existing && !existing.view.webContents.isDestroyed()
            ? existing.view.webContents.getURL() || ""
            : "";
        // 渲染侧占位 create 常带 about:blank；ensure/navigate 触发 agent-focus 后
        // 若 onlyIfChanged 放行 blank，会把 Agent 已打开的 https 页直接抹掉（snapshot 后 act 见 blank）
        const isAgent =
          isAgentGuestId(id) || existing?.role === "agent" || input.role === "agent";
        if (isAgent && shouldSkipAgentBlankNavigate(current, next)) {
          return getState(id);
        }
        await navigate(id, next, { onlyIfChanged: true });
      }
      return getState(id);
    }
    const role =
      typeof input.role === "string" && input.role
        ? input.role
        : isAgentGuestId(id)
          ? "agent"
          : "human";
    const view = new WebContentsView({
      webPreferences: {
        session: guestSession,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    // session 已 setUserAgent；再钉一层，避免个别路径回落 Electron UA
    if (fingerprint.userAgent) {
      try {
        view.webContents.setUserAgent(fingerprint.userAgent);
      } catch {
        /* ignore */
      }
    }
    view.setBackgroundColor("#ffffff");
    attachViewListeners(id, view);
    entries.set(id, { view, role, visible: false });
    // 初始藏在 0 尺寸，等 renderer setBounds
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    ensureAttachedToWindow(view);

    const initial = input.url || "about:blank";
    await navigate(id, initial);
    if (isAgentGuestId(id) || role === "agent") {
      rememberAgentTab(id);
      await ensureCdpForAgent(view);
    }
    emitState(id);
    return getState(id);
  }

  async function ensureCdpForAgent(view) {
    // CDP relay 只挂一份（首个 Agent View）；后续 agent-tab 仍要灌剧场
    if (!cdpRelay) {
      cdpRelay = startGuestBrowserCdpRelay(view.webContents, { logInfo, logError });
      await cdpRelay.ready;
      const payload = theaterInjectPayload();
      if (payload) {
        try {
          await view.webContents.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", {
            source: payload,
          });
        } catch (error) {
          logError(
            `guest theater CDP register: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      await writeStateFile();
    }
    injectTheater(view.webContents);
    return cdpRelay?.endpoint || "";
  }

  async function destroy(id) {
    const entry = entries.get(id);
    if (!entry) return;
    const win = deps.getWindow();
    if (win && !win.isDestroyed()) {
      try {
        win.contentView.removeChildView(entry.view);
      } catch {
        /* ignore */
      }
    }
    if (!entry.view.webContents.isDestroyed()) {
      entry.view.webContents.close();
    }
    entries.delete(id);
    if (isAgentGuestId(id)) {
      const before = [...agentTabIds];
      agentTabIds = removeAgentTabId(agentTabIds, id);
      if (!agentTabIds.includes(AGENT_TAB_ID) && id !== AGENT_TAB_ID) {
        agentTabIds = registerAgentTabId(agentTabIds, AGENT_TAB_ID);
      }
      agentCurrentId = nextCurrentAfterClose(before, id, agentCurrentId);
      deps.sendToRenderer("agentup:guest-browser-tab-closed", {
        id,
        currentId: currentAgentId(),
      });
    }
    if (id === AGENT_TAB_ID && cdpRelay) {
      await cdpRelay.close().catch(() => undefined);
      cdpRelay = null;
    }
    await writeStateFile().catch(() => undefined);
  }

  /**
   * @param {string} id
   * @param {string} rawUrl
   * @param {{ onlyIfChanged?: boolean }} [opts]
   */
  async function navigate(id, rawUrl, opts = {}) {
    const entry = entries.get(id);
    if (!entry) throw new Error("guest tab 不存在");
    const checked = normalizeGuestBrowserUrl(rawUrl, { isFileAllowed: deps.isFileAllowed });
    if (!checked.ok) throw new Error(checked.error);
    const wc = entry.view.webContents;
    if (opts.onlyIfChanged) {
      const current = wc.isDestroyed() ? "" : wc.getURL() || "";
      if (current === checked.url) {
        return getState(id);
      }
    }
    await loadUrlSafe(wc, checked.url);
    emitState(id);
    return getState(id);
  }

  function setBounds(id, rawBounds) {
    const entry = entries.get(id);
    if (!entry) return getState(id);
    const bounds = clampGuestBounds(rawBounds);
    ensureAttachedToWindow(entry.view);
    if (!entry.visible || bounds.width <= 0 || bounds.height <= 0) {
      entry.view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    } else {
      entry.view.setBounds(bounds);
    }
    return getState(id);
  }

  function setVisible(id, visible) {
    const entry = entries.get(id);
    if (!entry) return null;
    entry.visible = Boolean(visible);
    if (!entry.visible) {
      entry.view.setBounds({ ...HIDDEN_BOUNDS });
    }
    emitState(id);
    return getState(id);
  }

  /** 只显示 id，其余全部 hide（同屏只能贴一个 WCV）。 */
  function focusVisible(id, rawBounds) {
    for (const [otherId, entry] of entries) {
      if (otherId === id) continue;
      entry.visible = false;
      entry.view.setBounds({ ...HIDDEN_BOUNDS });
    }
    const entry = entries.get(id);
    if (!entry) return null;
    entry.visible = true;
    return setBounds(id, rawBounds);
  }

  function hideAll() {
    for (const [id, entry] of entries) {
      entry.visible = false;
      entry.view.setBounds({ ...HIDDEN_BOUNDS });
      emitState(id);
    }
  }

  function goBack(id) {
    const entry = entries.get(id);
    if (!entry) return null;
    const wc = entry.view.webContents;
    if (wc.navigationHistory?.canGoBack?.() || wc.canGoBack()) wc.goBack();
    return getState(id);
  }

  function goForward(id) {
    const entry = entries.get(id);
    if (!entry) return null;
    const wc = entry.view.webContents;
    if (wc.navigationHistory?.canGoForward?.() || wc.canGoForward()) wc.goForward();
    return getState(id);
  }

  function reload(id) {
    const entry = entries.get(id);
    if (!entry) return null;
    entry.view.webContents.reload();
    return getState(id);
  }

  function getState(id) {
    const entry = entries.get(id);
    if (!entry || entry.view.webContents.isDestroyed()) return null;
    const wc = entry.view.webContents;
    return {
      id,
      url: wc.getURL() || "about:blank",
      title: wc.getTitle() || "",
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack(),
      canGoForward: wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward(),
      visible: entry.visible,
      role: entry.role,
    };
  }

  /** 等当前 Agent Tab 停止 loading（有上限），供 /navigate 后再 snapshot。 */
  function waitAgentTabSettled(maxMs = 1500) {
    const started = Date.now();
    return new Promise((resolve) => {
      const tick = () => {
        const st = getState(currentAgentId());
        if (!st || !st.loading || Date.now() - started >= maxMs) {
          resolve(st);
          return;
        }
        setTimeout(tick, 50);
      };
      tick();
    });
  }

  /**
   * SPA 常在 isLoading=false 后才 hydrate / 客户端跳转；等到可戳 ref 或正文出来。
   * @param {number} [maxMs]
   */
  async function waitAgentTabContentReady(maxMs = 4000) {
    const entry = entries.get(currentAgentId());
    if (!entry || entry.view.webContents.isDestroyed()) return;
    const wc = entry.view.webContents;
    const started = Date.now();
    let lastUrl = "";
    let stableSince = Date.now();
    while (Date.now() - started < maxMs) {
      if (wc.isDestroyed()) return;
      try {
        const info = await wc.executeJavaScript(
          `(() => {
            const body = document.body;
            const text = body ? (body.innerText || "").trim() : "";
            const interactive = body
              ? body.querySelectorAll("input,button,a,textarea,select,[role=button],[contenteditable]").length
              : 0;
            return {
              href: location.href,
              ready: interactive > 0 || text.length >= 40,
              interactive,
              textLen: text.length,
            };
          })()`,
          true,
        );
        if (info && typeof info.href === "string" && info.href !== lastUrl) {
          lastUrl = info.href;
          stableSince = Date.now();
        }
        // URL 稳定一小段且已有可交互节点，再让 snapshot
        if (info?.ready && Date.now() - stableSince >= 250) return;
      } catch {
        /* 导航中断时 executeJavaScript 会抛，继续等 */
      }
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  /**
   * 宿主侧 snapshot：不经 Playwright MCP（避免 Frame/SPA 卡死与空树）。
   * @param {number} [maxWaitMs]
   */
  async function captureAgentSnapshot(maxWaitMs = 5000) {
    // 真工具路径才 focus：勿在 MCP 预热 /ensure 时抢开侧栏
    await ensureAgentTab({ focus: true });
    const entry = entries.get(currentAgentId());
    if (!entry || entry.view.webContents.isDestroyed()) {
      throw new Error("Agent guest tab unavailable");
    }
    const wc = entry.view.webContents;
    const started = Date.now();
    /** @type {{ url?: string, title?: string, yaml?: string, refCount?: number, ready?: boolean } | null} */
    let last = null;
    while (Date.now() - started < maxWaitMs) {
      try {
        last = await wc.executeJavaScript(CAPTURE_AX_SOURCE, true);
        if (last && (last.refCount > 0 || (typeof last.yaml === "string" && last.yaml.trim()))) {
          break;
        }
      } catch {
        /* 跳转中 */
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!last) {
      last = {
        url: wc.getURL() || "about:blank",
        title: wc.getTitle() || "",
        yaml: "",
        refCount: 0,
      };
    }
    const finalUrl = last.url || wc.getURL() || "about:blank";
    const title = last.title || wc.getTitle() || "";
    const yaml = typeof last.yaml === "string" ? last.yaml : "";
    const text =
      `### Page state\n` +
      `- Page URL: ${finalUrl}\n` +
      `- Page Title: ${title}\n` +
      `- Page Snapshot:\n` +
      "```yaml\n" +
      (yaml ? `${yaml}\n` : "\n") +
      "```\n";
    return {
      ok: true,
      url: finalUrl,
      title,
      refCount: last.refCount || 0,
      text,
      cdpEndpoint: cdpRelay?.endpoint || "",
    };
  }

  /**
   * @param {{ op: string, ref?: string, text?: string, submit?: boolean }} input
   */
  async function actOnAgent(input) {
    await ensureAgentTab({ focus: true });
    const entry = entries.get(currentAgentId());
    if (!entry || entry.view.webContents.isDestroyed()) {
      throw new Error("Agent guest tab unavailable");
    }
    // buildActSource 内同步 restamp+act，避免两次 executeJavaScript 之间 SPA 清 ref
    const result = await entry.view.webContents.executeJavaScript(
      buildActSource(input || {}),
      true,
    );
    if (!result || result.ok !== true) {
      throw new Error(
        result && typeof result.error === "string" ? result.error : "guest act failed",
      );
    }
    return {
      ok: true,
      ...result,
      ...(getState(currentAgentId()) || {}),
      cdpEndpoint: cdpRelay?.endpoint || "",
    };
  }

  /**
   * Guest wait_for：睡 time 或轮询正文出现/消失，不经 PW。
   * @param {{ time?: number, text?: string, textGone?: string }} input
   */
  async function waitOnAgent(input = {}) {
    await ensureAgentTab({ focus: true });
    const entry = entries.get(currentAgentId());
    if (!entry || entry.view.webContents.isDestroyed()) {
      throw new Error("Agent guest tab unavailable");
    }
    const wc = entry.view.webContents;
    const timeSec = typeof input.time === "number" && input.time > 0 ? input.time : 0;
    if (timeSec > 0) {
      await new Promise((r) => setTimeout(r, Math.min(timeSec, 60) * 1000));
    }
    const want = typeof input.text === "string" ? input.text : "";
    const gone = typeof input.textGone === "string" ? input.textGone : "";
    if (want || gone) {
      const maxMs = 30_000;
      const started = Date.now();
      while (Date.now() - started < maxMs) {
        if (wc.isDestroyed()) throw new Error("Agent guest tab destroyed while waiting");
        let bodyText = "";
        try {
          bodyText = await wc.executeJavaScript(
            `(document.body && (document.body.innerText || document.body.textContent) || "")`,
            true,
          );
        } catch {
          bodyText = "";
        }
        const hay = typeof bodyText === "string" ? bodyText : "";
        if (want && hay.includes(want)) {
          return { ok: true, matched: "text", ...(getState(currentAgentId()) || {}) };
        }
        if (gone && !hay.includes(gone)) {
          return { ok: true, matched: "textGone", ...(getState(currentAgentId()) || {}) };
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error(
        want
          ? `wait_for timeout: text not found: ${want.slice(0, 80)}`
          : `wait_for timeout: text still present: ${gone.slice(0, 80)}`,
      );
    }
    return {
      ok: true,
      matched: timeSec > 0 ? "time" : "noop",
      ...(getState(currentAgentId()) || {}),
    };
  }

  /**
   * Guest 截图：优先 CDP Page.captureScreenshot（不依赖 View 已布局）；
   * 失败再 capturePage，并临时撑 bounds。
   * @param {{ fullPage?: boolean }} [input]
   */
  async function screenshotOnAgent(input = {}) {
    await ensureAgentTab({ focus: true });
    const entry = entries.get(currentAgentId());
    if (!entry || entry.view.webContents.isDestroyed()) {
      throw new Error("Agent guest tab unavailable");
    }
    const wc = entry.view.webContents;
    if (input.fullPage) {
      try {
        await wc.executeJavaScript(`window.scrollTo(0, 0)`, true);
      } catch {
        /* ignore */
      }
    }

    /** @type {string} */
    let data = "";
    // Agent Tab 通常已 attach debugger（CDP relay）；这条不依赖侧栏 bounds
    try {
      if (!wc.debugger.isAttached()) {
        wc.debugger.attach("1.3");
      }
      const captured = await wc.debugger.sendCommand("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: input.fullPage === true,
      });
      if (captured && typeof captured.data === "string" && captured.data) {
        data = captured.data;
      }
    } catch (error) {
      logError(
        `guest CDP screenshot: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (!data) {
      const prevBounds = entry.view.getBounds();
      const needTemp = !prevBounds || prevBounds.width < 8 || prevBounds.height < 8;
      if (needTemp) {
        // 贴到窗口左上可绘区域，避免 -10000 离屏仍空图
        entry.view.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
        await new Promise((r) => setTimeout(r, 100));
      }
      try {
        const image = await wc.capturePage();
        if (!image.isEmpty()) {
          data = Buffer.from(image.toPNG()).toString("base64");
        }
      } finally {
        if (needTemp && prevBounds) {
          try {
            entry.view.setBounds(prevBounds);
          } catch {
            /* ignore */
          }
        }
      }
    }

    if (!data) throw new Error("guest screenshot empty (view not paintable)");
    const state = getState(currentAgentId()) || {};
    return {
      ok: true,
      mimeType: "image/png",
      data,
      ...state,
      cdpEndpoint: cdpRelay?.endpoint || "",
      text:
        `### Result\nTook guest screenshot\n\n` +
        `### Page state\n` +
        `- Page URL: ${state.url || wc.getURL() || ""}\n` +
        `- Page Title: ${state.title || wc.getTitle() || ""}\n`,
    };
  }

  /**
   * Guest evaluate：不经 Playwright MCP（CDP evaluate 易与宿主导航脱节卡死）。
   * @param {{ function?: string, ref?: string }} input
   */
  async function evaluateOnAgent(input) {
    await ensureAgentTab({ focus: true });
    const entry = entries.get(currentAgentId());
    if (!entry || entry.view.webContents.isDestroyed()) {
      throw new Error("Agent guest tab unavailable");
    }
    const result = await entry.view.webContents.executeJavaScript(
      buildEvaluateSource(input || {}),
      true,
    );
    if (!result || result.ok !== true) {
      throw new Error(
        result && typeof result.error === "string" ? result.error : "guest evaluate failed",
      );
    }
    const resultText =
      typeof result.resultText === "string" ? result.resultText : String(result.result ?? "");
    const text =
      `### Result\n` +
      (resultText ? `${resultText}\n` : "(undefined)\n") +
      `\n### Page state\n` +
      `- Page URL: ${result.url || entry.view.webContents.getURL() || ""}\n` +
      `- Page Title: ${result.title || entry.view.webContents.getTitle() || ""}\n`;
    return {
      ok: true,
      ...result,
      text,
      ...(getState(currentAgentId()) || {}),
      cdpEndpoint: cdpRelay?.endpoint || "",
    };
  }

  /**
   * @param {{ action?: string, index?: number, url?: string }} input
   */
  async function tabsOnAgent(input = {}) {
    await ensureAgentTab();
    rememberAgentTab(AGENT_TAB_ID);
    const action = typeof input.action === "string" ? input.action : "list";
    if (action === "list") {
      const tabs = listAgentTabStates();
      return {
        ok: true,
        action: "list",
        currentId: currentAgentId(),
        tabs,
        text: formatAgentTabsListText(tabs, currentAgentId()),
      };
    }
    if (action === "select") {
      const resolved = resolveAgentTabSelect(agentTabIds, agentCurrentId, input.index);
      if (!resolved.ok) throw new Error(resolved.error);
      if (!entries.has(resolved.id)) throw new Error(`guest tab missing: ${resolved.id}`);
      agentCurrentId = resolved.id;
      deps.sendToRenderer("agentup:guest-browser-agent-focus", {
        id: agentCurrentId,
        cdpEndpoint: cdpRelay?.endpoint || "",
      });
      await writeStateFile();
      const tabs = listAgentTabStates();
      return {
        ok: true,
        action: "select",
        currentId: agentCurrentId,
        tabs,
        text: formatAgentTabsListText(tabs, agentCurrentId),
      };
    }
    if (action === "new") {
      const newId = newAgentTabId();
      const url =
        typeof input.url === "string" && input.url.trim() ? input.url.trim() : "about:blank";
      await create({ id: newId, role: "agent", url });
      rememberAgentTab(newId);
      agentCurrentId = newId;
      deps.sendToRenderer("agentup:guest-browser-tab-opened", {
        id: newId,
        url,
        openerId: AGENT_TAB_ID,
        currentId: agentCurrentId,
      });
      deps.sendToRenderer("agentup:guest-browser-agent-focus", {
        id: agentCurrentId,
        cdpEndpoint: cdpRelay?.endpoint || "",
      });
      await writeStateFile();
      const tabs = listAgentTabStates();
      return {
        ok: true,
        action: "new",
        currentId: agentCurrentId,
        tabs,
        text: formatAgentTabsListText(tabs, agentCurrentId),
      };
    }
    if (action === "close") {
      const resolved = resolveAgentTabSelect(agentTabIds, agentCurrentId, input.index);
      if (!resolved.ok) throw new Error(resolved.error);
      const closedId = resolved.id;
      if (closedId === AGENT_TAB_ID) {
        // 主活动页不销毁（CDP 挂在这），清空为 blank
        await navigate(AGENT_TAB_ID, "about:blank");
        agentCurrentId = AGENT_TAB_ID;
      } else {
        await destroy(closedId);
      }
      await writeStateFile();
      const tabs = listAgentTabStates();
      return {
        ok: true,
        action: "close",
        currentId: currentAgentId(),
        tabs,
        text: formatAgentTabsListText(tabs, currentAgentId()),
      };
    }
    throw new Error(`unsupported browser_tabs action: ${action}`);
  }

  /** 侧栏用户点到某 Agent guest → 与 browser_tabs select 同步当前页。 */
  async function selectAgentGuest(id) {
    if (!isAgentGuestId(id) || !entries.has(id)) {
      throw new Error(`not an agent guest tab: ${id}`);
    }
    rememberAgentTab(id);
    agentCurrentId = id;
    await writeStateFile();
    return getState(id);
  }

  /**
   * Runtime / theater：确保 Agent 主 Tab + CDP；操作目标为 agentCurrentId。
   * focus=true 才通知 renderer 打开 browser 空间——仅 navigate/act/snapshot 等真工具；
   * MCP 注入预热的 POST /ensure 不得抢开侧栏（普通对话也会 inject browser MCP）。
   * @param {{ focus?: boolean }} [opts]
   */
  async function ensureAgentTab(opts = {}) {
    const focus = opts && opts.focus === true;
    // 已有 tab 切勿再 create(about:blank)：onlyIfChanged 会把 https 页抹回空白
    if (!entries.has(AGENT_TAB_ID)) {
      await create({ id: AGENT_TAB_ID, role: "agent", url: "about:blank" });
    }
    rememberAgentTab(AGENT_TAB_ID);
    if (!entries.has(agentCurrentId)) {
      agentCurrentId = AGENT_TAB_ID;
    }
    const primary = entries.get(AGENT_TAB_ID);
    if (!primary) throw new Error("创建 Agent Tab 失败");
    if (!cdpRelay) await ensureCdpForAgent(primary.view);
    if (focus) {
      deps.sendToRenderer("agentup:guest-browser-agent-focus", {
        id: currentAgentId(),
        cdpEndpoint: cdpRelay?.endpoint || "",
      });
    }
    await writeStateFile();
    return {
      id: currentAgentId(),
      cdpEndpoint: cdpRelay?.endpoint || "",
      controlPort,
    };
  }

  /**
   * Desktop 重启后旧 browser-use 宿主可能仍保活并钉死旧 CDP 端口。
   * 起控制面时清掉僵死宿主，下次工具调用会按新 cdpEndpoint 重拉。
   */
  function reapStaleBrowserUseHost() {
    const root = deps.userDataRoot();
    if (!root) return;
    const lockPath = path.join(root, "runtime", "browser-use.host.lock");
    const portPath = path.join(root, "runtime", "browser-use.port");
    try {
      const raw = fs.readFileSync(lockPath, "utf8").trim();
      const pid = Number(raw);
      if (Number.isFinite(pid) && pid > 0) {
        try {
          process.kill(pid, "SIGTERM");
          logInfo(`reap stale browser-use host pid=${pid}`);
        } catch {
          /* 已退出 */
        }
      }
    } catch {
      /* 无锁 */
    }
    for (const p of [lockPath, portPath]) {
      try {
        fs.unlinkSync(p);
      } catch {
        /* ignore */
      }
    }
  }

  async function startControlServer() {
    if (controlServer) return controlPort;
    reapStaleBrowserUseHost();
    controlServer = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        // 页内 fetch（https 页面 → loopback）预检；仅 127.0.0.1 监听
        if (req.method === "OPTIONS") {
          res.writeHead(204, corsHeaders());
          res.end();
          return;
        }
        if (req.method === "GET" && url.pathname === "/health") {
          writeJson(res, {
            ok: true,
            cdpEndpoint: cdpRelay?.endpoint || "",
            agentTabId: currentAgentId(),
            agentTabIds: [...agentTabIds],
          });
          return;
        }
        // Guest / 系统窗剧场共用：Take Control → 落盘，theater 拒自动化
        if (req.method === "POST" && url.pathname === "/human-control") {
          const body = await readJsonBody(req);
          const next = body && body.humanControl === true;
          await writeHumanControl(next);
          writeJson(res, { ok: true, humanControl: agentHumanControl }, true);
          return;
        }
        if (req.method === "POST" && url.pathname === "/ensure") {
          const result = await ensureAgentTab();
          writeJson(res, result);
          return;
        }
        // theater browser_tabs → 多 Agent guest Tab（对齐 system）
        if (req.method === "POST" && url.pathname === "/tabs") {
          const body = await readJsonBody(req);
          const result = await tabsOnAgent(body && typeof body === "object" ? body : {});
          writeJson(res, result);
          return;
        }
        // theater 拦截 browser_navigate：宿主 loadURL，避免 Playwright page.goto 与 CDP 双导航
        if (req.method === "POST" && url.pathname === "/navigate") {
          await ensureAgentTab({ focus: true });
          const body = await readJsonBody(req);
          const target =
            body && typeof body.url === "string" ? body.url : "";
          if (!target.trim()) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "url required" }));
            return;
          }
          await navigate(currentAgentId(), target);
          // loadURL resolve 后偶发仍 loading；再等停稳 + SPA 出内容，免得紧接着 snapshot 空树
          await waitAgentTabSettled(1500);
          await waitAgentTabContentReady(4000);
          const state = getState(currentAgentId());
          writeJson(res, {
            ok: true,
            ...state,
            cdpEndpoint: cdpRelay?.endpoint || "",
          });
          return;
        }
        // theater 拦截 browser_snapshot：宿主 AX 树 + ref，不经 Playwright MCP
        if (req.method === "POST" && url.pathname === "/snapshot") {
          const shot = await captureAgentSnapshot(5000);
          writeJson(res, shot);
          return;
        }
        // theater 拦截 click/hover/type/fill：按 data-agentup-ref 操作
        if (req.method === "POST" && url.pathname === "/act") {
          const body = await readJsonBody(req);
          const acted = await actOnAgent(body && typeof body === "object" ? body : {});
          writeJson(res, acted);
          return;
        }
        // theater 拦截 browser_evaluate：宿主 executeJavaScript
        if (req.method === "POST" && url.pathname === "/evaluate") {
          const body = await readJsonBody(req);
          const evaluated = await evaluateOnAgent(
            body && typeof body === "object" ? body : {},
          );
          writeJson(res, evaluated);
          return;
        }
        if (req.method === "POST" && url.pathname === "/wait") {
          const body = await readJsonBody(req);
          const waited = await waitOnAgent(body && typeof body === "object" ? body : {});
          writeJson(res, waited);
          return;
        }
        if (req.method === "POST" && url.pathname === "/screenshot") {
          const body = await readJsonBody(req);
          const shot = await screenshotOnAgent(body && typeof body === "object" ? body : {});
          writeJson(res, shot);
          return;
        }
        if (req.method === "POST" && url.pathname === "/back") {
          await ensureAgentTab({ focus: true });
          const state = goBack(currentAgentId());
          await waitAgentTabSettled(1500);
          writeJson(res, { ok: true, ...state, cdpEndpoint: cdpRelay?.endpoint || "" });
          return;
        }
        res.writeHead(404);
        res.end("not found");
      } catch (error) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    });
    await new Promise((resolve, reject) => {
      controlServer.listen(0, "127.0.0.1", () => resolve());
      controlServer.on("error", reject);
    });
    const addr = controlServer.address();
    controlPort = addr && typeof addr !== "string" ? addr.port : 0;
    logInfo(`guest-browser control http://127.0.0.1:${controlPort}`);
    // 冷启动清掉上次残留的接管态，避免系统/Guest 工具被误拒
    await writeHumanControl(false);
    await writeStateFile();
    return controlPort;
  }

  async function dispose() {
    disposed = true;
    if (controlServer) {
      await new Promise((resolve) => controlServer.close(() => resolve()));
      controlServer = null;
    }
    if (cdpRelay) {
      await cdpRelay.close().catch(() => undefined);
      cdpRelay = null;
    }
    for (const id of [...entries.keys()]) {
      await destroy(id);
    }
    try {
      fs.rmSync(stateFilePath(), { force: true });
    } catch {
      /* ignore */
    }
  }

  return {
    create,
    destroy,
    navigate,
    setBounds,
    setVisible,
    focusVisible,
    hideAll,
    goBack,
    goForward,
    reload,
    getState,
    ensureAgentTab,
    tabsOnAgent,
    selectAgentGuest,
    startControlServer,
    dispose,
  };
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
  };
}

function writeJson(res, body, withCors = false) {
  const raw = JSON.stringify(body);
  res.writeHead(200, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(raw),
    ...(withCors ? corsHeaders() : {}),
  });
  res.end(raw);
}

/** @param {import('node:http').IncomingMessage} req */
async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    return {};
  }
}

module.exports = {
  createGuestBrowserHost,
};
