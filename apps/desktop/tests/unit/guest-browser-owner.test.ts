import { afterEach, expect, it } from "vitest";

import {
  claimGuestBrowserOwner,
  guestBrowserOwnerOf,
  reclaimGuestBrowserOwner,
  resetGuestBrowserOwners,
  shouldApplyGuestBrowserIpc,
} from "../../src/pages/conversation/model/guest-browser-owner";

afterEach(() => {
  resetGuestBrowserOwners();
});

it("group claims agent-active; weather active must not swallow the same guest", () => {
  expect(
    shouldApplyGuestBrowserIpc({
      threadVisitId: "group-1",
      active: true,
      guestId: "agent-active",
    }),
  ).toBe(true);
  expect(guestBrowserOwnerOf("agent-active")).toBe("group-1");

  expect(
    shouldApplyGuestBrowserIpc({
      threadVisitId: "weather",
      active: true,
      guestId: "agent-active",
    }),
  ).toBe(false);
});

it("inactive thread never applies IPC even if unowned", () => {
  expect(
    shouldApplyGuestBrowserIpc({
      threadVisitId: "weather",
      active: false,
      guestId: "agent-tab-1",
    }),
  ).toBe(false);
  expect(guestBrowserOwnerOf("agent-tab-1")).toBeUndefined();
});

it("same owner can re-focus; release allows another visit to claim", () => {
  claimGuestBrowserOwner("agent-active", "group-1");
  expect(
    shouldApplyGuestBrowserIpc({
      threadVisitId: "group-1",
      active: true,
      guestId: "agent-active",
    }),
  ).toBe(true);

  resetGuestBrowserOwners();
  expect(
    shouldApplyGuestBrowserIpc({
      threadVisitId: "weather",
      active: true,
      guestId: "agent-active",
    }),
  ).toBe(true);
});

it("reclaim lets the owning visit take guest back after remount", () => {
  claimGuestBrowserOwner("agent-active", "stale-other");
  reclaimGuestBrowserOwner("agent-active", "group-1");
  expect(guestBrowserOwnerOf("agent-active")).toBe("group-1");
  expect(
    shouldApplyGuestBrowserIpc({
      threadVisitId: "group-1",
      active: true,
      guestId: "agent-active",
    }),
  ).toBe(true);
});
