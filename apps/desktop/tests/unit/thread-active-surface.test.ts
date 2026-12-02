import { describe, expect, it } from "vitest";

import { isAgentThreadSurfaceActive } from "../../src/pages/conversation/model/thread/thread-active";

describe("isAgentThreadSurfaceActive", () => {
  it("选中且无群层 → 可见", () => {
    expect(
      isAgentThreadSurfaceActive({
        groupSurface: false,
        selectedAgentId: "a1",
        threadAgentId: "a1",
      }),
    ).toBe(true);
  });

  it("切到其它 Agent → 本线程不可见", () => {
    expect(
      isAgentThreadSurfaceActive({
        groupSurface: false,
        selectedAgentId: "a2",
        threadAgentId: "a1",
      }),
    ).toBe(false);
  });

  it("切到群聊层时即使 selected 仍是本 Agent，也不可见（防 WCV 露馅）", () => {
    expect(
      isAgentThreadSurfaceActive({
        groupSurface: true,
        selectedAgentId: "a1",
        threadAgentId: "a1",
      }),
    ).toBe(false);
  });
});
