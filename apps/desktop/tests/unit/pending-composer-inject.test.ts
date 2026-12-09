import { afterEach, describe, expect, it } from "vitest";

import {
  clearPendingComposerInject,
  setPendingComposerInject,
  subscribeComposerInject,
  takePendingComposerInject,
} from "../../src/pages/conversation/model/composer/pending-composer-inject";
import {
  humanizeJsonSummary,
  looksLikeJsonSummary,
} from "../../src/pages/schedules/model/run-summary-display";
import { buildTaskInjectText } from "../../src/pages/schedules/model/task-inject-text";

afterEach(() => {
  clearPendingComposerInject();
});

describe("pending-composer-inject", () => {
  it("stores and consumes inject for matching agent", () => {
    setPendingComposerInject({ kind: "agent", agentId: "personal-assistant" }, "请改这个任务");
    expect(
      takePendingComposerInject({ kind: "agent", agentId: "other" }),
    ).toBeUndefined();
    expect(
      takePendingComposerInject({ kind: "agent", agentId: "personal-assistant" }),
    ).toBe("请改这个任务");
    expect(
      takePendingComposerInject({ kind: "agent", agentId: "personal-assistant" }),
    ).toBeUndefined();
  });

  it("stores and consumes inject for matching group", () => {
    setPendingComposerInject({ kind: "group", groupId: "g1" }, "群任务");
    expect(takePendingComposerInject({ kind: "group", groupId: "g1" })).toBe("群任务");
  });

  it("notifies live subscribers so same-thread Composer can apply without remount", () => {
    const seen: string[] = [];
    const stop = subscribeComposerInject((payload) => {
      if (payload.target.kind === "agent" && payload.target.agentId === "pa") {
        seen.push(payload.text);
        takePendingComposerInject(payload.target);
      }
    });
    setPendingComposerInject({ kind: "agent", agentId: "pa" }, "同会话改进");
    expect(seen).toEqual(["同会话改进"]);
    expect(takePendingComposerInject({ kind: "agent", agentId: "pa" })).toBeUndefined();
    stop();
  });
});

describe("buildTaskInjectText", () => {
  it("only injects task id with a short edit hint", () => {
    const text = buildTaskInjectText({ id: "JXlNVECV" });
    expect(text).toContain("task_id=JXlNVECV");
    expect(text).toMatch(/修改|update/i);
    expect(text).not.toContain("python3");
    expect(text).not.toContain("propose_task");
  });
});

describe("run-summary-display", () => {
  it("detects and humanizes json summary", () => {
    const raw = JSON.stringify({ result: "OK", report: "今日已签到" });
    expect(looksLikeJsonSummary(raw)).toBe(true);
    expect(humanizeJsonSummary(raw)).toBe("今日已签到");
    expect(looksLikeJsonSummary("普通文本")).toBe(false);
  });
});
