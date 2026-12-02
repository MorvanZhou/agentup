/**
 * Guest CDP 浏览器级协议 stub：把单页 Electron debugger 伪装成 Playwright connectOverCDP 可连的 browser target。
 * 纯函数，便于单测；真正转发仍由 guest-browser-cdp.cjs 做。
 */

const DEFAULT_BROWSER_CONTEXT_ID = "agentup-guest";

/**
 * @param {{
 *   targetId: string,
 *   title?: string,
 *   url?: string,
 *   browserContextId?: string,
 *   attached?: boolean,
 * }} input
 */
function buildPageTargetInfo(input) {
  const browserContextId =
    typeof input.browserContextId === "string" && input.browserContextId
      ? input.browserContextId
      : DEFAULT_BROWSER_CONTEXT_ID;
  return {
    targetId: input.targetId,
    type: "page",
    title: input.title || "",
    url: input.url || "about:blank",
    attached: input.attached !== false,
    browserContextId,
  };
}

/**
 * @param {{
 *   method: string,
 *   params?: Record<string, unknown>,
 *   targetId: string,
 *   pageSessionId: string | null,
 *   autoAttach: boolean,
 *   waitForDebuggerOnStart: boolean,
 *   title: string,
 *   url: string,
 *   browserContextId?: string,
 *   newSessionId: () => string,
 * }} input
 * @returns {{
 *   handled: boolean,
 *   result?: unknown,
 *   error?: string,
 *   events?: Array<{ method: string, params: Record<string, unknown> }>,
 *   nextPageSessionId?: string | null,
 *   nextBrowserSessionId?: string | null,
 *   nextAutoAttach?: boolean,
 *   nextWaitForDebuggerOnStart?: boolean,
 *   navigateUrl?: string | null,
 * }}
 */
function handleBrowserLevelMethod(input) {
  const method = input.method;
  const params = input.params || {};
  const browserContextId = input.browserContextId || DEFAULT_BROWSER_CONTEXT_ID;
  const targetInfo = buildPageTargetInfo({
    targetId: input.targetId,
    title: input.title,
    url: input.url,
    browserContextId,
    attached: Boolean(input.pageSessionId),
  });

  if (method === "Browser.getVersion") {
    return {
      handled: true,
      result: {
        protocolVersion: "1.3",
        product: "AgentUp-Guest/1.0",
        revision: "",
        userAgent: typeof params.userAgent === "string" ? params.userAgent : "AgentUp-Guest",
        jsVersion: "",
      },
    };
  }

  if (
    method === "Browser.setDownloadBehavior" ||
    method === "Browser.setPermission" ||
    method === "Browser.grantPermissions" ||
    method === "Browser.resetPermissions" ||
    method === "Browser.close" ||
    method === "Browser.setWindowBounds" ||
    method === "Browser.getWindowForTarget"
  ) {
    return { handled: true, result: method === "Browser.getWindowForTarget" ? { windowId: 1 } : {} };
  }

  if (method === "Target.setDiscoverTargets") {
    return { handled: true, result: {} };
  }

  if (method === "Target.getTargets") {
    return {
      handled: true,
      result: {
        targetInfos: [buildPageTargetInfo({ ...targetInfo, attached: true })],
      },
    };
  }

  if (method === "Target.getTargetInfo") {
    const requestedId =
      typeof params.targetId === "string" && params.targetId ? params.targetId : input.targetId;
    return {
      handled: true,
      result: {
        targetInfo: buildPageTargetInfo({
          ...targetInfo,
          targetId: requestedId === input.targetId || !params.targetId ? input.targetId : requestedId,
          attached: true,
        }),
      },
    };
  }

  if (method === "Target.setAutoAttach") {
    const autoAttach = Boolean(params.autoAttach);
    const waitForDebuggerOnStart = Boolean(params.waitForDebuggerOnStart);
    /** @type {Array<{ method: string, params: Record<string, unknown> }>} */
    const events = [];
    let pageSessionId = input.pageSessionId;
    // 每个 CDP 客户端（含 Playwright 重连）都要再发 attachedToTarget；
    // 仅「已有 session 就跳过」会导致 contexts 有、pages 空，随后 newPage 读到 undefined._page。
    if (autoAttach) {
      pageSessionId = input.newSessionId();
      events.push({
        method: "Target.attachedToTarget",
        params: {
          sessionId: pageSessionId,
          targetInfo: buildPageTargetInfo({
            ...targetInfo,
            attached: true,
          }),
          waitingForDebugger: waitForDebuggerOnStart,
        },
      });
    } else {
      pageSessionId = null;
    }
    return {
      handled: true,
      result: {},
      events,
      nextPageSessionId: pageSessionId,
      nextAutoAttach: autoAttach,
      nextWaitForDebuggerOnStart: waitForDebuggerOnStart,
    };
  }

  if (method === "Target.attachToBrowserTarget") {
    const browserSessionId = input.newSessionId();
    return {
      handled: true,
      result: { sessionId: browserSessionId },
      nextBrowserSessionId: browserSessionId,
    };
  }

  if (method === "Target.attachToTarget") {
    const requestedId =
      typeof params.targetId === "string" && params.targetId ? params.targetId : input.targetId;
    if (requestedId !== input.targetId) {
      return { handled: true, error: `Unknown targetId: ${requestedId}` };
    }
    let pageSessionId = input.pageSessionId;
    /** @type {Array<{ method: string, params: Record<string, unknown> }>} */
    const events = [];
    if (!pageSessionId) {
      pageSessionId = input.newSessionId();
      events.push({
        method: "Target.attachedToTarget",
        params: {
          sessionId: pageSessionId,
          targetInfo: buildPageTargetInfo({ ...targetInfo, attached: true }),
          waitingForDebugger: Boolean(params.flatten) && input.waitForDebuggerOnStart,
        },
      });
    }
    return {
      handled: true,
      result: { sessionId: pageSessionId },
      events,
      nextPageSessionId: pageSessionId,
    };
  }

  if (method === "Target.detachFromTarget") {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : null;
    if (sessionId && sessionId === input.pageSessionId) {
      return {
        handled: true,
        result: {},
        events: [
          {
            method: "Target.detachedFromTarget",
            params: { sessionId, targetId: input.targetId },
          },
        ],
        nextPageSessionId: null,
      };
    }
    return { handled: true, result: {} };
  }

  if (method === "Target.createTarget") {
    // 单页 Guest：不真正新建 target，复用 agent-active；已 attach 时勿再发 attachedToTarget（防 Duplicate target）
    const navigateUrl =
      typeof params.url === "string" && params.url && params.url !== "about:blank"
        ? params.url
        : null;
    let pageSessionId = input.pageSessionId;
    /** @type {Array<{ method: string, params: Record<string, unknown> }>} */
    const events = [];
    if (input.autoAttach && !pageSessionId) {
      pageSessionId = input.newSessionId();
      events.push({
        method: "Target.attachedToTarget",
        params: {
          sessionId: pageSessionId,
          targetInfo: buildPageTargetInfo({
            ...targetInfo,
            url: typeof params.url === "string" ? params.url : targetInfo.url,
            attached: true,
          }),
          waitingForDebugger: input.waitForDebuggerOnStart,
        },
      });
    }
    return {
      handled: true,
      result: { targetId: input.targetId },
      events,
      nextPageSessionId: pageSessionId,
      navigateUrl,
    };
  }

  if (method === "Target.createBrowserContext") {
    return { handled: true, result: { browserContextId } };
  }

  if (method === "Target.disposeBrowserContext") {
    return { handled: true, result: {} };
  }

  if (method === "Target.closeTarget") {
    // 单页 Guest：勿 loadURL(about:blank)，否则 Space 真页被清空、Playwright 与宿主脱节
    return {
      handled: true,
      result: { success: true },
    };
  }

  if (method.startsWith("Target.") || method.startsWith("Browser.")) {
    return { handled: true, result: {} };
  }

  return { handled: false };
}

/**
 * Storage.* 常带 browserContextId；Electron page debugger 不认，剥掉后再转发。
 * @param {string} method
 * @param {Record<string, unknown>} params
 */
function stripBrowserContextIdForPage(method, params) {
  if (!method.startsWith("Storage.") && method !== "Network.setCookie" && method !== "Network.deleteCookies") {
    return params;
  }
  if (!params || typeof params !== "object" || !("browserContextId" in params)) {
    return params;
  }
  const next = { ...params };
  delete next.browserContextId;
  return next;
}

module.exports = {
  DEFAULT_BROWSER_CONTEXT_ID,
  buildPageTargetInfo,
  handleBrowserLevelMethod,
  stripBrowserContextIdForPage,
};
