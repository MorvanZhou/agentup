import { expect, it } from "vitest";

import {
  staleVisitHitlAgentIds,
  visitHitlLiveIds,
} from "../../src/pages/conversation/model/thread/visit-hitl-sync";

it("keeps docks whose id is still pending in attention", () => {
  expect(
    staleVisitHitlAgentIds(
      { a1: { id: "hitl-1" } },
      [{ id: "hitl-1", agentId: "a1" }],
      new Set(["hitl-1"]),
    ),
  ).toEqual([]);
});

it("marks docks stale when previously-seen remote items leave attention", () => {
  expect(
    staleVisitHitlAgentIds(
      { a1: { id: "hitl-1" }, a2: { id: "hitl-2" } },
      [{ id: "hitl-2", agentId: "a2" }],
      new Set(["hitl-1", "hitl-2"]),
    ),
  ).toEqual(["a1"]);
});

it("ignores group-scoped attention rows when pruning visit docks", () => {
  expect(
    staleVisitHitlAgentIds(
      { a1: { id: "hitl-1" } },
      [{ id: "hitl-1", agentId: "a1", groupId: "g1" }],
      new Set(["hitl-1"]),
    ),
  ).toEqual(["a1"]);
});

it("does not prune stream-local docks that attention never listed while agent busy", () => {
  expect(
    staleVisitHitlAgentIds(
      { a1: { id: "hitl-stream" } },
      [],
      new Set(),
    ),
  ).toEqual([]);
  expect(
    staleVisitHitlAgentIds(
      { a1: { id: "hitl-stream" } },
      [],
      new Set(),
      { idleAgentIds: new Set() },
    ),
  ).toEqual([]);
});

it("prunes stream-local docks only when caller marks busy→idle (not every idle pulse)", () => {
  // 无 idleAgentIds：即使 agent 看起来空闲也不清（避免空 pulse 晚到误杀）
  expect(
    staleVisitHitlAgentIds(
      { a1: { id: "hitl-stream" } },
      [],
      new Set(),
    ),
  ).toEqual([]);
  // busy 下降沿显式传入 idleAgentIds 才清幽灵
  expect(
    staleVisitHitlAgentIds(
      { a1: { id: "hitl-stream" }, a2: { id: "keep-me" } },
      [{ id: "keep-me", agentId: "a2" }],
      new Set(),
      { idleAgentIds: new Set(["a1", "a2"]) },
    ),
  ).toEqual(["a1"]);
});

it("visitHitlLiveIds drops group-scoped rows", () => {
  expect(
    visitHitlLiveIds([
      { id: "v1", agentId: "a1" },
      { id: "g1", agentId: "a2", groupId: "room" },
    ]),
  ).toEqual(new Set(["v1"]));
});
