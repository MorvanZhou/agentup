/**
 * Agent Guest 多 Tab：与 system browser_tabs 对齐的纯逻辑。
 */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const {
  AGENT_TAB_ID,
  formatAgentTabsListText,
  isAgentGuestId,
  isHumanBrowserGuestId,
  isSidebarBrowserGuestId,
  isTheaterGuestRole,
  newAgentTabId,
  nextCurrentAfterClose,
  registerAgentTabId,
  removeAgentTabId,
  resolveAgentTabSelect,
  resolveWindowOpenCoalesce,
} = createRequire(import.meta.url)("../../electron/guest-browser/agent-tabs.cjs") as {
  AGENT_TAB_ID: string;
  formatAgentTabsListText: (
    tabs: { id: string; url?: string; title?: string }[],
    currentId: string,
  ) => string;
  isAgentGuestId: (id: string | null | undefined) => boolean;
  isHumanBrowserGuestId: (id: string | null | undefined) => boolean;
  isSidebarBrowserGuestId: (id: string | null | undefined) => boolean;
  isTheaterGuestRole: (role: string | null | undefined, id: string | null | undefined) => boolean;
  newAgentTabId: () => string;
  nextCurrentAfterClose: (
    tabIdsBefore: string[],
    closedId: string,
    currentId: string,
  ) => string;
  registerAgentTabId: (tabIds: string[], id: string) => string[];
  removeAgentTabId: (tabIds: string[], id: string) => string[];
  resolveAgentTabSelect: (
    tabIds: string[],
    currentId: string,
    index: unknown,
  ) => { ok: true; id: string } | { ok: false; error: string };
  resolveWindowOpenCoalesce: (
    recent: { id: string; url: string; at: number } | null | undefined,
    nextUrl: string,
    now?: number,
  ) => { coalesce: false } | { coalesce: true; navigateTo?: string };
};

describe("guest-browser agent-tabs", () => {
  it("识别 agent-active、agent-scope-* 与 agent-tab-*", () => {
    expect(isAgentGuestId(AGENT_TAB_ID)).toBe(true);
    expect(isAgentGuestId("agent-tab-abc")).toBe(true);
    expect(isAgentGuestId("agent-scope-weather-abcd1234")).toBe(true);
    expect(isAgentGuestId("browser-browser-1")).toBe(false);
    expect(newAgentTabId().startsWith("agent-tab-")).toBe(true);
  });

  it("剧场 role 门控：仅 Agent 系；人工 role=human 恒 false（adopted 由宿主 entry 另判）", () => {
    expect(isTheaterGuestRole("agent", AGENT_TAB_ID)).toBe(true);
    expect(isTheaterGuestRole(undefined, "agent-tab-1")).toBe(true);
    expect(isTheaterGuestRole("human", "browser-browser-1")).toBe(false);
    expect(isTheaterGuestRole("preview", "preview-r1")).toBe(false);
    expect(isTheaterGuestRole("human", AGENT_TAB_ID)).toBe(false);
  });

  it("侧栏操作池含人工 browser-*；register 不再丢弃人手 Tab", () => {
    expect(isHumanBrowserGuestId("browser-browser-1")).toBe(true);
    expect(isSidebarBrowserGuestId("browser-browser-1")).toBe(true);
    expect(isSidebarBrowserGuestId("preview-x")).toBe(false);
    expect(registerAgentTabId([AGENT_TAB_ID], "browser-browser-1")).toEqual([
      AGENT_TAB_ID,
      "browser-browser-1",
    ]);
  });

  it("register / select / close 回落当前页", () => {
    let ids = [AGENT_TAB_ID];
    ids = registerAgentTabId(ids, "agent-tab-1");
    ids = registerAgentTabId(ids, "agent-tab-1");
    expect(ids).toEqual([AGENT_TAB_ID, "agent-tab-1"]);
    expect(resolveAgentTabSelect(ids, AGENT_TAB_ID, 1)).toEqual({
      ok: true,
      id: "agent-tab-1",
    });
    expect(resolveAgentTabSelect(ids, AGENT_TAB_ID, 9).ok).toBe(false);
    expect(nextCurrentAfterClose(ids, "agent-tab-1", "agent-tab-1")).toBe(AGENT_TAB_ID);
    expect(removeAgentTabId(ids, "agent-tab-1")).toEqual([AGENT_TAB_ID]);
  });

  it("list 文案标记 current", () => {
    const text = formatAgentTabsListText(
      [
        { id: AGENT_TAB_ID, url: "https://a.example/", title: "A" },
        { id: "agent-tab-2", url: "https://b.example/", title: "B" },
      ],
      "agent-tab-2",
    );
    expect(text).toContain("(current) [agent-tab-2]");
    expect(text).toContain("[agent-active]");
    expect(text).not.toContain("guest single tab");
  });

  it("同一次点击连发 window.open 合并为一页（B 站 JS + target=_blank）", () => {
    const t0 = 1_000_000;
    const recent = { id: "agent-tab-1", url: "about:blank", at: t0 };
    expect(resolveWindowOpenCoalesce(recent, "https://www.bilibili.com/video/BV1", t0 + 100)).toEqual(
      {
        coalesce: true,
        navigateTo: "https://www.bilibili.com/video/BV1",
      },
    );
    const withUrl = {
      id: "agent-tab-1",
      url: "https://www.bilibili.com/video/BV1/?spm_id_from=333.1007",
      at: t0,
    };
    expect(
      resolveWindowOpenCoalesce(
        withUrl,
        "https://www.bilibili.com/video/BV1/?spm_id_from=other",
        t0 + 200,
      ),
    ).toEqual({ coalesce: true });
    expect(
      resolveWindowOpenCoalesce(withUrl, "https://www.bilibili.com/video/BV2", t0 + 10_000),
    ).toEqual({ coalesce: false });
  });
});
