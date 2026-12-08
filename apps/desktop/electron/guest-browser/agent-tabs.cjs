/**
 * Agent Guest 多 Tab：与 Playwright browser_tabs 对齐的纯逻辑（可单测）。
 * id 约定：agent-active（无 scope 主页）+ agent-scope-*（按会话主页）+ agent-tab-<uuid>（popup）。
 */
const { randomUUID } = require("node:crypto");
const { AGENT_SCOPE_PREFIX } = require("./agent-scopes.cjs");

const AGENT_TAB_ID = "agent-active";
const AGENT_TAB_PREFIX = "agent-tab-";

/** @param {string | null | undefined} id */
function isAgentGuestId(id) {
  if (typeof id !== "string" || !id) return false;
  return (
    id === AGENT_TAB_ID ||
    id.startsWith(AGENT_TAB_PREFIX) ||
    id.startsWith(AGENT_SCOPE_PREFIX)
  );
}

/** 人工从选择器新建的侧栏 browser Tab（browser-<spaceTabId>）。 */
function isHumanBrowserGuestId(id) {
  return typeof id === "string" && id.startsWith("browser-");
}

/**
 * 侧栏可操作浏览器 guest：Agent 池 + 人工 browser-*（产品：list/select/接管同一套）。
 * preview-* 不进此池。
 */
function isSidebarBrowserGuestId(id) {
  return isAgentGuestId(id) || isHumanBrowserGuestId(id);
}

/**
 * 剧场 role 门控：仅 Agent 系。人工页靠宿主 entry.adopted（工具 select），不看「是否进过池」。
 * @param {string | null | undefined} role entry.role（human | preview | agent）
 * @param {string | null | undefined} id guest id
 */
function isTheaterGuestRole(role, id) {
  if (role === "preview") return false;
  if (role === "human") return false;
  if (role === "agent") return true;
  return isAgentGuestId(id);
}

function newAgentTabId() {
  return `${AGENT_TAB_PREFIX}${randomUUID()}`;
}

/**
 * 登记进 scope 操作池（含人工 browser-*，便于 Agent list/select/接管）。
 * @param {string[]} tabIds
 * @param {string} id
 */
function registerAgentTabId(tabIds, id) {
  if (!isSidebarBrowserGuestId(id)) return tabIds;
  if (tabIds.includes(id)) return tabIds;
  return [...tabIds, id];
}

/**
 * @param {string[]} tabIds
 * @param {string} id
 */
function removeAgentTabId(tabIds, id) {
  return tabIds.filter((x) => x !== id);
}

/**
 * @param {string[]} tabIds
 * @param {string} currentId
 * @param {number} index
 * @returns {{ ok: true, id: string } | { ok: false, error: string }}
 */
function resolveAgentTabSelect(tabIds, currentId, index) {
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= tabIds.length) {
    return { ok: false, error: `tab index out of range: ${index}` };
  }
  return { ok: true, id: tabIds[i] };
}

/**
 * 关掉一页后的当前 id：若关掉的是当前页，回落到邻近页（优先前一页）。
 * @param {string[]} tabIdsBefore
 * @param {string} closedId
 * @param {string} currentId
 */
function nextCurrentAfterClose(tabIdsBefore, closedId, currentId) {
  const idx = tabIdsBefore.indexOf(closedId);
  const remaining = removeAgentTabId(tabIdsBefore, closedId);
  if (remaining.length === 0) return AGENT_TAB_ID;
  if (currentId !== closedId && remaining.includes(currentId)) return currentId;
  if (idx <= 0) return remaining[0];
  return remaining[Math.min(idx, remaining.length) - 1] || remaining[0];
}

/** 同一次点击里 JS window.open + target=_blank 常连发两次。 */
const WINDOW_OPEN_COALESCE_MS = 1200;

/**
 * @param {string | null | undefined} url
 */
function normalizePopupUrlKey(url) {
  const raw = typeof url === "string" ? url.trim() : "";
  if (!raw || raw === "about:blank" || raw === "about:srcdoc") return "about:blank";
  try {
    const u = new URL(raw);
    u.hash = "";
    // 忽略追踪参数，避免同视频两次 open 因 query 不同而拆成两页
    ["spm_id_from", "from_spmid", "vd_source", "buvid"].forEach((k) => u.searchParams.delete(k));
    return u.toString();
  } catch {
    return raw;
  }
}

/**
 * 是否应并入刚开的 popup，而不是再新建 Tab。
 * @param {{ id: string, url: string, at: number } | null | undefined} recent
 * @param {string} nextUrl
 * @param {number} [now]
 * @returns {{ coalesce: false } | { coalesce: true, navigateTo?: string }}
 */
function resolveWindowOpenCoalesce(recent, nextUrl, now = Date.now()) {
  if (!recent || typeof recent.id !== "string" || !recent.id) {
    return { coalesce: false };
  }
  if (now - recent.at > WINDOW_OPEN_COALESCE_MS) {
    return { coalesce: false };
  }
  const prevKey = normalizePopupUrlKey(recent.url);
  const nextKey = normalizePopupUrlKey(nextUrl);
  // 第二次带真实 URL、第一次是 blank → 导航到已有空白页
  if (prevKey === "about:blank" && nextKey !== "about:blank") {
    return { coalesce: true, navigateTo: nextUrl };
  }
  // 第二次仍是 blank，或 URL 实质相同 → 忽略
  if (nextKey === "about:blank" || prevKey === nextKey) {
    return { coalesce: true };
  }
  // 同 opener 极短时间内又一个不同 URL：仍合并到同一页（B 站偶发先错后正）
  return { coalesce: true, navigateTo: nextUrl };
}

/**
 * @param {{ id: string, url?: string, title?: string }[]} tabs
 * @param {string} currentId
 */
function formatAgentTabsListText(tabs, currentId) {
  if (!tabs.length) {
    return `### Result\n- 0: (current) [${AGENT_TAB_ID}] (empty)\n`;
  }
  const lines = tabs.map((tab, i) => {
    const cur = tab.id === currentId ? " (current)" : "";
    const title = typeof tab.title === "string" && tab.title ? tab.title : "";
    const url = typeof tab.url === "string" && tab.url ? tab.url : "about:blank";
    const label = title ? `${title} — ${url}` : url;
    return `- ${i}:${cur} [${tab.id}] ${label}`;
  });
  return `### Result\n${lines.join("\n")}\n`;
}

module.exports = {
  AGENT_TAB_ID,
  AGENT_TAB_PREFIX,
  WINDOW_OPEN_COALESCE_MS,
  isAgentGuestId,
  isHumanBrowserGuestId,
  isSidebarBrowserGuestId,
  isTheaterGuestRole,
  newAgentTabId,
  registerAgentTabId,
  removeAgentTabId,
  resolveAgentTabSelect,
  nextCurrentAfterClose,
  normalizePopupUrlKey,
  resolveWindowOpenCoalesce,
  formatAgentTabsListText,
};
