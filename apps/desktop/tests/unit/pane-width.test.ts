import { beforeEach, expect, it } from "vitest";

import {
  SIDEBAR_MIN_WIDTH,
  SPACE_SPLIT_MIN_VIEWPORT,
  THREAD_MIN_WIDTH,
  WORKSPACE_DEFAULT_WIDTH,
  clampPaneWidth,
  clampWorkspaceWidth,
  isSpaceOverlayLayout,
  maxSidebarWidth,
  maxWorkspaceWidth,
  rememberWorkspaceLayout,
  rememberWorkspaceWidth,
  resolveWorkspaceWidth,
} from "../../src/pages/conversation/model/layout/pane-width.js";

beforeEach(() => {
  localStorage.clear();
});

it("clamps pane widths to min and max", () => {
  expect(clampPaneWidth(100, 192, 400)).toBe(192);
  expect(clampPaneWidth(500, 192, 400)).toBe(400);
  expect(clampPaneWidth(250.6, 192, 400)).toBe(251);
  expect(clampPaneWidth(Number.NaN, 192, 400)).toBe(192);
});

it("keeps max widths above the mins", () => {
  expect(maxSidebarWidth(200)).toBe(SIDEBAR_MIN_WIDTH);
  expect(maxSidebarWidth(800)).toBe(360);
  expect(maxWorkspaceWidth(800)).toBe(440);
  expect(maxWorkspaceWidth(500)).toBe(500 - THREAD_MIN_WIDTH);
  expect(maxWorkspaceWidth(200)).toBe(0);
});

it("clamps workspace width without eating the thread min", () => {
  expect(clampWorkspaceWidth(400, 800)).toBe(400);
  expect(clampWorkspaceWidth(400, 500)).toBe(500 - THREAD_MIN_WIDTH);
  expect(clampWorkspaceWidth(100, 800)).toBe(224);
});

it("叠层布局与 CSS min-[730px] 对齐：窄窗不按并排给对话列留 THREAD_MIN", () => {
  expect(SPACE_SPLIT_MIN_VIEWPORT).toBe(730);
  expect(isSpaceOverlayLayout(729)).toBe(true);
  expect(isSpaceOverlayLayout(730)).toBe(false);
  // 叠层可吃满容器；并排同宽会被夹到 0
  expect(maxWorkspaceWidth(400, { overlay: true })).toBe(400);
  expect(maxWorkspaceWidth(400)).toBe(400 - THREAD_MIN_WIDTH);
  expect(clampWorkspaceWidth(320, 400, { overlay: true })).toBe(320);
  expect(clampWorkspaceWidth(500, 400, { overlay: true })).toBe(400);
});

it("remembers workspace ratio and restores width for a new container size", () => {
  rememberWorkspaceLayout(400, 1000);
  // 0.4 × 800 = 320，落在可夹紧区间
  expect(resolveWorkspaceWidth(800)).toBe(320);
  // 窗口变宽仍按同一占比
  expect(resolveWorkspaceWidth(1200)).toBe(480);
});

it("falls back to pixel width when only legacy workspaceWidth exists", () => {
  rememberWorkspaceWidth(400);
  expect(resolveWorkspaceWidth(1000)).toBe(400);
});

it("falls back to default width when nothing is stored", () => {
  expect(resolveWorkspaceWidth(1000)).toBe(WORKSPACE_DEFAULT_WIDTH);
});
