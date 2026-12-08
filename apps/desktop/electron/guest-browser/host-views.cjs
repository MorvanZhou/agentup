/**
 * Guest Browser View 池：create / destroy / navigate / bounds / window.open / theater 注入。
 */
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { WebContentsView } = require("electron");
const {
  clampGuestBounds,
  isIgnorableGuestLoadError,
  normalizeGuestBrowserUrl,
  shouldSkipPlaceholderBlankNavigate,
  shouldBlockGuestKeyInput,
} = require("./url.cjs");
const {
  AGENT_TAB_ID,
  isAgentGuestId,
  isTheaterGuestRole,
  newAgentTabId,
  nextCurrentAfterClose,
  registerAgentTabId,
  removeAgentTabId,
  resolveWindowOpenCoalesce,
} = require("./agent-tabs.cjs");
const { isAgentScopeGuestId, primaryGuestIdForScope } = require("./agent-scopes.cjs");
const { startGuestBrowserCdpRelay } = require("./cdp.cjs");
const { buildTheaterNudgeSource } = require("./guest-pointer.cjs");

/**
 * @param {object} ctx
 */
function attachGuestViews(ctx) {
  ctx.readTheaterInitSource = function readTheaterInitSource() {
    const filePath = path.join(ctx.deps.userDataRoot(), "runtime", "browser-theater", "theater-init.js");
    try {
      return fs.readFileSync(filePath, "utf8");
    } catch {
      return null;
    }
  }

  /** 与系统窗 bound 相同：指纹 prelude + 可选 control origin + canonical theater-init.js。 */
  ctx.theaterInjectPayload = function theaterInjectPayload() {
    const source = ctx.readTheaterInitSource();
    if (!source) return null;
    const origin = ctx.controlPort > 0 ? `http://127.0.0.1:${ctx.controlPort}` : "";
    const originPrelude =
      origin && !source.trimStart().startsWith("window.__agentupTheaterControlOrigin=")
        ? `window.__agentupTheaterControlOrigin=${JSON.stringify(origin)};\n`
        : "";
    // 指纹脚本在剧场前注入；源码已带标记则不重复叠
    const fpPrelude = source.includes("__agentupGuestFingerprint") ? "" : ctx.fingerprintInit;
    return fpPrelude + originPrelude + source;
  }

  /**
   * Guest 导航不经 Playwright，PW --init-script 不会灌页；Agent Tab 每次 dom-ready 补注剧场。
   * @param {import('electron').WebContents} wc
   */
  ctx.injectTheater = function injectTheater(wc) {
    if (!wc || wc.isDestroyed()) return;
    const payload = ctx.theaterInjectPayload();
    if (!payload) return;
    void wc.executeJavaScript(payload, true).catch((error) => {
      ctx.logError(
        `guest theater inject: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  /** 人工 / preview：只补指纹脚本，不装 Take Control 遮罩。 */
  ctx.injectFingerprintOnly = function injectFingerprintOnly(wc) {
    if (!wc || wc.isDestroyed()) return;
    const fp = ctx.fingerprintInit;
    if (!fp) return;
    void wc.executeJavaScript(fp, true).catch((error) => {
      ctx.logError(
        `guest fingerprint inject: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  /**
   * 按 guest role / adopted 灌页脚本：Agent 系或工具 adopt 后才剧场；人工浏览只指纹。
   * @param {string} id
   * @param {import('electron').WebContents} wc
   */
  ctx.injectPageScripts = function injectPageScripts(id, wc) {
    const entry = ctx.entries.get(id);
    // 剧场门控：role=agent / Agent id，或 entry.adopted（工具 select）；勿用「进过池」当条件
    if (isTheaterGuestRole(entry?.role, id) || entry?.adopted === true) {
      ctx.injectTheater(wc);
      return;
    }
    ctx.injectFingerprintOnly(wc);
  }

  /** Guest 挡键盘时唤起页内 Take Control 晃动（节流，避免 key repeat 刷屏）。 */
  ctx.nudgeTheaterTake = function nudgeTheaterTake(wc) {
    if (!wc || wc.isDestroyed()) return;
    const now = Date.now();
    if (now - (ctx._theaterNudgeAt || 0) < 400) return;
    ctx._theaterNudgeAt = now;
    void wc.executeJavaScript(buildTheaterNudgeSource(), true).catch(() => undefined);
  }

  ctx.emitState = function emitState(id) {
    const entry = ctx.entries.get(id);
    if (!entry || entry.view.webContents.isDestroyed()) return;
    const wc = entry.view.webContents;
    ctx.deps.sendToRenderer("agentup:guest-browser-state", {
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

  ctx.attachViewListeners = function attachViewListeners(id, view) {
    const wc = view.webContents;
    const bump = () => ctx.emitState(id);
    // 注意：须为 Electron 事件名 did-navigate / will-navigate（勿写成 did-ctx.navigate）
    wc.on("did-navigate", bump);
    wc.on("did-navigate-in-page", bump);
    wc.on("page-title-updated", bump);
    wc.on("did-start-loading", bump);
    wc.on("did-stop-loading", bump);
    // 主文档导航：清空 network/console，对齐 PW「自本次加载起」
    wc.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace && typeof ctx.clearObserveBuffers === "function") {
        ctx.clearObserveBuffers(id);
      }
    });
    // Agent：灌剧场；人工/preview：只指纹（无 Take Control）
    wc.on("dom-ready", () => ctx.injectPageScripts(id, wc));
    // Electron 38+：首参为 Event（含 message）；旧签名仍可能是 (e, level, message)
    wc.on("console-message", (eventOrMessage, maybeLevel, maybeMessage, maybeLine, maybeSourceId) => {
      let text = "";
      let level = maybeLevel;
      let line = maybeLine;
      let sourceId = maybeSourceId;
      if (eventOrMessage && typeof eventOrMessage === "object" && "message" in eventOrMessage) {
        text = String(eventOrMessage.message ?? "");
        if ("level" in eventOrMessage) level = eventOrMessage.level;
        if ("line" in eventOrMessage) line = eventOrMessage.line;
        if ("sourceId" in eventOrMessage) sourceId = eventOrMessage.sourceId;
      } else if (typeof maybeMessage === "string") {
        text = maybeMessage;
      } else if (typeof eventOrMessage === "string") {
        text = eventOrMessage;
      }
      if (typeof ctx.pushConsoleMessage === "function") {
        ctx.pushConsoleMessage(id, {
          level,
          text,
          sourceId: typeof sourceId === "string" ? sourceId : "",
          line: typeof line === "number" ? line : undefined,
        });
      }
      const match = ctx.HUMAN_CONTROL_LOG.exec(text);
      if (!match) return;
      void ctx.writeHumanControl(match[1] === "1").catch((error) => {
        ctx.logError(
          `guest human-control: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    });
    // Agent 系或工具 adopt 后的人工页：未点 Take Control 时挡键盘并晃动
    wc.on("before-input-event", (event, input) => {
      const entry = ctx.entries.get(id);
      const theaterOn = isAgentGuestId(id) || entry?.adopted === true;
      if (!theaterOn) return;
      if (!shouldBlockGuestKeyInput(ctx.agentHumanControl, input && input.type)) return;
      event.preventDefault();
      if (input && input.type === "keyDown") ctx.nudgeTheaterTake(wc);
    });
    wc.setWindowOpenHandler(({ url }) => {
      // Agent：新开托管 Tab（对齐 system 多页）；人工 browser：仍折回当前页
      void ctx.handleWindowOpen(id, typeof url === "string" ? url : "").catch((error) => {
        ctx.logError(
          `guest window.open: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
      return { action: "deny" };
    });
    wc.on("will-navigate", (event, url) => {
      const checked = normalizeGuestBrowserUrl(url, { isFileAllowed: ctx.deps.isFileAllowed });
      if (!checked.ok) {
        event.preventDefault();
        ctx.logError(`guest-browser 拒导航：${checked.error} url=${url}`);
      }
    });
    wc.session.setPermissionRequestHandler((_wc, _permission, callback) => {
      callback(false);
    });
  }

  ctx.ensureAttachedToWindow = function ensureAttachedToWindow(view) {
    const win = ctx.deps.getWindow();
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
  ctx.loadUrlSafe = async function loadUrlSafe(webContents, url) {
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
  ctx.handleWindowOpen = async function handleWindowOpen(openerId, rawUrl) {
    const opener = ctx.entries.get(openerId);
    const agentOpener = isAgentGuestId(openerId) || opener?.role === "agent";
    const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
    if (!agentOpener) {
      if (trimmed) await ctx.navigate(openerId, trimmed);
      return;
    }
    let navUrl = "about:blank";
    if (trimmed && trimmed !== "about:blank") {
      const checked = normalizeGuestBrowserUrl(trimmed, { isFileAllowed: ctx.deps.isFileAllowed });
      if (!checked.ok) {
        ctx.logError(`guest window.open 拒 URL：${checked.error} url=${trimmed}`);
        return;
      }
      navUrl = checked.url;
    }
    const recent = ctx.recentWindowOpenByOpener.get(openerId);
    const decision = resolveWindowOpenCoalesce(recent || null, navUrl);
    if (decision.coalesce && recent) {
      // 等首开 ctx.create 完成，再按需导航；勿再 tab-opened
      if (recent.ready) await recent.ready;
      if (decision.navigateTo && ctx.entries.has(recent.id)) {
        await ctx.navigate(recent.id, decision.navigateTo);
        recent.url = decision.navigateTo;
        recent.at = Date.now();
        await ctx.writeStateFile();
        ctx.emitState(recent.id);
      }
      return;
    }
    // 同步占位：必须在 await ctx.create 之前，堵住同刻第二次 open
    const newId = newAgentTabId();
    /** @type {(() => void) | null} */
    let settleReady = null;
    const ready = new Promise((resolve) => {
      settleReady = resolve;
    });
    ctx.recentWindowOpenByOpener.set(openerId, { id: newId, url: navUrl, at: Date.now(), ready });
    const openerScope = ctx.scopeOfGuest(openerId);
    try {
      await ctx.create({ id: newId, role: "agent", url: navUrl, scope: openerScope });
      ctx.rememberAgentTab(newId, openerScope);
      await ctx.writeStateFile();
      ctx.deps.sendToRenderer("agentup:guest-browser-tab-opened", {
        id: newId,
        url: navUrl,
        openerId,
        scope: openerScope,
        currentId: ctx.currentAgentId(openerScope),
      });
    } finally {
      if (settleReady) settleReady();
      const slot = ctx.recentWindowOpenByOpener.get(openerId);
      if (slot && slot.id === newId) {
        slot.ready = undefined;
      }
    }
  }

  /**
   * @param {{ id?: string, url?: string, role?: string, scope?: string }} input
   */
  ctx.create = async function create(input = {}) {
    if (ctx.disposed) throw new Error("guest-browser 已销毁");
    const id = typeof input.id === "string" && input.id.trim() ? input.id.trim() : randomUUID();
    const scope = ctx.scopeKey(
      typeof input.scope === "string" ? input.scope : isAgentGuestId(id) ? ctx.scopeOfGuest(id) : "",
    );
    if (ctx.entries.has(id)) {
      // 已存在：url 省略 = 只 ensure；带 url 才导航（占位 blank 永不冲真页）
      if (typeof input.url === "string" && input.url.trim()) {
        const next = input.url.trim();
        const existing = ctx.entries.get(id);
        const current =
          existing && !existing.view.webContents.isDestroyed()
            ? existing.view.webContents.getURL() || ""
            : "";
        if (shouldSkipPlaceholderBlankNavigate(current, next)) {
          return ctx.getState(id);
        }
        await ctx.navigate(id, next, { onlyIfChanged: true });
      }
      return ctx.getState(id);
    }
    const role =
      typeof input.role === "string" && input.role
        ? input.role
        : isAgentGuestId(id)
          ? "agent"
          : "human";
    const view = new WebContentsView({
      webPreferences: {
        session: ctx.guestSession,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    // session 已 setUserAgent；再钉一层，避免个别路径回落 Electron UA
    if (ctx.fingerprint.userAgent) {
      try {
        view.webContents.setUserAgent(ctx.fingerprint.userAgent);
      } catch {
        /* ignore */
      }
    }
    view.setBackgroundColor("#ffffff");
    // 先入池再挂 listener：dom-ready 时按 role / adopted 决定剧场 vs 指纹
    ctx.entries.set(id, { view, role, visible: false, scope, adopted: false });
    if (typeof ctx.registerGuestWcId === "function") {
      ctx.registerGuestWcId(id, view.webContents);
    }
    if (typeof ctx.clearObserveBuffers === "function") {
      ctx.clearObserveBuffers(id);
    }
    ctx.attachViewListeners(id, view);
    // 初始藏在 0 尺寸，等 renderer ctx.setBounds
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    ctx.ensureAttachedToWindow(view);

    const initial = input.url || "about:blank";
    await ctx.navigate(id, initial);
    if (isAgentGuestId(id) || role === "agent") {
      ctx.rememberAgentTab(id, scope);
      await ctx.ensureCdpForAgent(view);
    }
    ctx.emitState(id);
    return ctx.getState(id);
  }

  ctx.ensureCdpForAgent = async function ensureCdpForAgent(view) {
    // CDP relay 只挂一份（首个 Agent View）；后续 agent-tab 仍要灌剧场
    if (!ctx.cdpRelay) {
      ctx.cdpRelay = startGuestBrowserCdpRelay(view.webContents, { logInfo: ctx.logInfo, logError: ctx.logError });
      await ctx.cdpRelay.ready;
      const payload = ctx.theaterInjectPayload();
      if (payload) {
        try {
          await view.webContents.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", {
            source: payload,
          });
        } catch (error) {
          ctx.logError(
            `guest theater CDP register: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      await ctx.writeStateFile();
    }
    ctx.injectTheater(view.webContents);
    return ctx.cdpRelay?.endpoint || "";
  }

  ctx.destroy = async function destroy(id) {
    const entry = ctx.entries.get(id);
    if (!entry) return;
    const win = ctx.deps.getWindow();
    if (win && !win.isDestroyed()) {
      try {
        win.contentView.removeChildView(entry.view);
      } catch {
        /* ignore */
      }
    }
    if (!entry.view.webContents.isDestroyed()) {
      if (typeof ctx.unregisterGuestWcId === "function") {
        ctx.unregisterGuestWcId(id, entry.view.webContents);
      }
      entry.view.webContents.close();
    } else if (typeof ctx.unregisterGuestWcId === "function") {
      ctx.unregisterGuestWcId(id, null);
    }
    const closedScope = ctx.scopeOfGuest(id);
    ctx.entries.delete(id);
    ctx.guestScopeById.delete(id);
    // Agent / 人工 browser-* 关 Tab：从各 scope 池摘掉并通知侧栏
    if (isAgentGuestId(id) || (id && id.startsWith("browser-"))) {
      for (const [scopeKey, st] of ctx.scopeTabs) {
        if (!st.tabIds.includes(id)) continue;
        const before = [...st.tabIds];
        const primary = primaryGuestIdForScope(scopeKey);
        st.tabIds = removeAgentTabId(st.tabIds, id);
        if (!st.tabIds.includes(primary) && id !== primary) {
          st.tabIds = registerAgentTabId(st.tabIds, primary);
        }
        st.currentId = nextCurrentAfterClose(before, id, st.currentId);
      }
      ctx.deps.sendToRenderer("agentup:guest-browser-tab-closed", {
        id,
        scope: closedScope,
        currentId: ctx.currentAgentId(closedScope),
      });
    }
    // CDP relay 挂在首个 Agent View（常为 agent-active）；勿因其它 scope 主 Tab 误拆
    if (id === AGENT_TAB_ID && ctx.cdpRelay) {
      await ctx.cdpRelay.close().catch(() => undefined);
      ctx.cdpRelay = null;
    }
    await ctx.writeStateFile().catch(() => undefined);
  }

  /**
   * @param {string} id
   * @param {string} rawUrl
   * @param {{ onlyIfChanged?: boolean }} [opts]
   */
  ctx.navigate = async function navigate(id, rawUrl, opts = {}) {
    const entry = ctx.entries.get(id);
    if (!entry) throw new Error("guest tab 不存在");
    const checked = normalizeGuestBrowserUrl(rawUrl, { isFileAllowed: ctx.deps.isFileAllowed });
    if (!checked.ok) throw new Error(checked.error);
    const wc = entry.view.webContents;
    if (opts.onlyIfChanged) {
      const current = wc.isDestroyed() ? "" : wc.getURL() || "";
      if (current === checked.url) {
        return ctx.getState(id);
      }
    }
    await ctx.loadUrlSafe(wc, checked.url);
    ctx.emitState(id);
    return ctx.getState(id);
  }

  ctx.setBounds = function setBounds(id, rawBounds) {
    const entry = ctx.entries.get(id);
    if (!entry) return ctx.getState(id);
    const bounds = clampGuestBounds(rawBounds);
    ctx.ensureAttachedToWindow(entry.view);
    if (!entry.visible || bounds.width <= 0 || bounds.height <= 0) {
      entry.view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    } else {
      entry.view.setBounds(bounds);
    }
    return ctx.getState(id);
  }

  ctx.setVisible = function setVisible(id, visible) {
    const entry = ctx.entries.get(id);
    if (!entry) return null;
    entry.visible = Boolean(visible);
    if (!entry.visible) {
      entry.view.setBounds({ ...ctx.HIDDEN_BOUNDS });
    }
    ctx.emitState(id);
    return ctx.getState(id);
  }

  /** 只显示 id，其余全部 hide（同屏只能贴一个 WCV）。 */
  ctx.focusVisible = function focusVisible(id, rawBounds) {
    for (const [otherId, entry] of ctx.entries) {
      if (otherId === id) continue;
      entry.visible = false;
      entry.view.setBounds({ ...ctx.HIDDEN_BOUNDS });
    }
    const entry = ctx.entries.get(id);
    if (!entry) return null;
    entry.visible = true;
    return ctx.setBounds(id, rawBounds);
  }

  ctx.hideAll = function hideAll() {
    for (const [id, entry] of ctx.entries) {
      entry.visible = false;
      entry.view.setBounds({ ...ctx.HIDDEN_BOUNDS });
      ctx.emitState(id);
    }
  }

  ctx.goBack = function goBack(id) {
    const entry = ctx.entries.get(id);
    if (!entry) return null;
    const wc = entry.view.webContents;
    if (wc.navigationHistory?.canGoBack?.() || wc.canGoBack()) wc.goBack();
    return ctx.getState(id);
  }

  ctx.goForward = function goForward(id) {
    const entry = ctx.entries.get(id);
    if (!entry) return null;
    const wc = entry.view.webContents;
    if (wc.navigationHistory?.canGoForward?.() || wc.canGoForward()) wc.goForward();
    return ctx.getState(id);
  }

  ctx.reload = function reload(id) {
    const entry = ctx.entries.get(id);
    if (!entry) return null;
    entry.view.webContents.reload();
    return ctx.getState(id);
  }

  ctx.getState = function getState(id) {
    const entry = ctx.entries.get(id);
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
}

module.exports = {
  attachGuestViews,
};
