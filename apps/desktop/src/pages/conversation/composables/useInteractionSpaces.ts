import {
  computed,
  getCurrentInstance,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type Ref,
} from "vue";

import {
  readInteractionSpaceSnapshot,
  writeInteractionSpaceSnapshot,
} from "../model/space/interaction-spaces-store";
import {
  AGENT_GUEST_BROWSER_ID,
  createSpaceTabId,
  guestIdForSpaceTab,
  humanBrowserGuestId,
  isSidebarBrowserGuestId,
  withGuestPageTitle,
  type SpaceKind,
  type SpaceTab,
} from "../model/space/space-kinds";
import { reclaimGuestBrowserOwner } from "../model/guest-browser-owner";

export type OpenSpaceOpts = {
  recipeId?: string;
  /** 为 true 时即使已有同 kind 也再开一页（经新建选择器）。 */
  forceNew?: boolean;
  /** 人工 browser：picker omnibox 解析后的种子 URL。 */
  initialUrl?: string;
};

function persistKey(visitId: Ref<string> | string | undefined): string {
  if (!visitId) return "";
  return typeof visitId === "string" ? visitId.trim() : visitId.value.trim();
}

/**
 * 单聊 / 群聊各持一份：互动列多 Tab（工作区 / 预览 / 日常任务 / 浏览器）。
 * workspace、routines、Agent browser 默认同 kind 单例；人工 browser（forceNew）独立页（可带 initialUrl）；
 * preview 按 recipeId 复用。
 * 关列 = collapse（保留 tabs），不是清空；再开可还原。
 * 传入 visitId 时按 visit 落快照：线程卸载 / 群切走再进仍恢复右侧 Tab。
 */
export function useInteractionSpaces(visitId?: Ref<string> | string) {
  const initial = readInteractionSpaceSnapshot(persistKey(visitId));
  const tabs: Ref<SpaceTab[]> = ref(initial?.tabs ?? []);
  const activeTabId = ref<string | null>(initial?.activeTabId ?? null);
  /** 空态时展示「新建类型」落地页，而非立刻关列。 */
  const pickerOpen = ref(initial?.pickerOpen ?? false);
  /** 用户关掉互动列：只藏列，tabs 仍在（会话内持久）。 */
  const collapsed = ref(initial?.collapsed ?? false);

  // 还原时把 guest 认领回本 visit，避免被其它线程的 owner 表挡住
  if (initial?.tabs.length) {
    const vid = persistKey(visitId);
    for (const tab of initial.tabs) {
      const gid = guestIdForSpaceTab(tab);
      if (gid && vid) reclaimGuestBrowserOwner(gid, vid);
    }
  }

  function save(): void {
    const vid = persistKey(visitId);
    if (!vid) return;
    writeInteractionSpaceSnapshot(vid, {
      tabs: tabs.value,
      activeTabId: activeTabId.value,
      pickerOpen: pickerOpen.value,
      collapsed: collapsed.value,
    });
  }

  // sync：卸载再挂时必须立刻落盘，不能等微任务
  watch([tabs, activeTabId, pickerOpen, collapsed], save, { deep: true, flush: "sync" });

  // visitId 变化（少见）：换成该 visit 的快照
  if (visitId && typeof visitId !== "string") {
    watch(
      () => visitId.value.trim(),
      (next, prev) => {
        if (!next || next === prev) return;
        const snap = readInteractionSpaceSnapshot(next);
        tabs.value = snap?.tabs ?? [];
        activeTabId.value = snap?.activeTabId ?? null;
        pickerOpen.value = snap?.pickerOpen ?? false;
        collapsed.value = snap?.collapsed ?? false;
        for (const tab of tabs.value) {
          const gid = guestIdForSpaceTab(tab);
          if (gid) reclaimGuestBrowserOwner(gid, next);
        }
      },
    );
  }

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
    /** 选择器新建 browser → 独立 guest（可带 omnibox 种子）；Agent openOrFocus → agent-active */
    const guestId =
      kind === "browser"
        ? opts?.forceNew
          ? humanBrowserGuestId(id)
          : AGENT_GUEST_BROWSER_ID
        : undefined;
    const seed =
      kind === "browser" && typeof opts?.initialUrl === "string"
        ? opts.initialUrl.trim()
        : "";
    const tab: SpaceTab = {
      id,
      kind,
      recipeId: opts?.recipeId,
      guestId,
      ...(seed ? { initialUrl: seed } : {}),
    };
    tabs.value = [...tabs.value, tab];
    activeTabId.value = tab.id;
    pickerOpen.value = false;
    expand();
    const vid = persistKey(visitId);
    const gid = guestIdForSpaceTab(tab);
    if (vid && gid) reclaimGuestBrowserOwner(gid, vid);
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
    // Agent 池或人工 browser-*：侧栏同一套，focus 时复用 / 新建 Space Tab
    if (!id || !isSidebarBrowserGuestId(id)) {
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
    const vid = persistKey(visitId);
    if (vid) reclaimGuestBrowserOwner(id, vid);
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

  /** guest page-title-updated → 对应 browser/preview Tab 条文案 */
  function applyGuestPageTitle(guestId: string, title: string | undefined | null): void {
    const next = withGuestPageTitle(tabs.value, guestId, title);
    if (next !== tabs.value) tabs.value = next;
  }

  // 仅在组件 setup 内绑 IPC；单测直接调 useInteractionSpaces 时无实例，跳过
  if (getCurrentInstance()) {
    let unsubGuestState: (() => void) | null = null;
    onMounted(() => {
      unsubGuestState =
        window.agentUp?.onGuestBrowserState?.((state) => {
          if (!state?.id) return;
          applyGuestPageTitle(state.id, state.title);
        }) ?? null;
    });
    onBeforeUnmount(() => {
      unsubGuestState?.();
      unsubGuestState = null;
    });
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
    applyGuestPageTitle,
  };
}

export type InteractionSpaces = ReturnType<typeof useInteractionSpaces>;
