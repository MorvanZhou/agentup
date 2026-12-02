import { describe, expect, it } from "vitest";

import {
  rankRemoteVisits,
  remoteGroupActivityAt,
  remoteVisitAttentionPin,
} from "./visit-rank.js";

describe("remoteVisitAttentionPin", () => {
  it("pins HITL ahead of unread, unread ahead of idle", () => {
    expect(remoteVisitAttentionPin({ awaiting_hitl: true, unread: 9 })).toBe(0);
    expect(remoteVisitAttentionPin({ awaiting_hitl: false, unread: 1 })).toBe(2);
    expect(remoteVisitAttentionPin({ awaiting_hitl: false, unread: 0 })).toBe(99);
  });
});

describe("rankRemoteVisits", () => {
  it("keeps personal first within directs, then HITL/unread, then last_active_at desc", () => {
    const ranked = rankRemoteVisits([
      { visit_id: "idle", kind: "local", last_active_at: 99, unread: 0 },
      { visit_id: "weather", kind: "recruited", last_active_at: 50, unread: 0 },
      { visit_id: "personal-assistant", kind: "personal", last_active_at: 1, unread: 0 },
      { visit_id: "ledger", kind: "recruited", last_active_at: 10, awaiting_hitl: true },
      { visit_id: "notes", kind: "local", last_active_at: 20, unread: 2 },
    ]);
    expect(ranked.map((v) => v.visit_id)).toEqual([
      "personal-assistant",
      "ledger",
      "notes",
      "idle",
      "weather",
    ]);
  });

  it("orders same-pin visits by last_active_at so a newer reply rises", () => {
    const ranked = rankRemoteVisits([
      { visit_id: "old", kind: "local", last_active_at: 100 },
      { visit_id: "fresh", kind: "recruited", last_active_at: 200 },
      { visit_id: "mid", kind: "local", last_active_at: 150 },
    ]);
    expect(ranked.map((v) => v.visit_id)).toEqual(["fresh", "mid", "old"]);
  });

  it("puts all groups ahead of directs; each section sorts on its own", () => {
    const ranked = rankRemoteVisits([
      { visit_id: "pa", kind: "personal", last_active_at: 999 },
      { visit_id: "agent-fresh", kind: "local", last_active_at: 500 },
      { visit_id: "grp-old", kind: "group", last_active_at: 10 },
      { visit_id: "grp-hitl", kind: "group", last_active_at: 1, awaiting_hitl: true },
      { visit_id: "grp-new", kind: "group", last_active_at: 80 },
    ]);
    expect(ranked.map((v) => v.visit_id)).toEqual([
      "grp-hitl",
      "grp-new",
      "grp-old",
      "pa",
      "agent-fresh",
    ]);
  });
});

describe("remoteGroupActivityAt", () => {
  it("uses latest non-tool line time, else fallback", () => {
    expect(
      remoteGroupActivityAt(
        [
          { role: "user", at: 10 },
          { role: "tool", at: 99 },
          { role: "assistant", at: 40 },
        ],
        1,
      ),
    ).toBe(40);
    expect(remoteGroupActivityAt([], 7)).toBe(7);
  });
});
