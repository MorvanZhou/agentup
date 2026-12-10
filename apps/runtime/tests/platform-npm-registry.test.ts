import { afterEach, expect, it } from "vitest";

import {
  CHINA_FRIENDLY_TIME_ZONES,
  NPMJS_REGISTRY,
  NPMMIRROR_REGISTRY,
  resolvePreferredPlatformNpmRegistry,
  shouldFallbackPlatformNpmRegistry,
} from "../src/session/mcp/platform-npm-registry.js";

afterEach(() => {
  delete process.env.AGENTUP_NPM_REGISTRY;
  delete process.env.AGENTUP_UI_LOCALE;
});

it("环境覆盖 AGENTUP_NPM_REGISTRY 优先于地区偏好", () => {
  expect(
    resolvePreferredPlatformNpmRegistry({
      env: { AGENTUP_NPM_REGISTRY: "https://corp.example/npm/" },
      uiLocale: "zh",
      timeZone: "Asia/Shanghai",
    }),
  ).toBe("https://corp.example/npm");
});

it("zh 界面或中国时区首选 npmmirror", () => {
  expect(
    resolvePreferredPlatformNpmRegistry({
      env: {},
      uiLocale: "zh",
      timeZone: "America/Los_Angeles",
    }),
  ).toBe(NPMMIRROR_REGISTRY);
  expect(
    resolvePreferredPlatformNpmRegistry({
      env: {},
      uiLocale: "en",
      timeZone: "Asia/Shanghai",
    }),
  ).toBe(NPMMIRROR_REGISTRY);
  expect(CHINA_FRIENDLY_TIME_ZONES.has("Asia/Hong_Kong")).toBe(true);
});

it("海外 en + 非中国时区首选官方 npmjs", () => {
  expect(
    resolvePreferredPlatformNpmRegistry({
      env: {},
      uiLocale: "en",
      timeZone: "America/New_York",
    }),
  ).toBe(NPMJS_REGISTRY);
});

it("读 AGENTUP_UI_LOCALE 作界面语言回落", () => {
  expect(
    resolvePreferredPlatformNpmRegistry({
      env: { AGENTUP_UI_LOCALE: "zh" },
      timeZone: "UTC",
    }),
  ).toBe(NPMMIRROR_REGISTRY);
});

it("镜像 403 / 网络类错误应回落官方；已是官方则不再回落", () => {
  expect(
    shouldFallbackPlatformNpmRegistry(new Error("npm error 403 Forbidden"), NPMMIRROR_REGISTRY),
  ).toBe(true);
  expect(
    shouldFallbackPlatformNpmRegistry(new Error("ECONNRESET"), NPMMIRROR_REGISTRY),
  ).toBe(true);
  expect(
    shouldFallbackPlatformNpmRegistry(new Error("npm error 403 Forbidden"), NPMJS_REGISTRY),
  ).toBe(false);
});
