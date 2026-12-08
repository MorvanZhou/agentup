/**
 * Guest 观察面：network / console 缓冲（对齐 @playwright/mcp 文本形状）。
 * 不经 Playwright CDP Network/Console——共享 session 的 webRequest + console-message。
 */
const MAX_NETWORK = 500;
const MAX_CONSOLE = 300;

/** @type {Record<number, string>} */
const HTTP_STATUS_TEXT = {
  200: "OK",
  201: "Created",
  204: "No Content",
  301: "Moved Permanently",
  302: "Found",
  304: "Not Modified",
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
};

/**
 * 对齐 Playwright MCP renderRequest：`[GET] url => [200] OK`
 * @param {{ method?: string, url?: string, statusCode?: number | null, statusText?: string, failed?: boolean }} req
 */
function formatNetworkRequestLine(req) {
  const method = String(req.method || "GET").toUpperCase();
  const url = typeof req.url === "string" ? req.url : "";
  const head = `[${method}] ${url}`;
  if (req.failed || req.statusCode == null || !Number.isFinite(req.statusCode)) {
    return head;
  }
  const code = Number(req.statusCode);
  const text =
    typeof req.statusText === "string" && req.statusText
      ? req.statusText
      : HTTP_STATUS_TEXT[code] || "";
  return `${head} => [${code}]${text ? ` ${text}` : ""}`;
}

/**
 * 对齐 Playwright `[LEVEL] text @ url:line`（无 location 时省略尾部）。
 * @param {{ level?: string, text?: string, sourceId?: string, line?: number }} msg
 */
function formatConsoleMessageLine(msg) {
  const level = String(msg.level || "LOG").toUpperCase();
  const text = typeof msg.text === "string" ? msg.text : String(msg.text ?? "");
  const source = typeof msg.sourceId === "string" ? msg.sourceId : "";
  const line = Number.isFinite(msg.line) ? msg.line : undefined;
  if (source && line != null) return `[${level}] ${text} @ ${source}:${line}`;
  if (source) return `[${level}] ${text} @ ${source}`;
  return `[${level}] ${text}`;
}

/**
 * Electron console-message：新版 Event.level 字符串，旧版数字 0–3。
 * @param {unknown} level
 */
function normalizeConsoleLevel(level) {
  if (typeof level === "string" && level.trim()) return level.trim().toUpperCase();
  if (level === 0) return "VERBOSE";
  if (level === 1) return "INFO";
  if (level === 2) return "WARNING";
  if (level === 3) return "ERROR";
  return "LOG";
}

/**
 * @param {object} ctx
 */
function attachGuestObserve(ctx) {
  /** @type {Map<number, string>} webContents.id → guest entry id */
  ctx.guestIdByWcId = new Map();
  /** @type {Map<string, Array<{ method: string, url: string, statusCode: number|null, statusText: string, failed: boolean, at: number }>>} */
  ctx.networkByGuestId = new Map();
  /** @type {Map<string, Array<{ level: string, text: string, sourceId: string, line: number|undefined, at: number }>>} */
  ctx.consoleByGuestId = new Map();

  ctx.registerGuestWcId = function registerGuestWcId(guestId, webContents) {
    if (!guestId || !webContents || webContents.isDestroyed?.()) return;
    const wcId = webContents.id;
    if (typeof wcId !== "number") return;
    ctx.guestIdByWcId.set(wcId, guestId);
  };

  ctx.unregisterGuestWcId = function unregisterGuestWcId(guestId, webContents) {
    if (webContents && !webContents.isDestroyed?.() && typeof webContents.id === "number") {
      ctx.guestIdByWcId.delete(webContents.id);
    }
    // 销毁时顺带清缓冲，避免泄漏
    ctx.networkByGuestId.delete(guestId);
    ctx.consoleByGuestId.delete(guestId);
  };

  /** 主文档导航：对齐 PW「自本次加载起」的请求/控制台窗口。 */
  ctx.clearObserveBuffers = function clearObserveBuffers(guestId) {
    if (!guestId) return;
    ctx.networkByGuestId.set(guestId, []);
    ctx.consoleByGuestId.set(guestId, []);
  };

  /**
   * @param {string} guestId
   * @param {{ method?: string, url?: string, statusCode?: number|null, statusText?: string, failed?: boolean }} row
   */
  ctx.pushNetworkRequest = function pushNetworkRequest(guestId, row) {
    if (!guestId) return;
    let list = ctx.networkByGuestId.get(guestId);
    if (!list) {
      list = [];
      ctx.networkByGuestId.set(guestId, list);
    }
    list.push({
      method: typeof row.method === "string" ? row.method : "GET",
      url: typeof row.url === "string" ? row.url : "",
      statusCode:
        row.statusCode == null || !Number.isFinite(Number(row.statusCode))
          ? null
          : Number(row.statusCode),
      statusText: typeof row.statusText === "string" ? row.statusText : "",
      failed: row.failed === true,
      at: Date.now(),
    });
    if (list.length > MAX_NETWORK) list.splice(0, list.length - MAX_NETWORK);
  };

  /**
   * @param {string} guestId
   * @param {{ level?: string, text?: string, sourceId?: string, line?: number }} row
   */
  ctx.pushConsoleMessage = function pushConsoleMessage(guestId, row) {
    if (!guestId) return;
    const text = typeof row.text === "string" ? row.text : String(row.text ?? "");
    // 剧场接管探针不进工具面
    if (ctx.HUMAN_CONTROL_LOG && ctx.HUMAN_CONTROL_LOG.test(text)) return;
    let list = ctx.consoleByGuestId.get(guestId);
    if (!list) {
      list = [];
      ctx.consoleByGuestId.set(guestId, list);
    }
    list.push({
      level: normalizeConsoleLevel(row.level),
      text,
      sourceId: typeof row.sourceId === "string" ? row.sourceId : "",
      line: Number.isFinite(row.line) ? Number(row.line) : undefined,
      at: Date.now(),
    });
    if (list.length > MAX_CONSOLE) list.splice(0, list.length - MAX_CONSOLE);
  };

  /** 共享 partition：只挂 Completed/Error（fingerprint 已占 onBeforeSendHeaders）。 */
  ctx.installNetworkCapture = function installNetworkCapture() {
    const sess = ctx.guestSession;
    if (!sess?.webRequest) return;
    const resolveGuest = (details) => {
      const wcId = details && typeof details.webContentsId === "number" ? details.webContentsId : -1;
      return wcId >= 0 ? ctx.guestIdByWcId.get(wcId) || "" : "";
    };
    try {
      sess.webRequest.onCompleted((details) => {
        const guestId = resolveGuest(details);
        if (!guestId) return;
        ctx.pushNetworkRequest(guestId, {
          method: details.method,
          url: details.url,
          statusCode: details.statusCode,
          failed: false,
        });
      });
    } catch {
      /* webRequest 不可用 */
    }
    try {
      sess.webRequest.onErrorOccurred((details) => {
        const guestId = resolveGuest(details);
        if (!guestId) return;
        ctx.pushNetworkRequest(guestId, {
          method: details.method,
          url: details.url,
          statusCode: null,
          failed: true,
        });
      });
    } catch {
      /* ignore */
    }
  };

  /**
   * @param {{ scope?: string }} [input]
   */
  ctx.networkOnAgent = async function networkOnAgent(input = {}) {
    const scope = ctx.scopeKey(input && input.scope);
    await ctx.ensureAgentTab({ focus: true, scope });
    const guestId = ctx.currentAgentId(scope);
    const entry = ctx.entries.get(guestId);
    if (!entry || entry.view.webContents.isDestroyed()) {
      throw new Error("Agent guest tab unavailable");
    }
    const rows = ctx.networkByGuestId.get(guestId) || [];
    const lines = rows.map((r) => formatNetworkRequestLine(r));
    const body = lines.length ? lines.join("\n") : "(no network requests since last navigation)";
    const state = ctx.getState(guestId) || {};
    const text =
      `### Result\n` +
      `${body}\n` +
      `\n### Page state\n` +
      `- Page URL: ${state.url || entry.view.webContents.getURL() || ""}\n` +
      `- Page Title: ${state.title || entry.view.webContents.getTitle() || ""}\n`;
    return {
      ok: true,
      scope,
      count: rows.length,
      text,
      ...(state || {}),
      cdpEndpoint: ctx.cdpRelay?.endpoint || "",
    };
  };

  /**
   * @param {{ scope?: string, onlyErrors?: boolean }} [input]
   */
  ctx.consoleOnAgent = async function consoleOnAgent(input = {}) {
    const scope = ctx.scopeKey(input && input.scope);
    const onlyErrors = input && input.onlyErrors === true;
    await ctx.ensureAgentTab({ focus: true, scope });
    const guestId = ctx.currentAgentId(scope);
    const entry = ctx.entries.get(guestId);
    if (!entry || entry.view.webContents.isDestroyed()) {
      throw new Error("Agent guest tab unavailable");
    }
    let rows = ctx.consoleByGuestId.get(guestId) || [];
    if (onlyErrors) {
      rows = rows.filter((m) => m.level === "ERROR" || m.level === "ASSERT");
    }
    const lines = rows.map((m) => formatConsoleMessageLine(m));
    const body = lines.length ? lines.join("\n") : "(no console messages since last navigation)";
    const state = ctx.getState(guestId) || {};
    const text =
      `### Result\n` +
      `${body}\n` +
      `\n### Page state\n` +
      `- Page URL: ${state.url || entry.view.webContents.getURL() || ""}\n` +
      `- Page Title: ${state.title || entry.view.webContents.getTitle() || ""}\n`;
    return {
      ok: true,
      scope,
      count: rows.length,
      text,
      ...(state || {}),
      cdpEndpoint: ctx.cdpRelay?.endpoint || "",
    };
  };
}

module.exports = {
  MAX_NETWORK,
  MAX_CONSOLE,
  formatNetworkRequestLine,
  formatConsoleMessageLine,
  normalizeConsoleLevel,
  attachGuestObserve,
};
