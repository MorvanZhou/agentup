import { expect, it } from "vitest";

import { shouldAttachBypassTurnStream } from "../../src/pages/conversation/model/thread/bypass-turn-stream.js";

const wakeBusy = { agentId: "a1", phase: "wake" as const, sources: [] };
const promptBusy = { agentId: "a1", phase: "prompt" as const, sources: [] };

it("attaches bypass stream when active and busy but not owning /prompt", () => {
  expect(
    shouldAttachBypassTurnStream({
      active: true,
      busyTurn: wakeBusy,
      streamRunning: false,
    }),
  ).toBe(true);
  expect(
    shouldAttachBypassTurnStream({
      active: true,
      busyTurn: promptBusy,
      streamRunning: false,
    }),
  ).toBe(true);
});

it("does not attach when inactive, idle, or local /prompt is running", () => {
  expect(
    shouldAttachBypassTurnStream({
      active: false,
      busyTurn: promptBusy,
      streamRunning: false,
    }),
  ).toBe(false);
  expect(
    shouldAttachBypassTurnStream({
      active: true,
      busyTurn: null,
      streamRunning: false,
    }),
  ).toBe(false);
  expect(
    shouldAttachBypassTurnStream({
      active: true,
      busyTurn: promptBusy,
      streamRunning: true,
    }),
  ).toBe(false);
});
