/**
 * Guest agent-focus 门控：仅真 Browser Use 工具路径通知打开侧栏；
 * MCP 预热 POST /ensure 不得抢开互动列。
 * 人眼切 Tab ≠ adopt；剧场仅 Agent 系或 entry.adopted。
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GUEST = path.resolve(HERE, "../../electron/guest-browser");
const SRC = path.resolve(HERE, "../../src/pages/conversation/components/chat-main");
const read = (name: string) => fs.readFileSync(path.join(GUEST, name), "utf8");
const readSrc = (rel: string) => fs.readFileSync(path.join(SRC, rel), "utf8");
const requireGuest = createRequire(import.meta.url);

describe("guest-browser agent-focus", () => {
  const tools = read("host-agent-tools.cjs");
  const control = read("host-control.cjs");
  const views = read("host-views.cjs");

  it("ensureAgentTab 默认不 focus；仅 opts.focus===true 才发 agent-focus", () => {
    expect(tools).toContain("const focus = opts && opts.focus === true");
    expect(tools).toContain('if (focus) {\n      ctx.deps.sendToRenderer("agentup:guest-browser-agent-focus"');
    // 禁止旧「每次 ensure 都 focus」
    expect(tools).not.toMatch(
      /async function ensureAgentTab\(\) \{\s*[\s\S]*?sendToRenderer\("agentup:guest-browser-agent-focus"/,
    );
  });

  it("selectAgentGuest 只查 state，不 adopt / 不灌剧场", async () => {
    const { attachGuestAgentTools } = requireGuest(
      "../../electron/guest-browser/host-agent-tools.cjs",
    ) as {
      attachGuestAgentTools: (ctx: Record<string, unknown>) => void;
    };
    const remembered: string[] = [];
    const theaterIds: string[] = [];
    const remyTabs = { tabIds: ["agent-tab-1"], currentId: "agent-active" };
    const roomTabs = { tabIds: [] as string[], currentId: "" };
    const scopeTabs = new Map<string, { tabIds: string[]; currentId: string }>([
      ["room:remy", remyTabs],
      ["room", roomTabs],
    ]);
    const humanWc = { isDestroyed: () => false };
    const humanEntry = {
      scope: "room",
      role: "human",
      adopted: false,
      view: { webContents: humanWc },
    };
    const ctx: Record<string, unknown> = {
      entries: new Map<string, { scope: string; role?: string; adopted?: boolean; view: { webContents: { isDestroyed: () => boolean } } }>([
        ["agent-tab-1", { scope: "room:remy", role: "agent", adopted: false, view: { webContents: humanWc } }],
        ["browser-browser-1", humanEntry],
      ]),
      scopeTabs,
      scopeOfGuest: (id: string) =>
        id === "agent-tab-1" ? "room:remy" : id === "browser-browser-1" ? "room" : "",
      scopeKey: (s: string) => s || "",
      rememberAgentTab: (id: string) => {
        remembered.push(id);
      },
      getScopeTabs: (scope?: string) => scopeTabs.get(scope || "") || remyTabs,
      writeStateFile: async () => {},
      writeHumanControl: async () => {},
      injectTheater: (wc: unknown) => {
        theaterIds.push(wc === humanWc ? "hit" : "other");
      },
      agentHumanControl: false,
      cdpRelay: null,
      deps: { sendToRenderer: () => {} },
      getState: (id: string) => ({ id, url: "https://example.com" }),
    };
    attachGuestAgentTools(ctx);
    const select = ctx.selectAgentGuest as (id: string) => Promise<{ id: string }>;
    await expect(select("agent-tab-1")).resolves.toEqual({
      id: "agent-tab-1",
      url: "https://example.com",
    });
    await expect(select("browser-browser-1")).resolves.toEqual({
      id: "browser-browser-1",
      url: "https://example.com",
    });
    // UI 切 Tab ≠ 接管：不得 remember / 灌剧场 / 改 current
    expect(remembered).toEqual([]);
    expect(theaterIds).toEqual([]);
    expect(humanEntry.adopted).toBe(false);
    expect(roomTabs.currentId).toBe("");
    expect(remyTabs.currentId).toBe("agent-active");
    await expect(select("preview-x")).rejects.toThrow(/not a sidebar browser tab/);
  });

  it("adoptSidebarGuest 才标 adopted 并灌剧场；tabs select 走 adopt", async () => {
    const { attachGuestAgentTools } = requireGuest(
      "../../electron/guest-browser/host-agent-tools.cjs",
    ) as {
      attachGuestAgentTools: (ctx: Record<string, unknown>) => void;
    };
    const theaterCalls: string[] = [];
    const remyTabs = { tabIds: ["agent-active"] as string[], currentId: "agent-active" };
    const roomTabs = { tabIds: [] as string[], currentId: "" };
    const scopeTabs = new Map<string, { tabIds: string[]; currentId: string }>([
      ["room:remy", remyTabs],
      ["room", roomTabs],
    ]);
    const humanWc = { isDestroyed: () => false };
    const humanEntry = {
      scope: "room",
      role: "human",
      adopted: false,
      view: { webContents: humanWc },
    };
    const ctx: Record<string, unknown> = {
      entries: new Map<string, { scope: string; role?: string; adopted?: boolean; view: { webContents: { isDestroyed: () => boolean } } }>([
        ["agent-active", { scope: "room:remy", role: "agent", adopted: false, view: { webContents: humanWc } }],
        ["browser-browser-1", humanEntry],
      ]),
      scopeTabs,
      scopeOfGuest: (id: string) =>
        id === "agent-active" ? "room:remy" : id === "browser-browser-1" ? "room" : "",
      scopeKey: (s: string) => s || "",
      rememberAgentTab: (id: string, scope?: string) => {
        const key = typeof scope === "string" ? scope : "";
        const st = scopeTabs.get(key) || remyTabs;
        if (!st.tabIds.includes(id)) st.tabIds.push(id);
        st.currentId = id;
      },
      getScopeTabs: (scope?: string) => scopeTabs.get(scope || "") || remyTabs,
      writeStateFile: async () => {},
      writeHumanControl: async () => {},
      injectTheater: () => {
        theaterCalls.push("theater");
      },
      agentHumanControl: false,
      cdpRelay: null,
      deps: { sendToRenderer: () => {} },
      getState: (id: string) => ({ id, url: "https://example.com", title: "" }),
      ensureAgentTab: async () => {},
      listAgentTabStates: () => [
        { id: "agent-active", url: "about:blank", title: "" },
        { id: "browser-browser-1", url: "https://example.com", title: "" },
      ],
      currentAgentId: () => roomTabs.currentId || "agent-active",
    };
    attachGuestAgentTools(ctx);
    const adopt = ctx.adoptSidebarGuest as (id: string, scope: string) => Promise<unknown>;
    await adopt("browser-browser-1", "room");
    expect(humanEntry.adopted).toBe(true);
    expect(theaterCalls).toEqual(["theater"]);
    expect(roomTabs.tabIds).toContain("browser-browser-1");
    expect(roomTabs.currentId).toBe("browser-browser-1");
    // 同群 private scope 同步 current
    expect(remyTabs.currentId).toBe("browser-browser-1");

    // tabs select 走 adopt（源码契约）
    expect(tools).toContain('if (action === "select")');
    expect(tools).toContain("await ctx.adoptSidebarGuest(resolved.id, scope)");
    expect(tools).toContain("entry.adopted = true");
    expect(tools).toContain("切 Tab ≠ 接管");
  });

  it("POST /ensure 不带 focus；navigate/act/snapshot 等真工具带 focus", () => {
    expect(control).toContain('if (req.method === "POST" && url.pathname === "/ensure")');
    // runtime/文档契约是 /navigate；勿再只挂 /ctx.navigate（会 404）
    expect(control).toContain('url.pathname === "/navigate"');
    expect(control).toContain("await ctx.ensureAgentTab({ scope })");
    expect(control).toContain("await ctx.ensureAgentTab({ focus: true, scope })");
    expect(tools).toContain("await ctx.ensureAgentTab({ focus: true, scope: rawScope })");
  });

  it("可忽略的 load 错误静默吞掉，不打「可忽略」日志", () => {
    expect(views).toContain("if (isIgnorableGuestLoadError(error)) return;");
    expect(views).not.toContain("guest-browser load 可忽略");
  });

  it("页脚本按 role/adopted 分流：未 adopt 的人工只指纹；禁止用 operable 池当剧场条件", () => {
    expect(views).toContain("function injectPageScripts");
    expect(views).toContain("isTheaterGuestRole");
    expect(views).toContain("entry?.adopted === true");
    expect(views).toContain("injectFingerprintOnly");
    expect(views).toContain("shouldSkipPlaceholderBlankNavigate");
    // 禁止旧「凡 dom-ready 一律 injectTheater」与「进池即剧场」
    expect(views).not.toMatch(/dom-ready", \(\) => ctx\.injectTheater\(wc\)/);
    expect(views).not.toContain("isGuestInOperablePool(id)");
    expect(views).toContain("nudgeTheaterTake");
  });

  it("Thread 不再把 activeGuestId watch 成 guestBrowserSelectAgent", () => {
    const agent = readSrc("single/AgentThread.vue");
    const group = readSrc("group/GroupThread.vue");
    expect(agent).not.toMatch(/watch\(activeGuestId[\s\S]*?guestBrowserSelectAgent/);
    expect(group).not.toMatch(/watch\(activeGuestId[\s\S]*?guestBrowserSelectAgent/);
    expect(agent).not.toContain("guestBrowserSelectAgent");
    expect(group).not.toContain("guestBrowserSelectAgent");
  });

  it("window.open 对 Agent 开新 Tab；控制面有 /tabs", () => {
    expect(views).toContain("function handleWindowOpen");
    expect(views).toContain("agentup:guest-browser-tab-opened");
    expect(control).toContain('url.pathname === "/tabs"');
    expect(tools).toContain("function tabsOnAgent");
    expect(views).toContain("resolveWindowOpenCoalesce");
    // 同步占位：防两次 open 在 await create 前都看不到 recent
    expect(views).toContain("同步占位");
    expect(views).toContain("ctx.recentWindowOpenByOpener.set(openerId");
    expect(views).not.toContain("弹窗改当前 Tab 导航，避免另开未托管窗");
  });
});
