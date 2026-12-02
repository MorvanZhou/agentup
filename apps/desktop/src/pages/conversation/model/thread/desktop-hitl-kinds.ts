/**
 * Desktop 一对一 HITL Dock 种类（AskUser / Approval / ShellHang）。
 * 与 runtime `REMOTE_HITL_KINDS`、Web `REMOTE_CONSOLE_HITL_KINDS` 必须同序同值；
 * 新增 Dock 时三处一起改，对齐测会红。
 */
export const DESKTOP_HITL_KINDS = ["ask_user", "approval", "shell_hang"] as const;

export type DesktopHitlKind = (typeof DESKTOP_HITL_KINDS)[number];
