import { describe, expect, it } from "vitest";

import {
  AGENT_GUEST_BROWSER_ID,
  guestCleanupForClosedSpaceTab,
  guestIdForSpaceTab,
  humanBrowserGuestId,
  isAgentBrowserGuestId,
  type SpaceTab,
} from "../../src/pages/conversation/model/space/space-kinds";

describe("guestIdForSpaceTab", () => {
  it("未写 guestId 的 browser 回落 agent-active（Agent 单例）", () => {
    const tab: SpaceTab = { id: "browser-1", kind: "browser" };
    expect(guestIdForSpaceTab(tab)).toBe(AGENT_GUEST_BROWSER_ID);
  });

  it("人工 browser 使用显式 guestId，不复用 agent-active", () => {
    const tab: SpaceTab = {
      id: "browser-9",
      kind: "browser",
      guestId: humanBrowserGuestId("browser-9"),
    };
    expect(guestIdForSpaceTab(tab)).toBe("browser-browser-9");
    expect(guestIdForSpaceTab(tab)).not.toBe(AGENT_GUEST_BROWSER_ID);
  });

  it("maps preview tabs by recipeId", () => {
    const tab: SpaceTab = { id: "preview-1", kind: "preview", recipeId: "r9" };
    expect(guestIdForSpaceTab(tab)).toBe("preview-r9");
  });

  it("returns null for non-guest kinds", () => {
    expect(guestIdForSpaceTab({ id: "w1", kind: "workspace" })).toBeNull();
    expect(guestIdForSpaceTab({ id: "r1", kind: "routines" })).toBeNull();
  });
});

describe("guestCleanupForClosedSpaceTab", () => {
  it("关闭 Agent browser 只藏起 agent-active", () => {
    expect(
      guestCleanupForClosedSpaceTab({
        id: "browser-1",
        kind: "browser",
        guestId: AGENT_GUEST_BROWSER_ID,
      }),
    ).toEqual({ hideId: AGENT_GUEST_BROWSER_ID });
  });

  it("关闭 agent-scope 主 Tab 只藏起，不销毁", () => {
    expect(isAgentBrowserGuestId("agent-scope-weather-abcd1234")).toBe(true);
    expect(
      guestCleanupForClosedSpaceTab({
        id: "browser-scope",
        kind: "browser",
        guestId: "agent-scope-weather-abcd1234",
      }),
    ).toEqual({ hideId: "agent-scope-weather-abcd1234" });
  });

  it("关闭 agent-tab popup 销毁该 guest；isAgentBrowserGuestId 认前缀", () => {
    expect(isAgentBrowserGuestId("agent-tab-xyz")).toBe(true);
    expect(
      guestCleanupForClosedSpaceTab({
        id: "browser-2",
        kind: "browser",
        guestId: "agent-tab-xyz",
      }),
    ).toEqual({ destroyId: "agent-tab-xyz" });
  });

  it("关闭人工 browser 销毁独立 guest", () => {
    expect(
      guestCleanupForClosedSpaceTab({
        id: "browser-9",
        kind: "browser",
        guestId: humanBrowserGuestId("browser-9"),
      }),
    ).toEqual({ destroyId: "browser-browser-9" });
  });

  it("destroys preview guest when closing preview tab", () => {
    expect(
      guestCleanupForClosedSpaceTab({ id: "preview-1", kind: "preview", recipeId: "r9" }),
    ).toEqual({ destroyId: "preview-r9" });
  });

  it("no-ops for workspace / routines", () => {
    expect(guestCleanupForClosedSpaceTab({ id: "w1", kind: "workspace" })).toEqual({});
  });
});
