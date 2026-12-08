/**
 * guestBrowserCreate 入参契约（ensure ≠ navigate）：
 * - `url` 只作「新 View 种子」或调用方有意打开的目标
 * - 重贴已有 guest（切 Space Tab）时省略 url：宿主新建→blank，已有→只 ensure 不导航
 * - 禁止默认塞 about:blank：那会在 onlyIfChanged 下把真页冲成空白
 * - `scope`：会话 Browser Use 键（单聊 agentId；群人工 Tab 用 groupId），供 Agent list 看见人手页
 */
export function guestBrowserCreateInput(opts: {
  id: string;
  role?: string;
  /** 有意打开的 URL；空 / 未传则不带 url 字段 */
  seedUrl?: string | null;
  /** 对话 scope；空则不传 */
  scope?: string | null;
}): { id: string; role?: string; url?: string; scope?: string } {
  const out: { id: string; role?: string; url?: string; scope?: string } = { id: opts.id };
  if (opts.role) out.role = opts.role;
  const seed = typeof opts.seedUrl === "string" ? opts.seedUrl.trim() : "";
  if (seed) out.url = seed;
  const scope = typeof opts.scope === "string" ? opts.scope.trim() : "";
  if (scope) out.scope = scope;
  return out;
}
