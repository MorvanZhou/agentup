/**
 * Browser Use 会话隔离键。
 * - 单聊：agentId
 * - 群聊默认（private）：`groupId:agentId` —— 成员各一页，互不抢
 * - 群聊共享（share）：`groupId` —— 同群协作同一页
 * 空串 = 兼容旧全局 agent-active（预热 / 无会话上下文）。
 *
 * 成员可用 `browser_tabs` action=`share`|`private` 切换（theater 改客户端 scope）。
 */

/** 群 private scope 分隔符（groupId:agentId）。 */
export const BROWSER_SCOPE_MEMBER_SEP = ":";

export function browserScopeOf(input: {
  groupId?: string | null;
  agentId?: string | null;
}): string {
  const groupId = typeof input.groupId === "string" ? input.groupId.trim() : "";
  const agentId = typeof input.agentId === "string" ? input.agentId.trim() : "";
  if (groupId && agentId) return `${groupId}${BROWSER_SCOPE_MEMBER_SEP}${agentId}`;
  if (groupId) return groupId;
  return agentId;
}

/** private `group:agent` → 群共享键 `group`；已是共享 / 单聊则原样。 */
export function sharedBrowserScopeOf(scope: string): string {
  const s = typeof scope === "string" ? scope.trim() : "";
  if (!s) return "";
  const i = s.indexOf(BROWSER_SCOPE_MEMBER_SEP);
  return i > 0 ? s.slice(0, i) : s;
}

/** 是否群内成员 private 键（含分隔符）。 */
export function isGroupPrivateBrowserScope(scope: string): boolean {
  const s = typeof scope === "string" ? scope.trim() : "";
  const i = s.indexOf(BROWSER_SCOPE_MEMBER_SEP);
  return i > 0 && i < s.length - 1;
}

/** MCP 桥进程 env 键：客户端握手后传到 Desktop 控制面。 */
export const BROWSER_SCOPE_ENV = "AGENTUP_BROWSER_SCOPE";
