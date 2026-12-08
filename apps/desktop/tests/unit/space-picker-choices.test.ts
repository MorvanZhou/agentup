import { describe, expect, it } from "vitest";

import {
  isSpacePickerKind,
  SPACE_PICKER_KINDS,
} from "../../src/pages/conversation/model/space/space-picker-choices";

describe("SPACE_PICKER_KINDS", () => {
  it("offers workspace / browser / routines but not preview", () => {
    // 结果预览只由 present_preview 自动开 Tab；browser 在 UI 上走 omnibox
    expect([...SPACE_PICKER_KINDS]).toEqual(["workspace", "browser", "routines"]);
    expect(isSpacePickerKind("preview")).toBe(false);
    expect(isSpacePickerKind("browser")).toBe(true);
  });
});
