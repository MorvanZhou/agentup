import { computed, ref, type Ref } from "vue";

import {
  AGENT_GUEST_BROWSER_ID,
  createSpaceTabId,
  humanBrowserGuestId,
  isAgentBrowserGuestId,
  type SpaceKind,
  type SpaceTab,
} from "../model/space/space-kinds";

export type OpenSpaceOpts = {
  recipeId?: string;
  /** 为 true 时即使已有同 kind 也再开一页（经新建选择器）。 */
  forceNew?: boolean;
};

/**
 * 单聊 / 群聊各持一份：互动列多 Tab（工作区 / 预览 / 日常任务 / 浏览器）。
 * workspace、routines、Agent browser 默认同 kind 单例；人工 browser（forceNew）独立空页；
 * preview 按 recipeId 复用。
 * 关列 = collapse（保留 tabs），不是清空；再开可还原。
 */
export function useInteractionSpaces() {
  const tabs: Ref<SpaceTab[]> = ref([]);
  const activeTabId = ref<string | null>(null);
  /** 空态时展示「新建类型」落地页，而非立刻关列。 */
  const pickerOpen = ref(false);
  /** 用户关掉互动列：只藏列，tabs 仍在（会话内持久）。 */
  const collapsed = ref(false);

  const spaceOpen = computed(
    () => !collapsed.value && (tabs.value.length > 0 || pickerOpen.value),
  );
  const activeTab = computed(
    () => tabs.value.find((tab) => tab.id === activeTabId.value) ?? null,
  );

  function expand(): void {
    collapsed.value = false;
  }

  /** 关互动列：折叠，不清 tabs（caller 负责 hide Guest，勿 destroy popup）。 */
  function collapse(): void {
    collapsed.value = true;
    pickerOpen.value = false;
  }

  function setActive(id: string): void {
    if (!tabs.value.some((tab) => tab.id === id)) return;
    activeTabId.value = id;
    pickerOpen.value = false;
    expand();
  }

  function addTab(kind: SpaceKind, opts?: OpenSpaceOpts): SpaceTab {
    const id = createSpaceTabId(kind);
    /** 选择器新建 browser → 独立 guest + 空页；Agent openOrFocus → agent-active */
    const guestId =
      kind === "browser"
        ? opts?.forceNew
          ? humanBrowserGuestId(id)
          : AGENT_GUEST_BROWSER_ID
        : undefined;
    const tab: SpaceTab = {
      id,
      kind,
      recipeId: opts?.recipeId,
      guestId,
    };
    tabs.value = [...tabs.value, tab];
    activeTabId.value = tab.id;
    pickerOpen.value = false;
    expand();
    return tab;
  }

  function findReusable(kind: SpaceKind, opts?: OpenSpaceOpts): SpaceTab | undefined {
    if (opts?.forceNew) return undefined;
    if (kind === "preview") {
      const recipeId = opts?.recipeId;
      if (recipeId) {
        return tabs.value.find((tab) => tab.kind === "preview" && tab.recipeId === recipeId);
      }
      return tabs.value.find((tab) => tab.kind === "preview");
    }
    if (kind === "browser") {
      // 只复用主活动页 agent-active；勿落到人工空页或 popup agent-tab-*
      return tabs.value.find(
        (tab) =>
          tab.kind === "browser" &&
          (tab.guestId ?? AGENT_GUEST_BROWSER_ID) === AGENT_GUEST_BROWSER_ID,
      );
    }
    return tabs.value.find((tab) => tab.kind === kind);
  }

  /** 无则建、有则聚焦；forceNew 时总是新建。 */
  function openOrFocus(kind: SpaceKind, opts?: OpenSpaceOpts): SpaceTab {
    const existing = findReusable(kind, opts);
    if (existing) {
      activeTabId.value = existing.id;
      if (opts?.recipeId && !existing.recipeId) {
        existing.recipeId = opts.recipeId;
      }
      pickerOpen.value = false;
      expand();
      return existing;
    }
    return addTab(kind, opts);
  }

  /**
   * Agent popup / browser_tabs：按具体 guestId 开或聚焦 Space browser Tab
   * （复用侧栏多 Tab，不折回单一 agent-active）。
   */
  function openOrFocusAgentGuest(guestId: string): SpaceTab {
    const id = guestId.trim();
    if (!id || !isAgentBrowserGuestId(id)) {
      return openOrFocus("browser");
    }
    const existing = tabs.value.find(
      (tab) => tab.kind === "browser" && (tab.guestId ?? AGENT_GUEST_BROWSER_ID) === id,
    );
    if (existing) {
      activeTabId.value = existing.id;
      pickerOpen.value = false;
      expand();
      return existing;
    }
    const tabId = createSpaceTabId("browser");
    const tab: SpaceTab = { id: tabId, kind: "browser", guestId: id };
    tabs.value = [...tabs.value, tab];
    activeTabId.value = tab.id;
    pickerOpen.value = false;
    expand();
    return tab;
  }

  function closeTab(id: string): SpaceTab | null {
    const closed = tabs.value.find((tab) => tab.id === id) ?? null;
    const next = tabs.value.filter((tab) => tab.id !== id);
    tabs.value = next;
    if (activeTabId.value === id) {
      activeTabId.value = next[next.length - 1]?.id ?? null;
    }
    if (next.length === 0) {
      pickerOpen.value = false;
      collapsed.value = false;
    }
    return closed;
  }

  function openPicker(): void {
    pickerOpen.value = true;
    if (tabs.value.length === 0) {
      activeTabId.value = null;
    }
    expand();
  }

  function closePicker(): void {
    pickerOpen.value = false;
    if (tabs.value.length === 0) {
      activeTabId.value = null;
    }
  }

  /**
   * 硬清：丢掉全部 tabs（仅特殊路径用）。关列请用 collapse。
   * 返回被清掉的 tabs（供 caller stop preview / destroy guest）。
   */
  function closeAll(): SpaceTab[] {
    const closed = [...tabs.value];
    tabs.value = [];
    activeTabId.value = null;
    pickerOpen.value = false;
    collapsed.value = false;
    return closed;
  }

  return {
    tabs,
    activeTabId,
    activeTab,
    spaceOpen,
    pickerOpen,
    collapsed,
    setActive,
    addTab,
    openOrFocus,
    openOrFocusAgentGuest,
    closeTab,
    openPicker,
    closePicker,
    collapse,
    expand,
    closeAll,
  };
}

export type InteractionSpaces = ReturnType<typeof useInteractionSpaces>;
