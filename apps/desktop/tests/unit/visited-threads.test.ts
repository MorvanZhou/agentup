import { expect, it } from "vitest";

import {
  DEFAULT_MAX_IDLE_VISITED,
  evictIdleVisited,
  mountedThreads,
  pruneVisited,
  rememberVisited,
  touchVisited,
} from "../../src/pages/conversation/model/thread/visited-threads.js";

it("remembers each agent once when opened", () => {
  expect(rememberVisited([], "weather")).toEqual(["weather"]);
  expect(rememberVisited(["weather"], "weather")).toEqual(["weather"]);
  expect(rememberVisited(["weather"], "doctor")).toEqual(["weather", "doctor"]);
});

it("prunes dismissed agents from the visited set", () => {
  expect(pruneVisited(["weather", "doctor"], new Set(["weather"]))).toEqual(["weather"]);
});

it("pairs visited agents with their load epoch for remount keys", () => {
  expect(mountedThreads(["weather", "doctor"], { weather: 2 })).toEqual([
    { agentId: "weather", epoch: 2 },
    { agentId: "doctor", epoch: 0 },
  ]);
});

it("touchVisited appends new agents and moves reopened ones to MRU end", () => {
  expect(touchVisited([], "a")).toEqual(["a"]);
  expect(touchVisited(["a", "b"], "c")).toEqual(["a", "b", "c"]);
  expect(touchVisited(["a", "b", "c"], "a")).toEqual(["b", "c", "a"]);
  expect(touchVisited(["a"], "")).toEqual(["a"]);
});

it("evictIdleVisited keeps selected and HITL; non-selected busy may be evicted", () => {
  const visited = ["a", "b", "c", "d", "e"];
  // e selected；b HITL；c 仅 busy → 当作空闲可淘汰
  expect(
    evictIdleVisited({
      visited,
      selectedId: "e",
      hitlAgentIds: new Set(["b"]),
      maxIdleKept: 1,
    }),
  ).toEqual(["b", "d", "e"]);
});

it("evictIdleVisited can still protect busy when protectBusy is set", () => {
  expect(
    evictIdleVisited({
      visited: ["a", "b", "c", "d", "e"],
      selectedId: "e",
      busyAgentIds: new Set(["c"]),
      hitlAgentIds: new Set(["b"]),
      protectBusy: true,
      maxIdleKept: 1,
    }),
  ).toEqual(["b", "c", "d", "e"]);
});

it("evictIdleVisited never drops selected even when over idle budget", () => {
  expect(
    evictIdleVisited({
      visited: ["a", "b", "c"],
      selectedId: "a",
      hitlAgentIds: new Set(),
      maxIdleKept: 0,
    }),
  ).toEqual(["a"]);
});

it("evictIdleVisited default maxIdleKept matches upgrade spec", () => {
  expect(DEFAULT_MAX_IDLE_VISITED).toBe(2);
  const visited = ["a", "b", "c", "d"];
  expect(
    evictIdleVisited({
      visited,
      selectedId: "d",
      hitlAgentIds: new Set(),
    }),
  ).toEqual(["b", "c", "d"]);
});
