import { expect, it } from "vitest";

import {
  RIGHT_PANE_SHELL_CLASS,
  SPACE_SHELL_CLASS,
  SPACE_SHELL_FULL_CLASS,
} from "../../src/pages/conversation/components/chat-main/space/space-shell.js";

it("anchors the resize handle on the pane edge above the thread column", () => {
  // 桌面端须 relative：static 时 absolute 拖条会锚到整行左缘，边界拖不动
  expect(SPACE_SHELL_CLASS).toContain("min-[730px]:relative");
  expect(SPACE_SHELL_CLASS).not.toContain("min-[730px]:static");
  // 须高于 ChatPane spaceOpen 时对话列的 z-30，否则把手半幅被盖住
  expect(SPACE_SHELL_CLASS).toContain("z-40");
  expect(RIGHT_PANE_SHELL_CLASS).toBe(SPACE_SHELL_CLASS);
});

it("full-view shell spans the conversation row without a fixed side width", () => {
  expect(SPACE_SHELL_FULL_CLASS).toContain("inset-x-0");
  expect(SPACE_SHELL_FULL_CLASS).toContain("w-full");
  expect(SPACE_SHELL_FULL_CLASS).toContain("min-[730px]:flex-1");
  // 窄窗叠层与 fullView 共用拉满类，断点与 SPACE_SPLIT_MIN_VIEWPORT 一致
  expect(SPACE_SHELL_CLASS).toContain("min-[730px]:relative");
});
