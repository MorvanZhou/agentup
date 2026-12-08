import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const {
  clampGuestBounds,
  isIgnorableGuestLoadError,
  normalizeGuestBrowserUrl,
  shouldSkipPlaceholderBlankNavigate,
  shouldSkipAgentBlankNavigate,
  shouldBlockGuestKeyInput,
} = createRequire(import.meta.url)("../../electron/guest-browser/url.cjs") as {
  clampGuestBounds(raw: {
    x?: unknown;
    y?: unknown;
    width?: unknown;
    height?: unknown;
  }): { x: number; y: number; width: number; height: number };
  isIgnorableGuestLoadError(error: unknown): boolean;
  normalizeGuestBrowserUrl(
    raw: string,
    opts?: { isFileAllowed?: (filePath: string) => boolean },
  ): { ok: true; url: string } | { ok: false; error: string };
  shouldSkipPlaceholderBlankNavigate(currentUrl: string, nextUrl: string): boolean;
  shouldSkipAgentBlankNavigate(currentUrl: string, nextUrl: string): boolean;
  shouldBlockGuestKeyInput(humanControl: boolean, inputType?: string): boolean;
};

describe("normalizeGuestBrowserUrl", () => {
  it("allows http(s) and about:blank", () => {
    expect(normalizeGuestBrowserUrl("https://example.com/a").ok).toBe(true);
    expect(normalizeGuestBrowserUrl("http://127.0.0.1:4173/").ok).toBe(true);
    expect(normalizeGuestBrowserUrl("about:blank")).toEqual({ ok: true, url: "about:blank" });
  });

  it("rejects unsupported schemes", () => {
    expect(normalizeGuestBrowserUrl("javascript:alert(1)").ok).toBe(false);
    expect(normalizeGuestBrowserUrl("data:text/html,hi").ok).toBe(false);
  });

  it("gates file: via isFileAllowed", () => {
    const denied = normalizeGuestBrowserUrl("file:///tmp/secret.txt", {
      isFileAllowed: () => false,
    });
    expect(denied.ok).toBe(false);
    const allowed = normalizeGuestBrowserUrl("file:///tmp/ok.txt", {
      isFileAllowed: () => true,
    });
    expect(allowed.ok).toBe(true);
  });
});

describe("clampGuestBounds", () => {
  it("floors and clamps negatives to zero", () => {
    expect(clampGuestBounds({ x: -1.2, y: 3.9, width: -4, height: 10.1 })).toEqual({
      x: 0,
      y: 3,
      width: 0,
      height: 10,
    });
  });
});

describe("shouldSkipPlaceholderBlankNavigate", () => {
  it("已打开 https 时忽略再次 create(about:blank)（人工 / Agent 同契约）", () => {
    expect(shouldSkipPlaceholderBlankNavigate("https://example.com/", "about:blank")).toBe(true);
    expect(shouldSkipPlaceholderBlankNavigate("http://127.0.0.1:4173/", "about:srcdoc")).toBe(true);
    // 旧名仍指向同一实现
    expect(shouldSkipAgentBlankNavigate("https://example.com/", "about:blank")).toBe(true);
  });

  it("本来就在 blank / 显式换站不跳过", () => {
    expect(shouldSkipPlaceholderBlankNavigate("about:blank", "about:blank")).toBe(false);
    expect(shouldSkipPlaceholderBlankNavigate("https://example.com/", "https://iana.org/")).toBe(
      false,
    );
  });
});

describe("shouldBlockGuestKeyInput", () => {
  it("未接管时挡 keyDown/keyUp/char", () => {
    expect(shouldBlockGuestKeyInput(false, "keyDown")).toBe(true);
    expect(shouldBlockGuestKeyInput(false, "keyUp")).toBe(true);
    expect(shouldBlockGuestKeyInput(false, "char")).toBe(true);
    expect(shouldBlockGuestKeyInput(false, "rawKeyDown")).toBe(true);
  });

  it("已接管或非键盘类型不挡", () => {
    expect(shouldBlockGuestKeyInput(true, "keyDown")).toBe(false);
    expect(shouldBlockGuestKeyInput(false, "mouseDown")).toBe(false);
  });
});

describe("isIgnorableGuestLoadError", () => {
  it("treats ERR_ABORTED from concurrent navigation as ignorable", () => {
    // 浏览器 Tab 连续 create/navigate 时 Electron 会 abort 前一次 about:blank
    expect(
      isIgnorableGuestLoadError({
        code: "ERR_ABORTED",
        errno: -3,
        message: "ERR_ABORTED (-3) loading 'about:blank'",
      }),
    ).toBe(true);
  });

  it("treats ERR_FAILED / connection refused as ignorable so preview IPC does not throw", () => {
    // preview 目标尚未 listen（如 localhost:8777）时不应打成 Uncaught invoke
    expect(
      isIgnorableGuestLoadError({
        code: "ERR_FAILED",
        errno: -2,
        message: "ERR_FAILED (-2) loading 'http://localhost:8777/index.html'",
      }),
    ).toBe(true);
    expect(
      isIgnorableGuestLoadError({
        code: "ERR_CONNECTION_REFUSED",
        errno: -102,
        message: "ERR_CONNECTION_REFUSED",
      }),
    ).toBe(true);
  });

  it("does not ignore unknown load failures", () => {
    expect(isIgnorableGuestLoadError({ code: "ERR_BLOCKED_BY_CLIENT", errno: -20 })).toBe(false);
    expect(isIgnorableGuestLoadError(new Error("disk full"))).toBe(false);
  });
});
