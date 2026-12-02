/**
 * 远程操控 HITL 种类：与 Desktop 人审面（AskUser / Approval / ShellHang）对齐。
 * Web `/app` 与 RemoteConsoleRelay 事件/RPC 须覆盖同一集合；测试锁枚举防漏接。
 */
export const REMOTE_HITL_KINDS = ["ask_user", "approval", "shell_hang"] as const;

export type RemoteHitlKind = (typeof REMOTE_HITL_KINDS)[number];

/** 对应 hitl_wait 的反向 RPC 方法名 */
export const REMOTE_HITL_RESOLVE_METHODS = [
  "resolve_ask",
  "approve",
  "resolve_shell",
] as const;
