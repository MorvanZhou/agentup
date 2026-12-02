import { expect, it } from "vitest";

import {
  clearSpaceFullView,
  createSpaceFullViewState,
  exitSpaceFullViewForResize,
  toggleSpaceFullView,
} from "../../src/pages/conversation/model/layout/space-full-view.js";

it("toggles into full view and remembers the width before expand", () => {
  const entered = toggleSpaceFullView(createSpaceFullViewState(), 320);
  expect(entered.next).toEqual({ full: true, widthBefore: 320 });
  expect(entered.restoreWidth).toBeNull();
});

it("toggles out of full view and restores the width from before expand", () => {
  const full = toggleSpaceFullView(createSpaceFullViewState(), 320).next;
  const exited = toggleSpaceFullView(full, 900);
  expect(exited.next).toEqual({ full: false, widthBefore: null });
  expect(exited.restoreWidth).toBe(320);
});

it("clears full view without restoring a width (close column / leave session)", () => {
  const full = toggleSpaceFullView(createSpaceFullViewState(), 280).next;
  expect(clearSpaceFullView(full)).toEqual({ full: false, widthBefore: null });
});

it("exits full view for resize from the visual full width", () => {
  const full = toggleSpaceFullView(createSpaceFullViewState(), 280).next;
  const resized = exitSpaceFullViewForResize(full, 1000);
  expect(resized.next).toEqual({ full: false, widthBefore: null });
  expect(resized.startWidth).toBe(1000);
});

it("ignores re-enter while already full", () => {
  const full = toggleSpaceFullView(createSpaceFullViewState(), 300).next;
  // 再 toggle 应还原，而不是用当前视觉宽覆盖 widthBefore
  const exited = toggleSpaceFullView(full, 999);
  expect(exited.restoreWidth).toBe(300);
});
