/** 互动列业务空间种类（与对话形态无关）。 */
export type SpaceKind = "workspace" | "preview" | "routines" | "browser";

export type SpaceTab = {
  id: string;
  kind: SpaceKind;
  /** 预览 Tab 绑定的 recipe id（可选）。 */
  recipeId?: string;
  /** Guest WebContentsView id（browser / preview / agent）。 */
  guestId?: string;
};

export const SPACE_KINDS: readonly SpaceKind[] = [
  "workspace",
  "preview",
  "routines",
  "browser",
] as const;

/** 与主进程 guest-browser/host AGENT_TAB_ID 对齐。 */
export const AGENT_GUEST_BROWSER_ID = "agent-active";
/** popup / browser_tabs new 的前缀（主进程 agent-tabs.cjs）。 */
export const AGENT_GUEST_TAB_PREFIX = "agent-tab-";

let spaceTabSeq = 0;

export function createSpaceTabId(kind: SpaceKind): string {
  spaceTabSeq += 1;
  return `${kind}-${spaceTabSeq}`;
}

/** 人工从选择器新建的 browser Tab：独立 guest，与 Agent 活动页分离。 */
export function humanBrowserGuestId(tabId: string): string {
  return `browser-${tabId}`;
}

/** 是否 Agent 工具驱动的 guest（主活动页或 popup 多 Tab）。 */
export function isAgentBrowserGuestId(guestId: string | null | undefined): boolean {
  if (!guestId) return false;
  return guestId === AGENT_GUEST_BROWSER_ID || guestId.startsWith(AGENT_GUEST_TAB_PREFIX);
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

/**
 * 关掉互动列 Tab 时对 Guest View 该做什么。
 * - agent-active：只藏，保留 CDP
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
    if (guestId === AGENT_GUEST_BROWSER_ID) return { hideId: guestId };
    if (isAgentBrowserGuestId(guestId)) return { destroyId: guestId };
    return { destroyId: guestId };
  }
  if (tab.kind === "preview") return { destroyId: guestId };
  return {};
}
