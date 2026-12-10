import { createRequire } from "node:module";
import { expect, it } from "vitest";

const { formatMenuCopy, localeFromSystemTag, menuCopy, normalizeUiLocale } = createRequire(
  import.meta.url,
)("../../electron/ui/menu-i18n.cjs") as {
  formatMenuCopy: (template: string, vars: Record<string, string>) => string;
  localeFromSystemTag: (appLocale: unknown) => "zh" | "en";
  menuCopy: (locale: unknown) => { checkForUpdates: string; developer: string; showApp: string };
  normalizeUiLocale: (raw: unknown) => "zh" | "en" | null;
};

it("normalizeUiLocale 只接受 zh|en", () => {
  expect(normalizeUiLocale("zh")).toBe("zh");
  expect(normalizeUiLocale("en")).toBe("en");
  expect(normalizeUiLocale("ja")).toBeNull();
  expect(normalizeUiLocale(undefined)).toBeNull();
});

it("localeFromSystemTag 按 zh* 归中文", () => {
  expect(localeFromSystemTag("zh-CN")).toBe("zh");
  expect(localeFromSystemTag("zh-TW")).toBe("zh");
  expect(localeFromSystemTag("en-US")).toBe("en");
  expect(localeFromSystemTag("")).toBe("en");
});

it("menuCopy 缺省回落中文", () => {
  expect(menuCopy("zh").checkForUpdates).toBe("检查更新…");
  expect(menuCopy("en").developer).toBe("Developer");
  expect(menuCopy("ja").developer).toBe("开发");
});

it("formatMenuCopy 替换产品名", () => {
  expect(formatMenuCopy(menuCopy("zh").showApp, { name: "AgentUp" })).toBe("显示 AgentUp");
  expect(formatMenuCopy(menuCopy("en").showApp, { name: "AgentUp" })).toBe("Show AgentUp");
});
