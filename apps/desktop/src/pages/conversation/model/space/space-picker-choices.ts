/**
 * 新建互动 Tab 选择页可选种类。
 * preview 不进 Picker：由 present_preview / recipe 自动开 Tab，人手空选无配方。
 */
import type { SpaceKind } from "./space-kinds";

export const SPACE_PICKER_KINDS = ["workspace", "browser", "routines"] as const;

export type SpacePickerKind = (typeof SPACE_PICKER_KINDS)[number];

export function isSpacePickerKind(kind: SpaceKind): kind is SpacePickerKind {
  return (SPACE_PICKER_KINDS as readonly string[]).includes(kind);
}
