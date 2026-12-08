/**
 * 多会话 Browser Use：scope → 独立主 Tab，同 partition。
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const {
  AGENT_SCOPE_PREFIX,
  AGENT_TAB_ID,
  isAgentScopeGuestId,
  isPrimaryAgentGuestId,
  normalizeBrowserScope,
  primaryGuestIdForScope,
  readBrowserScopeFromRequest,
} = createRequire(import.meta.url)("../../electron/guest-browser/agent-scopes.cjs") as {
  AGENT_SCOPE_PREFIX: string;
  AGENT_TAB_ID: string;
  isAgentScopeGuestId: (id: string | null | undefined) => boolean;
  isPrimaryAgentGuestId: (id: string | null | undefined, rawScope: unknown) => boolean;
  normalizeBrowserScope: (raw: unknown) => string;
  primaryGuestIdForScope: (rawScope: unknown) => string;
  readBrowserScopeFromRequest: (opts: {
    headers?: Record<string, unknown>;
    body?: unknown;
  }) => string;
};

describe("guest-browser agent-scopes", () => {
  it("空 scope 回落 agent-active；有值生成稳定 agent-scope-*", () => {
    expect(normalizeBrowserScope("  weather  ")).toBe("weather");
    expect(primaryGuestIdForScope("")).toBe(AGENT_TAB_ID);
    expect(primaryGuestIdForScope(null)).toBe(AGENT_TAB_ID);

    const a = primaryGuestIdForScope("weather");
    const b = primaryGuestIdForScope("weather");
    const group = primaryGuestIdForScope("group-room-1");
    expect(a).toBe(b);
    expect(a.startsWith(AGENT_SCOPE_PREFIX)).toBe(true);
    expect(a).toContain("weather");
    expect(a).toContain(createHash("sha1").update("weather").digest("hex").slice(0, 8));
    expect(group).not.toBe(a);
    expect(isAgentScopeGuestId(a)).toBe(true);
    expect(isAgentScopeGuestId(AGENT_TAB_ID)).toBe(false);
    expect(isPrimaryAgentGuestId(a, "weather")).toBe(true);
    expect(isPrimaryAgentGuestId(a, "other")).toBe(false);
  });

  it("两会话不同 scope 不会撞同一主 Tab（A/B 同时 browser use）", () => {
    const tabA = primaryGuestIdForScope("agent-a");
    const tabB = primaryGuestIdForScope("agent-b");
    expect(tabA).not.toBe(tabB);
    expect(tabA).not.toBe(AGENT_TAB_ID);
    expect(tabB).not.toBe(AGENT_TAB_ID);
  });

  it("读请求：头优先于 body.scope", () => {
    expect(
      readBrowserScopeFromRequest({
        headers: { "x-agentup-browser-scope": "from-header" },
        body: { scope: "from-body" },
      }),
    ).toBe("from-header");
    expect(readBrowserScopeFromRequest({ body: { scope: " room-9 " } })).toBe("room-9");
    expect(readBrowserScopeFromRequest({})).toBe("");
  });
});
