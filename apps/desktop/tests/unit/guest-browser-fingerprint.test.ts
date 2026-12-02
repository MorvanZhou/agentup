/**
 * Guest 表面指纹：UA / Accept-Language / Client Hints / 轻量 init（不含重伪装）。
 */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const {
  resolveGuestChromeUserAgent,
  resolveAcceptLanguage,
  resolveSecChUa,
  resolveSecChUaPlatform,
  guestFingerprintInitSource,
} = createRequire(import.meta.url)("../../electron/guest-browser/guest-fingerprint.cjs") as {
  resolveGuestChromeUserAgent: (opts?: {
    platform?: NodeJS.Platform;
    chromeVersion?: string;
  }) => string;
  resolveAcceptLanguage: (locale?: string) => string;
  resolveSecChUa: (opts?: { chromeVersion?: string }) => string;
  resolveSecChUaPlatform: (platform?: NodeJS.Platform) => string;
  guestFingerprintInitSource: (opts?: {
    locale?: string;
    platform?: NodeJS.Platform;
  }) => string;
};

const HOST = path.resolve(HERE, "../../electron/guest-browser/host.cjs");

describe("guest-browser fingerprint", () => {
  it("UA 去 Electron，对齐平台 Chrome", () => {
    const mac = resolveGuestChromeUserAgent({
      platform: "darwin",
      chromeVersion: "134.0.6998.88",
    });
    expect(mac).toContain("Macintosh");
    expect(mac).toContain("Chrome/134.0.6998.88");
    expect(mac).not.toMatch(/Electron/i);
    expect(mac).not.toMatch(/AgentUp/i);

    const win = resolveGuestChromeUserAgent({ platform: "win32", chromeVersion: "134.0.0.0" });
    expect(win).toContain("Windows NT 10.0");
    expect(win).not.toMatch(/Electron/i);
  });

  it("Accept-Language 与 sec-ch-ua 随 locale / 平台", () => {
    expect(resolveAcceptLanguage("zh-CN")).toContain("zh-CN");
    expect(resolveAcceptLanguage("en-US")).toContain("en-US");
    expect(resolveSecChUa({ chromeVersion: "134.0.0.0" })).toContain('"Google Chrome";v="134"');
    expect(resolveSecChUaPlatform("darwin")).toBe('"macOS"');
    expect(resolveSecChUaPlatform("win32")).toBe('"Windows"');
  });

  it("init 脚本带 webdriver/languages 标记且可幂等", () => {
    const src = guestFingerprintInitSource({ locale: "zh-CN", platform: "darwin" });
    expect(src).toContain("__agentupGuestFingerprint");
    expect(src).toContain("webdriver");
    expect(src).toContain("zh-CN");
    expect(src).toContain("MacIntel");
  });

  it("host 对 session 应用指纹并灌入 theater 注入", () => {
    const fs = createRequire(import.meta.url)("node:fs") as typeof import("node:fs");
    const src = fs.readFileSync(HOST, "utf8");
    expect(src).toContain("applyGuestSessionFingerprint");
    expect(src).toContain("guestFingerprintInitSource");
    expect(src).toContain("fingerprintInit");
  });
});
