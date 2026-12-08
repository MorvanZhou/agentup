/** 互动列业务空间种类（与对话形态无关）。 */
export type SpaceKind = "workspace" | "preview" | "routines" | "browser";

export type SpaceTab = {
  id: string;
  kind: SpaceKind;
  /** 预览 Tab 绑定的 recipe id（可选）。 */
  recipeId?: string;
  /** Guest WebContentsView id（browser / preview / agent）。 */
  guestId?: string;
  /** browser / preview：页面 document.title（空则 Tab 条回落种类名）。 */
  title?: string;
  /**
   * 人工从 picker omnibox 开浏览器时的种子 URL（create 用；切回已有 Tab 勿再冲导航）。
   * 仅新建瞬间有意义；页面继续浏览后仍保留原种子，不随地址栏改写。
   */
  initialUrl?: string;
};

export const SPACE_KINDS: readonly SpaceKind[] = [
  "workspace",
  "preview",
  "routines",
  "browser",
] as const;

/** 与主进程 guest-browser/host AGENT_TAB_ID 对齐（无 scope 回落）。 */
export const AGENT_GUEST_BROWSER_ID = "agent-active";
/** popup / browser_tabs new 的前缀（主进程 agent-tabs.cjs）。 */
export const AGENT_GUEST_TAB_PREFIX = "agent-tab-";
/** 按会话 scope 的主 Tab 前缀（主进程 agent-scopes.cjs）。 */
export const AGENT_GUEST_SCOPE_PREFIX = "agent-scope-";

let spaceTabSeq = 0;

export function createSpaceTabId(kind: SpaceKind): string {
  spaceTabSeq += 1;
  return `${kind}-${spaceTabSeq}`;
}

/** 人工从选择器新建的 browser Tab：独立 guest，与 Agent 活动页分离。 */
export function humanBrowserGuestId(tabId: string): string {
  return `browser-${tabId}`;
}

/** 人工侧栏 browser guest（browser-<spaceTabId>）。 */
export function isHumanBrowserGuestId(guestId: string | null | undefined): boolean {
  return Boolean(guestId && guestId.startsWith("browser-"));
}

/** 侧栏可操作浏览器 guest：Agent 池 + 人工 browser-*（Agent list/select/接管同一套）。 */
export function isSidebarBrowserGuestId(guestId: string | null | undefined): boolean {
  return isAgentBrowserGuestId(guestId) || isHumanBrowserGuestId(guestId);
}

/** 是否 Agent 工具驱动的 guest（主活动页 / scope 主页 / popup）。 */
export function isAgentBrowserGuestId(guestId: string | null | undefined): boolean {
  if (!guestId) return false;
  return (
    guestId === AGENT_GUEST_BROWSER_ID ||
    guestId.startsWith(AGENT_GUEST_TAB_PREFIX) ||
    guestId.startsWith(AGENT_GUEST_SCOPE_PREFIX)
  );
}

/** 关侧栏时只藏不毁的主 Tab（agent-active 或 agent-scope-*）。 */
export function isAgentPrimaryGuestId(guestId: string | null | undefined): boolean {
  if (!guestId) return false;
  return guestId === AGENT_GUEST_BROWSER_ID || guestId.startsWith(AGENT_GUEST_SCOPE_PREFIX);
}

/** browser / preview 对应的 guest WebContentsView id。 */
export function guestIdForSpaceTab(tab: SpaceTab): string | null {
  if (tab.guestId) return tab.guestId;
  if (tab.kind === "browser") {
    // 未显式写入 guestId 的旧单例 / Agent openOrFocus → agent-active
    return AGENT_GUEST_BROWSER_ID;
  }
  if (tab.kind === "preview") {
    return `preview-${tab.recipeId || tab.id}`;
  }
  return null;
}

/** 去掉空白 / about:blank，得到可展示的页面标题。 */
export function normalizeSpacePageTitle(raw: string | undefined | null): string | undefined {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text || text === "about:blank") return undefined;
  return text;
}

/**
 * Tab 条文案：browser / preview 有页面名则用页面名，否则种类名。
 * workspace / routines 始终种类名。
 */
export function spaceTabDisplayLabel(
  tab: SpaceTab,
  kindLabel: (kind: SpaceKind) => string,
): string {
  if (tab.kind === "browser" || tab.kind === "preview") {
    const page = normalizeSpacePageTitle(tab.title);
    if (page) return page;
  }
  return kindLabel(tab.kind);
}

/** 按 guestId 写入/清空页面标题；无变化时返回原数组引用。 */
export function withGuestPageTitle(
  tabs: SpaceTab[],
  guestId: string,
  title: string | undefined | null,
): SpaceTab[] {
  const id = guestId.trim();
  if (!id) return tabs;
  const nextTitle = normalizeSpacePageTitle(title);
  let changed = false;
  const out = tabs.map((tab) => {
    if (guestIdForSpaceTab(tab) !== id) return tab;
    if (tab.kind !== "browser" && tab.kind !== "preview") return tab;
    const cur = normalizeSpacePageTitle(tab.title);
    if (cur === nextTitle) return tab;
    changed = true;
    if (nextTitle) return { ...tab, title: nextTitle };
    const { title: _drop, ...rest } = tab;
    return rest;
  });
  return changed ? out : tabs;
}

/**
 * 关掉互动列 Tab 时对 Guest View 该做什么。
 * - agent-active / agent-scope-*：只藏，保留会话主 Tab
 * - agent-tab-*（popup）：销毁该 guest
 * - 人工 browser / preview：销毁独立 guest
 */
export function guestCleanupForClosedSpaceTab(tab: SpaceTab): {
  hideId?: string;
  destroyId?: string;
} {
  const guestId = guestIdForSpaceTab(tab);
  if (!guestId) return {};
  if (tab.kind === "browser") {
    if (isAgentPrimaryGuestId(guestId)) return { hideId: guestId };
    if (isAgentBrowserGuestId(guestId)) return { destroyId: guestId };
    return { destroyId: guestId };
  }
  if (tab.kind === "preview") return { destroyId: guestId };
  return {};
}
