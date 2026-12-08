import { expect, it } from "vitest";

import {
  notifySessionModelChanged,
  sessionModelEpoch,
  subscribeSessionModelChanged,
} from "./notify.js";

it("bumps epoch and fans out to subscribers", () => {
  const before = sessionModelEpoch();
  const seen: string[] = [];
  const stop = subscribeSessionModelChanged((change) => {
    seen.push(`${change.kind}:${change.visitId}`);
  });
  notifySessionModelChanged({
    userId: "u1",
    visitId: "agent-a",
    kind: "recruited",
  });
  expect(sessionModelEpoch()).toBe(before + 1);
  expect(seen).toEqual(["recruited:agent-a"]);
  stop();
  notifySessionModelChanged({
    userId: "u1",
    visitId: "grp-1",
    kind: "group",
  });
  expect(seen).toEqual(["recruited:agent-a"]);
  expect(sessionModelEpoch()).toBe(before + 2);
});
