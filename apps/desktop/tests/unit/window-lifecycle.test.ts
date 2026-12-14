import { createRequire } from "node:module";
import { expect, it } from "vitest";

const { shouldHideInsteadOfClose, shouldQuitWhenAllWindowsClosed } = createRequire(import.meta.url)(
  "../../electron/ui/window-lifecycle.cjs",
) as {
  shouldHideInsteadOfClose(platform?: string, isQuitting?: boolean): boolean;
  shouldQuitWhenAllWindowsClosed(platform?: string): boolean;
};

it("macOS 关光窗口不退出，应用留在 Dock", () => {
  expect(shouldQuitWhenAllWindowsClosed("darwin")).toBe(false);
});

it("Windows / Linux 关光窗口则退出", () => {
  expect(shouldQuitWhenAllWindowsClosed("win32")).toBe(true);
  expect(shouldQuitWhenAllWindowsClosed("linux")).toBe(true);
});

it("macOS 用户关窗（⌘W / 红灯）改为隐藏，避免渲染进程冷启", () => {
  expect(shouldHideInsteadOfClose("darwin", false)).toBe(true);
});

it("macOS 正在退出（⌘Q）时允许真关窗", () => {
  expect(shouldHideInsteadOfClose("darwin", true)).toBe(false);
});

it("Windows / Linux 关窗不隐藏，走销毁", () => {
  expect(shouldHideInsteadOfClose("win32", false)).toBe(false);
  expect(shouldHideInsteadOfClose("linux", false)).toBe(false);
});
