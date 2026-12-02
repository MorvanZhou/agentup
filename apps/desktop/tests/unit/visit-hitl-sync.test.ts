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

it("does not prune stream-local docks that attention never listed", () => {
  expect(
    staleVisitHitlAgentIds(
      { a1: { id: "hitl-stream" } },
      [],
      new Set(),
    ),
  ).toEqual([]);
});

it("visitHitlLiveIds drops group-scoped rows", () => {
  expect(
    visitHitlLiveIds([
      { id: "v1", agentId: "a1" },
      { id: "g1", agentId: "a2", groupId: "room" },
    ]),
  ).toEqual(new Set(["v1"]));
});
