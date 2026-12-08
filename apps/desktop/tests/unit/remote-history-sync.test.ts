import { expect, it } from "vitest";

import {
  agentIdsFreedFromBusy,
  shouldBumpEpochForTurnProgress,
  shouldForceHistoryLoadOnSelect,
  shouldReloadHistoryFromTurnProgress,
  TURN_PROGRESS_DIRTY_RELOAD_DEBOUNCE_MS,
} from "../../src/pages/conversation/model/thread/remote-history-sync";

it("reloads history for remote turn-progress when local /prompt stream is idle", () => {
  expect(shouldReloadHistoryFromTurnProgress(false)).toBe(true);
});

it("skips reload while local /prompt stream owns the thread UI", () => {
  expect(shouldReloadHistoryFromTurnProgress(true)).toBe(false);
});

it("first dirty bumps epoch so remote user message appears in AISDKChat", () => {
  expect(shouldBumpEpochForTurnProgress("dirty", false)).toBe(true);
});

it("later dirty does not bump epoch to avoid Composer remount storm", () => {
  expect(shouldBumpEpochForTurnProgress("dirty", true)).toBe(false);
});

it("done always bumps epoch to merge authoritative history", () => {
  expect(shouldBumpEpochForTurnProgress("done", false)).toBe(true);
  expect(shouldBumpEpochForTurnProgress("done", true)).toBe(true);
});

it("dirty reload debounce is long enough to coalesce tool-loop dirty bursts", () => {
  expect(TURN_PROGRESS_DIRTY_RELOAD_DEBOUNCE_MS).toBeGreaterThanOrEqual(400);
});

it("selecting a thread always force-loads history so Web writes are not masked by cache", () => {
  expect(shouldForceHistoryLoadOnSelect()).toBe(true);
});

it("busy clear lists agents that need a history refresh fallback", () => {
  expect(agentIdsFreedFromBusy(["weather", "browser"], ["weather"])).toEqual(["browser"]);
  expect(agentIdsFreedFromBusy(["a"], ["a", "b"])).toEqual([]);
});
