import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const {
  scopesRelatedForSidebarList,
  sharedBrowserScopeOf,
} = createRequire(import.meta.url)("../../electron/guest-browser/agent-scopes.cjs") as {
  scopesRelatedForSidebarList: (agentScope: unknown, entryScope: unknown) => boolean;
  sharedBrowserScopeOf: (scope: unknown) => string;
};

describe("scopesRelatedForSidebarList", () => {
  it("同 scope 可见", () => {
    expect(scopesRelatedForSidebarList("weather", "weather")).toBe(true);
    expect(scopesRelatedForSidebarList("g1:remy", "g1:remy")).toBe(true);
  });

  it("Agent private 看见群共享人工 Tab（scope=groupId）", () => {
    expect(sharedBrowserScopeOf("Pn8el53F:LirKF0D4")).toBe("Pn8el53F");
    expect(scopesRelatedForSidebarList("Pn8el53F:LirKF0D4", "Pn8el53F")).toBe(true);
  });

  it("不串到其它群 / 其它会话", () => {
    expect(scopesRelatedForSidebarList("Pn8el53F:LirKF0D4", "otherGroup")).toBe(false);
    expect(scopesRelatedForSidebarList("weather", "Pn8el53F")).toBe(false);
  });

  it("旧无 scope 人工 Tab 仅空 agent scope 可见", () => {
    expect(scopesRelatedForSidebarList("", "")).toBe(true);
    expect(scopesRelatedForSidebarList("weather", "")).toBe(false);
  });
});
