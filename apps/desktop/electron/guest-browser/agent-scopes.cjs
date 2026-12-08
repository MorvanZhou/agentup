/**
 * Browser Use 会话隔离：同 partition、按 scope 绑主 Tab。
 * scope 空 → 兼容旧 agent-active；有值 → agent-scope-<safe>-<hash>（与 Desktop visitId 对齐）。
 */
const { createHash } = require("node:crypto");

const AGENT_TAB_ID = "agent-active";
const AGENT_SCOPE_PREFIX = "agent-scope-";

/**
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeBrowserScope(raw) {
  if (typeof raw !== "string") return "";
  return raw.trim();
}

/**
 * 主 Tab id：空 scope 用 agent-active；否则稳定可检索的 agent-scope-*。
 * @param {unknown} rawScope
 */
function primaryGuestIdForScope(rawScope) {
  const scope = normalizeBrowserScope(rawScope);
  if (!scope) return AGENT_TAB_ID;
  const safe = scope
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const hash = createHash("sha1").update(scope).digest("hex").slice(0, 8);
  return `${AGENT_SCOPE_PREFIX}${safe || "x"}-${hash}`;
}

/**
 * @param {string | null | undefined} id
 */
function isAgentScopeGuestId(id) {
  return typeof id === "string" && id.startsWith(AGENT_SCOPE_PREFIX);
}

/** 群 private `group:agent` → 群共享键 `group`；已是共享 / 单聊则原样。 */
function sharedBrowserScopeOf(scope) {
  const s = normalizeBrowserScope(scope);
  if (!s) return "";
  const i = s.indexOf(":");
  return i > 0 ? s.slice(0, i) : s;
}

/**
 * Agent 工具 list 是否应看见该 entry 的侧栏 Tab。
 * - 同 scope
 * - Agent private（group:agent）看见群共享 scope=group 的人工 browser-*
 * @param {unknown} agentScope
 * @param {unknown} entryScope
 */
function scopesRelatedForSidebarList(agentScope, entryScope) {
  const a = normalizeBrowserScope(agentScope);
  const e = normalizeBrowserScope(entryScope);
  if (a === e) return true;
  // 旧无 scope 人工 Tab：仅空 agent scope 可见，避免串到其它会话
  if (!e) return !a;
  const sharedA = sharedBrowserScopeOf(a);
  if (sharedA && sharedA === e) return true;
  if (sharedA && sharedA === sharedBrowserScopeOf(e)) return true;
  return false;
}

/**
 * 是否该 scope 的主 Tab（关侧栏时只藏不毁）。
 * @param {string | null | undefined} id
 * @param {unknown} rawScope
 */
function isPrimaryAgentGuestId(id, rawScope) {
  if (typeof id !== "string" || !id) return false;
  return id === primaryGuestIdForScope(rawScope);
}

/**
 * 从请求头 / body 取 scope（头优先）。
 * @param {{ headers?: Record<string, unknown>, body?: unknown }} opts
 */
function readBrowserScopeFromRequest(opts) {
  const headers = opts && opts.headers && typeof opts.headers === "object" ? opts.headers : {};
  const headerRaw =
    headers["x-agentup-browser-scope"] ?? headers["X-AgentUp-Browser-Scope"];
  if (typeof headerRaw === "string" && headerRaw.trim()) {
    return normalizeBrowserScope(headerRaw);
  }
  if (Array.isArray(headerRaw) && typeof headerRaw[0] === "string") {
    return normalizeBrowserScope(headerRaw[0]);
  }
  const body = opts && opts.body && typeof opts.body === "object" ? opts.body : null;
  if (body && typeof body.scope === "string") {
    return normalizeBrowserScope(body.scope);
  }
  return "";
}

module.exports = {
  AGENT_TAB_ID,
  AGENT_SCOPE_PREFIX,
  normalizeBrowserScope,
  primaryGuestIdForScope,
  isAgentScopeGuestId,
  isPrimaryAgentGuestId,
  sharedBrowserScopeOf,
  scopesRelatedForSidebarList,
  readBrowserScopeFromRequest,
};
