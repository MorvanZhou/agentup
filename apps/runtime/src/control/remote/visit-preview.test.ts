import { describe, expect, it } from "vitest";

import type { UIMessage } from "ai";

import { lastRemoteHistoryPreview, remoteGroupPreview } from "./visit-preview.js";

describe("remoteGroupPreview", () => {
  it("uses the last non-tool line text", () => {
    expect(
      remoteGroupPreview([
        {
          id: "1",
          at: 1,
          role: "tool",
          authorId: "a",
          text: "hidden",
          mentionIds: [],
        },
        {
          id: "2",
          at: 2,
          role: "agent",
          authorId: "a",
          text: "最终结论",
          mentionIds: [],
        },
      ]),
    ).toBe("最终结论");
  });

  it("prefers delegation user_summary", () => {
    expect(
      remoteGroupPreview([
        {
          id: "1",
          at: 1,
          role: "delegation",
          authorId: "a",
          text: "raw",
          mentionIds: [],
          userSummary: "短结果",
          summary: "长摘要",
        },
      ]),
    ).toBe("短结果");
  });
});

describe("lastRemoteHistoryPreview", () => {
  it("returns the latest message with body text", () => {
    const messages = [
      {
        id: "u1",
        role: "user",
        parts: [{ type: "text", text: "旧消息" }],
      },
      {
        id: "a1",
        role: "assistant",
        parts: [{ type: "text", text: "今天天气不错" }],
      },
    ] as UIMessage[];
    expect(lastRemoteHistoryPreview(messages)).toBe("今天天气不错");
  });
});
