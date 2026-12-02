import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const {
  DEFAULT_BROWSER_CONTEXT_ID,
  buildPageTargetInfo,
  handleBrowserLevelMethod,
  stripBrowserContextIdForPage,
} = createRequire(import.meta.url)("../../electron/guest-browser/cdp-protocol.cjs") as {
  DEFAULT_BROWSER_CONTEXT_ID: string;
  buildPageTargetInfo(input: {
    targetId: string;
    title?: string;
    url?: string;
    browserContextId?: string;
    attached?: boolean;
  }): {
    targetId: string;
    type: string;
    title: string;
    url: string;
    attached: boolean;
    browserContextId: string;
  };
  handleBrowserLevelMethod(input: {
    method: string;
    params?: Record<string, unknown>;
    targetId: string;
    pageSessionId: string | null;
    autoAttach: boolean;
    waitForDebuggerOnStart: boolean;
    title: string;
    url: string;
    browserContextId?: string;
    newSessionId: () => string;
  }): {
    handled: boolean;
    result?: unknown;
    error?: string;
    events?: Array<{ method: string; params: Record<string, unknown> }>;
    nextPageSessionId?: string | null;
    nextBrowserSessionId?: string | null;
    nextAutoAttach?: boolean;
    nextWaitForDebuggerOnStart?: boolean;
    navigateUrl?: string | null;
  };
  stripBrowserContextIdForPage(
    method: string,
    params: Record<string, unknown>,
  ): Record<string, unknown>;
};

describe("guest-browser-cdp-protocol", () => {
  it("page targetInfo 带 browserContextId（Playwright assert 需要）", () => {
    const info = buildPageTargetInfo({
      targetId: "t1",
      title: "Hi",
      url: "https://example.com",
    });
    expect(info.browserContextId).toBe(DEFAULT_BROWSER_CONTEXT_ID);
    expect(info.type).toBe("page");
  });

  it("setAutoAttach 首次会 attachedToTarget 并分配 session", () => {
    const out = handleBrowserLevelMethod({
      method: "Target.setAutoAttach",
      params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
      targetId: "agent-page",
      pageSessionId: null,
      autoAttach: false,
      waitForDebuggerOnStart: false,
      title: "",
      url: "about:blank",
      newSessionId: () => "sess-1",
    });
    expect(out.handled).toBe(true);
    expect(out.nextPageSessionId).toBe("sess-1");
    expect(out.nextAutoAttach).toBe(true);
    expect(out.events?.[0]?.method).toBe("Target.attachedToTarget");
    const targetInfo = (out.events?.[0]?.params as { targetInfo: { browserContextId: string } })
      .targetInfo;
    expect(targetInfo.browserContextId).toBe(DEFAULT_BROWSER_CONTEXT_ID);
    expect((out.events?.[0]?.params as { waitingForDebugger: boolean }).waitingForDebugger).toBe(
      true,
    );
  });

  it("setAutoAttach 在已有 session 时仍重发 attachedToTarget（Playwright 重连）", () => {
    let n = 0;
    const out = handleBrowserLevelMethod({
      method: "Target.setAutoAttach",
      params: { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
      targetId: "agent-page",
      pageSessionId: "sess-old",
      autoAttach: true,
      waitForDebuggerOnStart: false,
      title: "",
      url: "about:blank",
      newSessionId: () => `sess-${++n}`,
    });
    expect(out.nextPageSessionId).toBe("sess-1");
    expect(out.events?.[0]?.method).toBe("Target.attachedToTarget");
    expect((out.events?.[0]?.params as { sessionId: string }).sessionId).toBe("sess-1");
  });

  it("attachToBrowserTarget 返回 browser sessionId", () => {
    const out = handleBrowserLevelMethod({
      method: "Target.attachToBrowserTarget",
      params: {},
      targetId: "agent-page",
      pageSessionId: null,
      autoAttach: false,
      waitForDebuggerOnStart: false,
      title: "",
      url: "about:blank",
      newSessionId: () => "browser-sess",
    });
    expect(out.result).toEqual({ sessionId: "browser-sess" });
    expect(out.nextBrowserSessionId).toBe("browser-sess");
  });

  it("createTarget 复用已有 target，已 attach 时不再发 attachedToTarget", () => {
    const out = handleBrowserLevelMethod({
      method: "Target.createTarget",
      params: { url: "about:blank" },
      targetId: "agent-page",
      pageSessionId: "sess-1",
      autoAttach: true,
      waitForDebuggerOnStart: true,
      title: "",
      url: "about:blank",
      newSessionId: () => "sess-2",
    });
    expect(out.result).toEqual({ targetId: "agent-page" });
    expect(out.events ?? []).toEqual([]);
    expect(out.nextPageSessionId).toBe("sess-1");
  });

  it("createTarget 带外站 url 时要求导航到该页", () => {
    const out = handleBrowserLevelMethod({
      method: "Target.createTarget",
      params: { url: "https://tcampos.qq.com" },
      targetId: "agent-page",
      pageSessionId: "sess-1",
      autoAttach: true,
      waitForDebuggerOnStart: false,
      title: "",
      url: "about:blank",
      newSessionId: () => "sess-2",
    });
    expect(out.navigateUrl).toBe("https://tcampos.qq.com");
    expect(out.result).toEqual({ targetId: "agent-page" });
  });

  it("createTarget 在尚未 attach 且 autoAttach 时补发 attachedToTarget", () => {
    const out = handleBrowserLevelMethod({
      method: "Target.createTarget",
      params: { url: "about:blank" },
      targetId: "agent-page",
      pageSessionId: null,
      autoAttach: true,
      waitForDebuggerOnStart: true,
      title: "",
      url: "about:blank",
      newSessionId: () => "sess-new",
    });
    expect(out.nextPageSessionId).toBe("sess-new");
    expect(out.events?.[0]?.method).toBe("Target.attachedToTarget");
  });

  it("closeTarget 成功但不要求导航到 about:blank", () => {
    const out = handleBrowserLevelMethod({
      method: "Target.closeTarget",
      params: { targetId: "agent-page" },
      targetId: "agent-page",
      pageSessionId: "sess-1",
      autoAttach: true,
      waitForDebuggerOnStart: false,
      title: "TcampOS",
      url: "https://tcampos.qq.com/",
      newSessionId: () => "sess-x",
    });
    expect(out.handled).toBe(true);
    expect(out.result).toEqual({ success: true });
    expect(out.navigateUrl).toBeUndefined();
  });

  it("stripBrowserContextIdForPage 去掉 Storage 上的 browserContextId", () => {
    expect(
      stripBrowserContextIdForPage("Storage.getCookies", {
        browserContextId: "x",
        urls: ["https://a.test"],
      }),
    ).toEqual({ urls: ["https://a.test"] });
    expect(stripBrowserContextIdForPage("Page.navigate", { url: "https://a.test", browserContextId: "x" })).toEqual({
      url: "https://a.test",
      browserContextId: "x",
    });
  });
});
