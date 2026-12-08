/**
 * Guest Browser Agent 工具面：ensure / tabs / snapshot / act / wait / screenshot / evaluate。
 */
const {
  AGENT_TAB_ID,
  formatAgentTabsListText,
  isHumanBrowserGuestId,
  isSidebarBrowserGuestId,
  newAgentTabId,
  registerAgentTabId,
  resolveAgentTabSelect,
} = require("./agent-tabs.cjs");
const { primaryGuestIdForScope, sharedBrowserScopeOf } = require("./agent-scopes.cjs");
const { CAPTURE_AX_SOURCE, buildActSource, buildEvaluateSource } = require("./guest-ax.cjs");
const {
  GLIDE_WAIT_MS,
  POINTER_OPS,
  buildTheaterCaptureSource,
  buildTheaterPointerSource,
  pointerInputEventsForOp,
} = require("./guest-pointer.cjs");

/**
 * @param {object} ctx
 */
function attachGuestAgentTools(ctx) {
  ctx.waitAgentTabSettled = function waitAgentTabSettled(rawScope = "", maxMs = 1500) {
    const started = Date.now();
    return new Promise((resolve) => {
      const tick = () => {
        const st = ctx.getState(ctx.currentAgentId(rawScope));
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
   * @param {unknown} [rawScope]
   * @param {number} [maxMs]
   */
  ctx.waitAgentTabContentReady = async function waitAgentTabContentReady(rawScope = "", maxMs = 4000) {
    const entry = ctx.entries.get(ctx.currentAgentId(rawScope));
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
   * @param {unknown} [rawScope]
   */
  ctx.captureAgentSnapshot = async function captureAgentSnapshot(maxWaitMs = 5000, rawScope = "") {
    // 真工具路径才 focus：勿在 MCP 预热 /ensure 时抢开侧栏
    await ctx.ensureAgentTab({ focus: true, scope: rawScope });
    const entry = ctx.entries.get(ctx.currentAgentId(rawScope));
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
      cdpEndpoint: ctx.cdpRelay?.endpoint || "",
    };
  }

  /**
   * 短暂抬起/恢复剧场遮罩，让 CDP 真指针点到页面（对齐系统窗 __agentupTheaterSetCapture）。
   * @param {Electron.WebContents} wc
   * @param {boolean} on
   */
  ctx.setAgentTheaterCapture = async function setAgentTheaterCapture(wc, on) {
    if (!wc || wc.isDestroyed()) return;
    try {
      await wc.executeJavaScript(buildTheaterCaptureSource(on), true);
    } catch (error) {
      ctx.logError(
        `guest theater capture: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  /**
   * Electron sendInputEvent；首段 mouseMove 后等 glide，必要时按 ref 重测坐标再 press。
   * @param {Electron.WebContents} wc
   * @param {Array<{ type: string, x: number, y: number, button?: string, clickCount?: number }>} events
   * @param {{ waitGlideAfterFirstMove?: boolean, remasure?: () => Promise<{ x: number, y: number } | null> }} [opts]
   */
  ctx.dispatchAgentPointerInput = async function dispatchAgentPointerInput(wc, events, opts = {}) {
    let movedOnce = false;
    /** @type {Array<{ type: string, x: number, y: number, button?: string, clickCount?: number }>} */
    let queue = events.slice();
    for (let i = 0; i < queue.length; i++) {
      const ev = queue[i];
      wc.sendInputEvent(ev);
      if (opts.waitGlideAfterFirstMove && !movedOnce && ev.type === "mouseMove") {
        movedOnce = true;
        await new Promise((r) => setTimeout(r, GLIDE_WAIT_MS));
        // glide 期间布局可能变：重测中心，余下 down/up 用新坐标
        if (typeof opts.remasure === "function") {
          const next = await opts.remasure();
          if (next && Number.isFinite(next.x) && Number.isFinite(next.y)) {
            const x = Math.round(next.x);
            const y = Math.round(next.y);
            try {
              await wc.executeJavaScript(buildTheaterPointerSource(x, y, false), true);
            } catch {
              /* ignore */
            }
            for (let j = i + 1; j < queue.length; j++) {
              queue[j] = { ...queue[j], x, y };
            }
          }
        }
      }
    }
  };

  /**
   * @param {{ op: string, ref?: string, endRef?: string, text?: string, submit?: boolean, scope?: string }} input
   */
  ctx.actOnAgent = async function actOnAgent(input) {
    const scope = ctx.scopeKey(input && input.scope);
    await ctx.ensureAgentTab({ focus: true, scope });
    const entry = ctx.entries.get(ctx.currentAgentId(scope));
    if (!entry || entry.view.webContents.isDestroyed()) {
      throw new Error("Agent guest tab unavailable");
    }
    const wc = entry.view.webContents;
    const op = String((input && input.op) || "");
    // buildActSource 内同步 restamp+act，避免两次 executeJavaScript 之间 SPA 清 ref
    const result = await wc.executeJavaScript(buildActSource(input || {}), true);
    if (!result || result.ok !== true) {
      throw new Error(
        result && typeof result.error === "string" ? result.error : "guest act failed",
      );
    }

    // click/hover/drag：页内只解析坐标；宿主 sendInputEvent + 显式假光标 + 抬遮罩
    if (result.pointer === true && POINTER_OPS.has(op)) {
      const asPoint = (p) => {
        if (!p || typeof p !== "object") return undefined;
        const x = Number(/** @type {{ x?: unknown }} */ (p).x);
        const y = Number(/** @type {{ y?: unknown }} */ (p).y);
        return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
      };
      const target = {
        x: Number(result.x),
        y: Number(result.y),
        start: asPoint(result.start),
        end: asPoint(result.end),
      };
      if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) {
        throw new Error(`guest ${op} missing pointer coordinates`);
      }
      const events = pointerInputEventsForOp(
        /** @type {"click"|"hover"|"drag"} */ (op),
        target,
      );
      const ref = typeof input.ref === "string" ? input.ref : "";
      await ctx.setAgentTheaterCapture(wc, false);
      try {
        // 假光标与 Input 共用同一套 CSS 坐标（不靠 CDP DOM mousemove 冒泡）；点击脉冲仍跟 mousedown
        await wc.executeJavaScript(buildTheaterPointerSource(target.x, target.y, false), true);
        await ctx.dispatchAgentPointerInput(wc, events, {
          waitGlideAfterFirstMove: true,
          remasure:
            op === "click" && ref
              ? async () => {
                  const again = await wc.executeJavaScript(
                    buildActSource({ op: "click", ref }),
                    true,
                  );
                  if (again && again.pointer === true) {
                    return { x: Number(again.x), y: Number(again.y) };
                  }
                  return null;
                }
              : undefined,
        });
      } finally {
        await ctx.setAgentTheaterCapture(wc, true);
      }
    }

    return {
      ok: true,
      ...result,
      ...(ctx.getState(ctx.currentAgentId(scope)) || {}),
      cdpEndpoint: ctx.cdpRelay?.endpoint || "",
    };
  }

  /**
   * Guest wait_for：睡 time 或轮询正文出现/消失，不经 PW。
   * @param {{ time?: number, text?: string, textGone?: string, scope?: string }} input
   */
  ctx.waitOnAgent = async function waitOnAgent(input = {}) {
    const scope = ctx.scopeKey(input && input.scope);
    await ctx.ensureAgentTab({ focus: true, scope });
    const entry = ctx.entries.get(ctx.currentAgentId(scope));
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
          return { ok: true, matched: "text", ...(ctx.getState(ctx.currentAgentId(scope)) || {}) };
        }
        if (gone && !hay.includes(gone)) {
          return { ok: true, matched: "textGone", ...(ctx.getState(ctx.currentAgentId(scope)) || {}) };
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
      ...(ctx.getState(ctx.currentAgentId(scope)) || {}),
    };
  }

  /**
   * Guest 截图：优先 CDP Page.captureScreenshot（不依赖 View 已布局）；
   * 失败再 capturePage，并临时撑 bounds。
   * @param {{ fullPage?: boolean, scope?: string }} [input]
   */
  ctx.screenshotOnAgent = async function screenshotOnAgent(input = {}) {
    const scope = ctx.scopeKey(input && input.scope);
    await ctx.ensureAgentTab({ focus: true, scope });
    const entry = ctx.entries.get(ctx.currentAgentId(scope));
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
      ctx.logError(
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
    const state = ctx.getState(ctx.currentAgentId(scope)) || {};
    return {
      ok: true,
      mimeType: "image/png",
      data,
      ...state,
      cdpEndpoint: ctx.cdpRelay?.endpoint || "",
      text:
        `### Result\nTook guest screenshot\n\n` +
        `### Page state\n` +
        `- Page URL: ${state.url || wc.getURL() || ""}\n` +
        `- Page Title: ${state.title || wc.getTitle() || ""}\n`,
    };
  }

  /**
   * Guest evaluate：不经 Playwright MCP（CDP evaluate 易与宿主导航脱节卡死）。
   * @param {{ function?: string, ref?: string, scope?: string }} input
   */
  ctx.evaluateOnAgent = async function evaluateOnAgent(input) {
    const scope = ctx.scopeKey(input && input.scope);
    await ctx.ensureAgentTab({ focus: true, scope });
    const entry = ctx.entries.get(ctx.currentAgentId(scope));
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
      ...(ctx.getState(ctx.currentAgentId(scope)) || {}),
      cdpEndpoint: ctx.cdpRelay?.endpoint || "",
    };
  }

  /**
   * Agent 工具显式接管：进操作池 + 标 adopted + 灌剧场。
   * 仅 tabsOnAgent(select) 调用——人眼切侧栏 Tab 不得走这里。
   * @param {string} id
   * @param {string} scope
   */
  ctx.adoptSidebarGuest = async function adoptSidebarGuest(id, scope) {
    if (!isSidebarBrowserGuestId(id) || !ctx.entries.has(id)) {
      throw new Error(`not a sidebar browser tab: ${id}`);
    }
    const key = ctx.scopeKey(scope);
    const entry = ctx.entries.get(id);
    // 人工页：显式 adopted 才剧场；勿把「进过 list 池」当成接管
    if (entry) entry.adopted = true;
    ctx.rememberAgentTab(id, key);
    ctx.getScopeTabs(key).currentId = id;
    // 人工 Tab：同步进同群各 private scope 的 current，避免点了侧栏 Agent 仍操作自己的 blank
    if (isHumanBrowserGuestId(id)) {
      const shared = sharedBrowserScopeOf(key) || key;
      if (shared) {
        for (const [sk, st] of ctx.scopeTabs) {
          if (sk !== shared && sharedBrowserScopeOf(sk) !== shared) continue;
          st.tabIds = registerAgentTabId(st.tabIds, id);
          st.currentId = id;
        }
      }
    }
    if (entry && !entry.view.webContents.isDestroyed()) {
      ctx.injectTheater(entry.view.webContents);
    }
    // 全局接管旗标若仍开着，交还自动化（否则工具会被剧场拒）
    if (ctx.agentHumanControl) {
      await ctx.writeHumanControl(false);
    }
    ctx.deps.sendToRenderer("agentup:guest-browser-agent-focus", {
      id,
      scope: key,
      cdpEndpoint: ctx.cdpRelay?.endpoint || "",
    });
    await ctx.writeStateFile();
    return ctx.getState(id);
  }

  /**
   * @param {{ action?: string, index?: number, url?: string, scope?: string }} input
   */
  ctx.tabsOnAgent = async function tabsOnAgent(input = {}) {
    const scope = ctx.scopeKey(input && input.scope);
    await ctx.ensureAgentTab({ scope });
    const st = ctx.getScopeTabs(scope);
    const primary = primaryGuestIdForScope(scope);
    ctx.rememberAgentTab(primary, scope);
    const action = typeof input.action === "string" ? input.action : "list";
    if (action === "list") {
      const tabs = ctx.listAgentTabStates(scope);
      return {
        ok: true,
        action: "list",
        scope,
        currentId: ctx.currentAgentId(scope),
        tabs,
        text: formatAgentTabsListText(tabs, ctx.currentAgentId(scope)),
      };
    }
    if (action === "select") {
      // 按 list 可见序（含相关人工 Tab）解析 index，再 adopt 进本 scope
      const listed = ctx.listAgentTabStates(scope);
      const listedIds = listed.map((t) => t.id);
      const resolved = resolveAgentTabSelect(
        listedIds.length ? listedIds : st.tabIds,
        st.currentId,
        input.index,
      );
      if (!resolved.ok) throw new Error(resolved.error);
      await ctx.adoptSidebarGuest(resolved.id, scope);
      const tabs = ctx.listAgentTabStates(scope);
      return {
        ok: true,
        action: "select",
        scope,
        currentId: ctx.currentAgentId(scope),
        tabs,
        text: formatAgentTabsListText(tabs, ctx.currentAgentId(scope)),
      };
    }
    if (action === "new") {
      const newId = newAgentTabId();
      const url =
        typeof input.url === "string" && input.url.trim() ? input.url.trim() : "about:blank";
      await ctx.create({ id: newId, role: "agent", url, scope });
      ctx.rememberAgentTab(newId, scope);
      st.currentId = newId;
      ctx.deps.sendToRenderer("agentup:guest-browser-tab-opened", {
        id: newId,
        url,
        openerId: primary,
        scope,
        currentId: st.currentId,
      });
      ctx.deps.sendToRenderer("agentup:guest-browser-agent-focus", {
        id: st.currentId,
        scope,
        cdpEndpoint: ctx.cdpRelay?.endpoint || "",
      });
      await ctx.writeStateFile();
      const tabs = ctx.listAgentTabStates(scope);
      return {
        ok: true,
        action: "new",
        scope,
        currentId: st.currentId,
        tabs,
        text: formatAgentTabsListText(tabs, st.currentId),
      };
    }
    if (action === "close") {
      const listed = ctx.listAgentTabStates(scope);
      const listedIds = listed.map((t) => t.id);
      const resolved = resolveAgentTabSelect(
        listedIds.length ? listedIds : st.tabIds,
        st.currentId,
        input.index,
      );
      if (!resolved.ok) throw new Error(resolved.error);
      const closedId = resolved.id;
      if (ctx.isScopePrimaryGuestId(closedId)) {
        // 主活动页不销毁（CDP / 会话主 Tab），清空为 blank
        await ctx.navigate(closedId, "about:blank");
        st.currentId = closedId;
      } else {
        await ctx.destroy(closedId);
      }
      await ctx.writeStateFile();
      const tabs = ctx.listAgentTabStates(scope);
      return {
        ok: true,
        action: "close",
        scope,
        currentId: ctx.currentAgentId(scope),
        tabs,
        text: formatAgentTabsListText(tabs, ctx.currentAgentId(scope)),
      };
    }
    throw new Error(`unsupported browser_tabs action: ${action}`);
  }

  /**
   * UI 切 Tab 查询态：只校验并返回 state。
   * 切 Tab ≠ 接管——adopt / 剧场只走 tabsOnAgent(select)。
   */
  ctx.selectAgentGuest = async function selectAgentGuest(id) {
    if (!isSidebarBrowserGuestId(id) || !ctx.entries.has(id)) {
      throw new Error(`not a sidebar browser tab: ${id}`);
    }
    return ctx.getState(id);
  }

  /**
   * Runtime / theater：确保本 scope 主 Tab + CDP；操作目标为该 scope 的 currentId。
   * focus=true 才通知 renderer 打开 browser 空间——仅 ctx.navigate/act/snapshot 等真工具；
   * MCP 注入预热的 POST /ensure 不得抢开侧栏（普通对话也会 inject browser MCP）。
   * @param {{ focus?: boolean, scope?: string }} [opts]
   */
  ctx.ensureAgentTab = async function ensureAgentTab(opts = {}) {
    const focus = opts && opts.focus === true;
    const scope = ctx.scopeKey(opts && opts.scope);
    const primaryId = primaryGuestIdForScope(scope);
    // 已有 tab 切勿再 ctx.create(about:blank)：onlyIfChanged 会把 https 页抹回空白
    if (!ctx.entries.has(primaryId)) {
      await ctx.create({ id: primaryId, role: "agent", url: "about:blank", scope });
    }
    ctx.rememberAgentTab(primaryId, scope);
    const st = ctx.getScopeTabs(scope);
    if (!ctx.entries.has(st.currentId)) {
      st.currentId = primaryId;
    }
    // CDP 优先挂在空 scope 的 agent-active；若尚未创建则挂本 scope 主 Tab
    let cdpEntry = ctx.entries.get(AGENT_TAB_ID) || ctx.entries.get(primaryId);
    if (!cdpEntry) throw new Error("创建 Agent Tab 失败");
    if (!ctx.cdpRelay) await ctx.ensureCdpForAgent(cdpEntry.view);
    // 当前操作页（可能是 adopt 的人工 Tab）灌剧场
    const currentEntry = ctx.entries.get(ctx.currentAgentId(scope));
    if (currentEntry && currentEntry !== cdpEntry) {
      ctx.injectTheater(currentEntry.view.webContents);
    } else {
      const scoped = ctx.entries.get(primaryId);
      if (scoped && scoped !== cdpEntry) ctx.injectTheater(scoped.view.webContents);
    }
    if (focus) {
      ctx.deps.sendToRenderer("agentup:guest-browser-agent-focus", {
        id: ctx.currentAgentId(scope),
        scope,
        cdpEndpoint: ctx.cdpRelay?.endpoint || "",
      });
    }
    await ctx.writeStateFile();
    return {
      id: ctx.currentAgentId(scope),
      scope,
      cdpEndpoint: ctx.cdpRelay?.endpoint || "",
      controlPort: ctx.controlPort,
    };
  };
}

module.exports = {
  attachGuestAgentTools,
};
