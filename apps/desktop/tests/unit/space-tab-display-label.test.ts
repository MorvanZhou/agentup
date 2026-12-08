import { describe, expect, it } from "vitest";

import {
  spaceTabDisplayLabel,
  withGuestPageTitle,
  type SpaceTab,
} from "../../src/pages/conversation/model/space/space-kinds";

const kindLabel = (kind: SpaceTab["kind"]) =>
  kind === "browser" ? "浏览器" : kind === "preview" ? "预览" : kind;

describe("spaceTabDisplayLabel", () => {
  it("browser / preview 有页面名时用页面名", () => {
    expect(
      spaceTabDisplayLabel({ id: "b1", kind: "browser", title: "小红书" }, kindLabel),
    ).toBe("小红书");
    expect(
      spaceTabDisplayLabel({ id: "p1", kind: "preview", title: "本地预览" }, kindLabel),
    ).toBe("本地预览");
  });

  it("空 title / about:blank 回落种类名", () => {
    expect(spaceTabDisplayLabel({ id: "b1", kind: "browser" }, kindLabel)).toBe("浏览器");
    expect(
      spaceTabDisplayLabel({ id: "b1", kind: "browser", title: "about:blank" }, kindLabel),
    ).toBe("浏览器");
    expect(
      spaceTabDisplayLabel({ id: "b1", kind: "browser", title: "  " }, kindLabel),
    ).toBe("浏览器");
  });

  it("workspace / routines 忽略 title 字段", () => {
    expect(
      spaceTabDisplayLabel({ id: "w1", kind: "workspace", title: "不该显示" }, kindLabel),
    ).toBe("workspace");
  });
});

describe("withGuestPageTitle", () => {
  it("按 guestId 更新匹配的 browser Tab；其它 Tab 不动", () => {
    const tabs: SpaceTab[] = [
      { id: "b1", kind: "browser", guestId: "agent-active" },
      { id: "b2", kind: "browser", guestId: "browser-b2" },
      { id: "w1", kind: "workspace" },
    ];
    const next = withGuestPageTitle(tabs, "agent-active", "Example Domain");
    expect(next[0]).toEqual({
      id: "b1",
      kind: "browser",
      guestId: "agent-active",
      title: "Example Domain",
    });
    expect(next[1]).toBe(tabs[1]);
    expect(next[2]).toBe(tabs[2]);
  });

  it("标题未变时返回原数组引用", () => {
    const tabs: SpaceTab[] = [
      { id: "b1", kind: "browser", guestId: "agent-active", title: "Same" },
    ];
    expect(withGuestPageTitle(tabs, "agent-active", "Same")).toBe(tabs);
  });

  it("空标题清掉 title 字段", () => {
    const tabs: SpaceTab[] = [
      { id: "b1", kind: "browser", guestId: "agent-active", title: "Old" },
    ];
    const next = withGuestPageTitle(tabs, "agent-active", "");
    expect(next[0]).toEqual({ id: "b1", kind: "browser", guestId: "agent-active" });
    expect("title" in next[0]!).toBe(false);
  });
});
