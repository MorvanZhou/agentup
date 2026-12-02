import { expect, it } from "vitest";

import {
  resolveStartupAgentId,
  resolveStartupSurface,
} from "../../src/pages/conversation/model/sidebar/open-surface.js";

it("prefers a still-valid remembered group on cold start", () => {
  expect(
    resolveStartupSurface({
      remembered: { kind: "group", id: "g-old" },
      agentIds: ["pa", "weather"],
      groupIds: ["g-new", "g-old"],
      defaultGroupId: "g-new",
    }),
  ).toEqual({ kind: "group", id: "g-old" });
});

it("prefers a still-valid remembered agent and skips the default group", () => {
  expect(
    resolveStartupSurface({
      remembered: { kind: "agent", id: "weather" },
      agentIds: ["pa", "weather"],
      groupIds: ["g-boot"],
      defaultGroupId: "g-boot",
    }),
  ).toEqual({ kind: "agent", id: "weather" });
});

it("falls back to the default sidebar group when memory is missing or stale", () => {
  expect(
    resolveStartupSurface({
      remembered: null,
      agentIds: ["pa"],
      groupIds: ["g-boot"],
      defaultGroupId: "g-boot",
    }),
  ).toEqual({ kind: "default-group", id: "g-boot" });

  expect(
    resolveStartupSurface({
      remembered: { kind: "group", id: "gone" },
      agentIds: ["pa", "weather"],
      groupIds: ["g-boot"],
      defaultGroupId: "g-boot",
    }),
  ).toEqual({ kind: "default-group", id: "g-boot" });

  expect(
    resolveStartupSurface({
      remembered: { kind: "agent", id: "gone" },
      agentIds: ["pa"],
      groupIds: ["g-boot"],
      defaultGroupId: "g-boot",
    }),
  ).toEqual({ kind: "default-group", id: "g-boot" });
});

it("stays on the agent underlay when there is no group to open", () => {
  expect(
    resolveStartupSurface({
      remembered: null,
      agentIds: ["pa"],
      groupIds: [],
      defaultGroupId: null,
    }),
  ).toEqual({ kind: "none" });
});

it("restores the remembered agent id when the current selection is empty", () => {
  expect(
    resolveStartupAgentId({
      currentSelectedId: "",
      agentIds: ["pa", "weather"],
      remembered: { kind: "agent", id: "weather" },
    }),
  ).toBe("weather");

  // 已选中仍有效时不要被记忆覆盖（会话内 refresh）
  expect(
    resolveStartupAgentId({
      currentSelectedId: "pa",
      agentIds: ["pa", "weather"],
      remembered: { kind: "agent", id: "weather" },
    }),
  ).toBe("pa");

  // 记忆是群或失效 agent → 回落列表首位
  expect(
    resolveStartupAgentId({
      currentSelectedId: "",
      agentIds: ["pa", "weather"],
      remembered: { kind: "group", id: "g-boot" },
    }),
  ).toBe("pa");
});
