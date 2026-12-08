import { afterEach, describe, expect, it } from "vitest";

import { useInteractionSpaces } from "../../src/pages/conversation/composables/useInteractionSpaces";
import { resetInteractionSpacesStore } from "../../src/pages/conversation/model/space/interaction-spaces-store";
import {
  AGENT_GUEST_BROWSER_ID,
  humanBrowserGuestId,
} from "../../src/pages/conversation/model/space/space-kinds";

afterEach(() => {
  resetInteractionSpacesStore();
});

describe("useInteractionSpaces", () => {
  it("opens workspace as a singleton and focuses existing tab", () => {
    const spaces = useInteractionSpaces();
    const first = spaces.openOrFocus("workspace");
    const second = spaces.openOrFocus("workspace");
    expect(second.id).toBe(first.id);
    expect(spaces.tabs.value).toHaveLength(1);
    expect(spaces.activeTabId.value).toBe(first.id);
    expect(spaces.spaceOpen.value).toBe(true);
  });

  it("Agent openOrFocus browser 复用 agent-active 单例", () => {
    const spaces = useInteractionSpaces();
    const first = spaces.openOrFocus("browser");
    const second = spaces.openOrFocus("browser");
    expect(second.id).toBe(first.id);
    expect(spaces.tabs.value).toHaveLength(1);
    expect(first.kind).toBe("browser");
    expect(first.guestId).toBe(AGENT_GUEST_BROWSER_ID);
  });

  it("applyGuestPageTitle 写入 browser Tab 的页面名", () => {
    const spaces = useInteractionSpaces();
    spaces.openOrFocus("browser");
    spaces.applyGuestPageTitle(AGENT_GUEST_BROWSER_ID, "小红书 - 你的生活兴趣社区");
    expect(spaces.tabs.value[0]?.title).toBe("小红书 - 你的生活兴趣社区");
    spaces.applyGuestPageTitle(AGENT_GUEST_BROWSER_ID, "about:blank");
    expect(spaces.tabs.value[0]?.title).toBeUndefined();
  });

  it("选择器新建 browser 是独立 guest，不抢 Agent 活动页", () => {
    const spaces = useInteractionSpaces();
    const agentTab = spaces.openOrFocus("browser");
    const humanTab = spaces.addTab("browser", { forceNew: true });
    expect(spaces.tabs.value).toHaveLength(2);
    expect(agentTab.guestId).toBe(AGENT_GUEST_BROWSER_ID);
    expect(humanTab.guestId).toBe(humanBrowserGuestId(humanTab.id));
    expect(humanTab.guestId).not.toBe(AGENT_GUEST_BROWSER_ID);
    // Agent 再 focus 仍落回 agent-active，不聚焦人工页
    const again = spaces.openOrFocus("browser");
    expect(again.id).toBe(agentTab.id);
    expect(spaces.activeTabId.value).toBe(agentTab.id);
  });

  it("选择器 omnibox 开 browser 时写入 initialUrl 种子", () => {
    const spaces = useInteractionSpaces();
    const tab = spaces.addTab("browser", {
      forceNew: true,
      initialUrl: "https://www.bing.com/search?q=agentup",
    });
    expect(tab.initialUrl).toBe("https://www.bing.com/search?q=agentup");
    expect(tab.guestId).toBe(humanBrowserGuestId(tab.id));
  });

  it("adds a forced-new tab from the type picker", () => {
    const spaces = useInteractionSpaces();
    spaces.openOrFocus("workspace");
    spaces.addTab("workspace", { forceNew: true });
    expect(spaces.tabs.value).toHaveLength(2);
    expect(spaces.tabs.value.every((tab) => tab.kind === "workspace")).toBe(true);
  });

  it("reuses preview tabs by recipeId", () => {
    const spaces = useInteractionSpaces();
    const a = spaces.openOrFocus("preview", { recipeId: "r1" });
    const b = spaces.openOrFocus("preview", { recipeId: "r1" });
    const c = spaces.openOrFocus("preview", { recipeId: "r2" });
    expect(b.id).toBe(a.id);
    expect(c.id).not.toBe(a.id);
    expect(spaces.tabs.value).toHaveLength(2);
  });

  it("closing the last tab closes the space; picker alone keeps it open", () => {
    const spaces = useInteractionSpaces();
    spaces.openPicker();
    expect(spaces.spaceOpen.value).toBe(true);
    expect(spaces.tabs.value).toHaveLength(0);

    const tab = spaces.addTab("routines");
    expect(spaces.pickerOpen.value).toBe(false);
    spaces.closeTab(tab.id);
    expect(spaces.spaceOpen.value).toBe(false);
  });

  it("header open with empty tabs uses picker, not a default workspace tab", () => {
    // 顶栏开互动列：无 Tab → openPicker；不默认塞工作区
    const spaces = useInteractionSpaces();
    spaces.openPicker();
    expect(spaces.tabs.value).toHaveLength(0);
    expect(spaces.pickerOpen.value).toBe(true);
    expect(spaces.spaceOpen.value).toBe(true);
  });

  it("closeAll returns closed tabs for preview stop handling", () => {
    const spaces = useInteractionSpaces();
    spaces.openOrFocus("workspace");
    spaces.openOrFocus("preview", { recipeId: "x" });
    const closed = spaces.closeAll();
    expect(closed.map((tab) => tab.kind).sort()).toEqual(["preview", "workspace"]);
    expect(spaces.spaceOpen.value).toBe(false);
  });

  it("collapse 关列保留 tabs；expand / openOrFocus 再展开", () => {
    const spaces = useInteractionSpaces();
    const browser = spaces.openOrFocus("browser");
    spaces.openOrFocusAgentGuest("agent-tab-demo");
    expect(spaces.tabs.value).toHaveLength(2);
    spaces.collapse();
    expect(spaces.spaceOpen.value).toBe(false);
    expect(spaces.collapsed.value).toBe(true);
    expect(spaces.tabs.value).toHaveLength(2);
    expect(spaces.tabs.value.some((t) => t.id === browser.id)).toBe(true);

    spaces.expand();
    expect(spaces.spaceOpen.value).toBe(true);
    expect(spaces.tabs.value).toHaveLength(2);

    spaces.collapse();
    spaces.openOrFocus("browser");
    expect(spaces.collapsed.value).toBe(false);
    expect(spaces.spaceOpen.value).toBe(true);
    expect(spaces.activeTabId.value).toBe(browser.id);
  });

  it("同 visitId 新实例还原 tabs（模拟线程卸载再挂）", () => {
    const first = useInteractionSpaces("group-1");
    first.openOrFocus("browser");
    first.openOrFocusAgentGuest("agent-tab-keep");
    expect(first.tabs.value).toHaveLength(2);

    const second = useInteractionSpaces("group-1");
    expect(second.tabs.value).toHaveLength(2);
    expect(second.tabs.value.map((t) => t.guestId)).toEqual([
      AGENT_GUEST_BROWSER_ID,
      "agent-tab-keep",
    ]);
    expect(second.spaceOpen.value).toBe(true);
  });
});
