/**
 * Guest Browser 会话 scope 状态：tab 池 / 落盘 / Take Control。
 */
const fsp = require("node:fs/promises");
const path = require("node:path");
const {
  isAgentScopeGuestId,
  normalizeBrowserScope,
  primaryGuestIdForScope,
  scopesRelatedForSidebarList,
} = require("./agent-scopes.cjs");
const {
  AGENT_TAB_ID,
  isHumanBrowserGuestId,
  isSidebarBrowserGuestId,
  registerAgentTabId,
} = require("./agent-tabs.cjs");

/**
 * @param {object} ctx
 */
function attachGuestScope(ctx) {
  ctx.scopeKey = function scopeKey(raw) {
    return normalizeBrowserScope(raw);
  };

  /** @param {unknown} raw */
  ctx.getScopeTabs = function getScopeTabs(raw) {
    const key = ctx.scopeKey(raw);
    let st = ctx.scopeTabs.get(key);
    if (!st) {
      const primary = primaryGuestIdForScope(key);
      st = { tabIds: [primary], currentId: primary };
      ctx.scopeTabs.set(key, st);
    }
    return st;
  };

  /** @param {string} id */
  ctx.scopeOfGuest = function scopeOfGuest(id) {
    const entry = ctx.entries.get(id);
    if (entry && typeof entry.scope === "string") return entry.scope;
    const mapped = ctx.guestScopeById.get(id);
    return typeof mapped === "string" ? mapped : "";
  };

  /** 是否某 scope 的主 Tab（关 tabs 时只 blank，不毁 View）。 */
  ctx.isScopePrimaryGuestId = function isScopePrimaryGuestId(id) {
    return id === AGENT_TAB_ID || isAgentScopeGuestId(id);
  };

  /** @param {unknown} [rawScope] */
  ctx.currentAgentId = function currentAgentId(rawScope) {
    const st = ctx.getScopeTabs(rawScope);
    if (st.currentId && ctx.entries.has(st.currentId)) return st.currentId;
    const primary = primaryGuestIdForScope(ctx.scopeKey(rawScope));
    if (ctx.entries.has(primary)) return primary;
    return st.currentId || primary;
  };

  /** @param {string} id @param {unknown} [rawScope] */
  ctx.rememberAgentTab = function rememberAgentTab(id, rawScope) {
    const key =
      rawScope !== undefined && rawScope !== null
        ? ctx.scopeKey(rawScope)
        : ctx.scopeOfGuest(id);
    const st = ctx.getScopeTabs(key);
    st.tabIds = registerAgentTabId(st.tabIds, id);
    ctx.guestScopeById.set(id, key);
    const entry = ctx.entries.get(id);
    if (entry) entry.scope = key;
  };

  /** guest 是否已在任一 scope 操作池（人工页被 adopt 后也算）。 */
  ctx.isGuestInOperablePool = function isGuestInOperablePool(id) {
    if (!id || !isSidebarBrowserGuestId(id)) return false;
    for (const st of ctx.scopeTabs.values()) {
      if (st.tabIds.includes(id)) return true;
    }
    return false;
  }

  /**
   * 侧栏浏览器 Tab 列表：本 scope 操作池 ∪ 相关人工 browser-*（产品：Agent 看得见人手开的页）。
   * @param {unknown} [rawScope]
   */
  ctx.listAgentTabStates = function listAgentTabStates(rawScope) {
    const key = ctx.scopeKey(rawScope);
    const st = ctx.getScopeTabs(key);
    const byId = new Map();
    for (const id of st.tabIds) {
      const row = ctx.getState(id);
      if (row) byId.set(id, { id: row.id, url: row.url, title: row.title });
    }
    for (const [id, entry] of ctx.entries) {
      if (!isHumanBrowserGuestId(id)) continue;
      if (!scopesRelatedForSidebarList(key, entry.scope || "")) continue;
      if (byId.has(id)) continue;
      const row = ctx.getState(id);
      if (row) byId.set(id, { id: row.id, url: row.url, title: row.title });
    }
    return [...byId.values()];
  };

  ctx.stateFilePath = function stateFilePath() {
    return path.join(ctx.deps.userDataRoot(), "runtime", ctx.STATE_FILE);
  };

  ctx.humanControlFilePath = function humanControlFilePath() {
    return path.join(ctx.deps.userDataRoot(), "runtime", ctx.HUMAN_CONTROL_FILE);
  };

  ctx.writeStateFile = async function writeStateFile() {
    const dir = path.dirname(ctx.stateFilePath());
    await fsp.mkdir(dir, { recursive: true });
    const defaultTabs = ctx.getScopeTabs("");
    const payload = {
      controlPort: ctx.controlPort,
      cdpEndpoint: ctx.cdpRelay?.endpoint || "",
      agentTabId: ctx.currentAgentId(""),
      agentTabIds: [...defaultTabs.tabIds],
      // 多会话：各 scope 当前主 Tab（诊断用）
      scopes: Object.fromEntries(
        [...ctx.scopeTabs.entries()].map(([key, st]) => [
          key || "",
          { currentId: st.currentId, tabIds: [...st.tabIds] },
        ]),
      ),
      updatedAt: Date.now(),
    };
    await fsp.writeFile(ctx.stateFilePath(), JSON.stringify(payload, null, 2), "utf8");
  };

  /** 页内 Take Control 开关 → 内存旗标 + 落盘，供键盘门控与 runtime theater 拒工具。 */
  ctx.writeHumanControl = async function writeHumanControl(humanControl) {
    ctx.agentHumanControl = Boolean(humanControl);
    const dir = path.dirname(ctx.humanControlFilePath());
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(
      ctx.humanControlFilePath(),
      JSON.stringify({ humanControl: ctx.agentHumanControl, updatedAt: Date.now() }, null, 2),
      "utf8",
    );
  };
}

module.exports = {
  attachGuestScope,
};
