/**
 * Guest WebContentsView 导航校验：纯函数，便于 vitest。
 * 允许 http(s)、about:blank；file: 仅当路径通过可选 isFileAllowed。
 */

/**
 * @param {string} raw
 * @param {{ isFileAllowed?: (filePath: string) => boolean }} [opts]
 * @returns {{ ok: true, url: string } | { ok: false, error: string }}
 */
function normalizeGuestBrowserUrl(raw, opts = {}) {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, error: "链接无效" };
  }
  const trimmed = raw.trim();
  if (trimmed === "about:blank") {
    return { ok: true, url: "about:blank" };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    // 无协议时当 https
    try {
      parsed = new URL(`https://${trimmed}`);
    } catch {
      return { ok: false, error: "链接无效" };
    }
  }
  if (parsed.protocol === "about:") {
    if (parsed.href === "about:blank") return { ok: true, url: "about:blank" };
    return { ok: false, error: "不支持的 about 页" };
  }
  if (parsed.protocol === "http:" || parsed.protocol === "https:") {
    return { ok: true, url: parsed.toString() };
  }
  if (parsed.protocol === "file:") {
    let filePath;
    try {
      filePath = decodeURIComponent(parsed.pathname);
      // Windows file:///C:/... → /C:/...；pathname 已带前导 /
      if (process.platform === "win32" && /^\/[A-Za-z]:\//.test(filePath)) {
        filePath = filePath.slice(1);
      }
    } catch {
      return { ok: false, error: "本地文件路径无效" };
    }
    if (typeof opts.isFileAllowed === "function" && !opts.isFileAllowed(filePath)) {
      return { ok: false, error: "不允许打开该本地文件" };
    }
    return { ok: true, url: parsed.toString() };
  }
  return { ok: false, error: "只允许 http(s) / about:blank / 受控 file" };
}

/**
 * @param {{ x?: unknown, y?: unknown, width?: unknown, height?: unknown }} raw
 * @returns {{ x: number, y: number, width: number, height: number }}
 */
function clampGuestBounds(raw) {
  const x = Math.max(0, Math.floor(Number(raw?.x) || 0));
  const y = Math.max(0, Math.floor(Number(raw?.y) || 0));
  const width = Math.max(0, Math.floor(Number(raw?.width) || 0));
  const height = Math.max(0, Math.floor(Number(raw?.height) || 0));
  return { x, y, width, height };
}

/**
 * Electron loadURL 在竞态换页 / 目标暂不可达时会 reject；对 Guest 不应打成 IPC 未捕获错。
 * ERR_ABORTED(-3)：被后续导航取消；ERR_FAILED(-2) / 连接类：页可稍后重试，View 仍保留。
 * @param {unknown} error
 */
function isIgnorableGuestLoadError(error) {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  const errno = "errno" in error ? Number(error.errno) : NaN;
  if (code === "ERR_ABORTED" || errno === -3) return true;
  if (
    code === "ERR_FAILED" ||
    code === "ERR_CONNECTION_REFUSED" ||
    code === "ERR_CONNECTION_RESET" ||
    code === "ERR_NAME_NOT_RESOLVED" ||
    code === "ERR_TIMED_OUT" ||
    errno === -2 ||
    errno === -102 ||
    errno === -101 ||
    errno === -105 ||
    errno === -7
  ) {
    return true;
  }
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  return /ERR_ABORTED|ERR_FAILED|ERR_CONNECTION_/i.test(message);
}

/**
 * create 的 url 是「新 View 种子」；已有真页时再带占位 blank 永不冲掉
 * （人工切 Space Tab / Agent ensure / 任意 role 同契约）。
 * @param {string} currentUrl
 * @param {string} nextUrl
 */
function shouldSkipPlaceholderBlankNavigate(currentUrl, nextUrl) {
  const current = typeof currentUrl === "string" ? currentUrl : "";
  const next = typeof nextUrl === "string" ? nextUrl.trim() : "";
  if (next !== "about:blank" && next !== "about:srcdoc") return false;
  if (!current || current === "about:blank" || current.startsWith("chrome-error:")) return false;
  return true;
}

/** @deprecated 旧名；请用 shouldSkipPlaceholderBlankNavigate */
const shouldSkipAgentBlankNavigate = shouldSkipPlaceholderBlankNavigate;

/**
 * Agent 未交还控制时，Guest 页内键盘应被挡住（避免与自动化竞态）。
 * @param {boolean} humanControl
 * @param {string} [inputType] Electron before-input-event 的 input.type
 */
function shouldBlockGuestKeyInput(humanControl, inputType) {
  if (humanControl === true) return false;
  const t = typeof inputType === "string" ? inputType : "";
  return t === "keyDown" || t === "keyUp" || t === "char" || t === "rawKeyDown";
}

module.exports = {
  normalizeGuestBrowserUrl,
  clampGuestBounds,
  isIgnorableGuestLoadError,
  shouldSkipPlaceholderBlankNavigate,
  shouldSkipAgentBlankNavigate,
  shouldBlockGuestKeyInput,
};
