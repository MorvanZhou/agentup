/**
 * 远程操控 HITL 种类：与 Desktop 人审面（AskUser / Approval / ShellHang）对齐。
 * Web `/app` 与 RemoteConsoleRelay 事件/RPC 须覆盖同一集合；测试锁枚举防漏接。
 *
 * Sync Matrix：每种 HITL 的 wait / 双端写入入口 / 已决扇出必须成对；
 * 漏「Desktop HTTP decide → Web」这类反向同步时，对齐测与对称行为测应红。
 */
export const REMOTE_HITL_KINDS = ["ask_user", "approval", "shell_hang"] as const;

export type RemoteHitlKind = (typeof REMOTE_HITL_KINDS)[number];

/** 对应 hitl_wait 的反向 RPC 方法名 */
export const REMOTE_HITL_RESOLVE_METHODS = [
  "resolve_ask",
  "approve",
  "resolve_shell",
] as const;

/** 未决推送 */
export const REMOTE_HITL_WAIT_EVENT = "hitl_wait" as const;

/** 任一端已决后扇出；Web / Desktop 订阅后清 Dock（勿只靠 turn_complete） */
export const REMOTE_HITL_RESOLVED_EVENT = "hitl_resolved" as const;

/**
 * 跨端 HITL 生命周期契约表（单一真相）。
 * 新增 HITL 种类或新的「双端可写状态」时先加行，再实现；对齐测锁住。
 */
export const REMOTE_HITL_SYNC_MATRIX = [
  {
    kind: "ask_user",
    waitEvent: REMOTE_HITL_WAIT_EVENT,
    resolveRpc: "resolve_ask",
    localHttpPath: "/ask-user/:id",
    resolvedEvent: REMOTE_HITL_RESOLVED_EVENT,
    /** Desktop：attention / visit-hitl-sync */
    desktopConsumer: "visit-hitl-sync",
    /** Web：useRemoteConsole 处理 hitl_resolved */
    webConsumer: "hitl_resolved",
  },
  {
    kind: "approval",
    waitEvent: REMOTE_HITL_WAIT_EVENT,
    resolveRpc: "approve",
    localHttpPath: "/approvals/:id",
    resolvedEvent: REMOTE_HITL_RESOLVED_EVENT,
    desktopConsumer: "visit-hitl-sync",
    webConsumer: "hitl_resolved",
  },
  {
    kind: "shell_hang",
    waitEvent: REMOTE_HITL_WAIT_EVENT,
    resolveRpc: "resolve_shell",
    localHttpPath: "/shell-hangs/:id",
    resolvedEvent: REMOTE_HITL_RESOLVED_EVENT,
    desktopConsumer: "visit-hitl-sync",
    webConsumer: "hitl_resolved",
  },
] as const;

export type RemoteHitlSyncRow = (typeof REMOTE_HITL_SYNC_MATRIX)[number];
