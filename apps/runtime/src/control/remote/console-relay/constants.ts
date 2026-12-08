/** 中继对外 RPC；HITL resolve 必须 ⊆ 此表，对齐测锁住。 */
export const REMOTE_CONSOLE_RPC_METHODS = [
  "list_visits",
  "pull_history",
  "prompt",
  "resolve_ask",
  "approve",
  "resolve_shell",
  "list_pending_hitl",
  "stop",
  "clear_context",
  "focus_visit",
  "get_session_model",
  "set_session_model",
  "set_group_model_mode",
] as const;

/** 群未读键与 Desktop `groupUnreadKey` 同形。 */
export function remoteUnreadStateKey(visitId: string, kind: string): string {
  return kind === "group" ? `group-${visitId}` : visitId;
}
