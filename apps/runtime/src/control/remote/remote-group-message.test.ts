import { describe, expect, it } from "vitest";

import { remoteGroupLineMessage } from "./remote-group-message.js";

const members = [
  { agentId: "loc-a", name: "小A" },
  { agentId: "loc-b", name: "小B" },
];

describe("remoteGroupLineMessage", () => {
  it("skips tool lines", () => {
    expect(
      remoteGroupLineMessage(
        {
          id: "t1",
          at: 1,
          role: "tool",
          authorId: "loc-a",
          text: "tool-out",
          mentionIds: [],
        },
        { members, resolveAvatar: () => undefined },
      ),
    ).toBeNull();
  });

  it("user line carries user avatar; name optional for Web locale fallback", () => {
    const msg = remoteGroupLineMessage(
      {
        id: "u1",
        at: 1,
        role: "user",
        authorId: "user",
        text: "hi",
        mentionIds: [],
      },
      {
        members,
        resolveAvatar: () => undefined,
        userAvatarUrl: "data:image/png;user",
      },
    );
    expect(msg).toEqual({
      id: "u1",
      role: "user",
      text: "hi",
      author_id: "user",
      avatar_url: "data:image/png;user",
    });
  });

  it("agent line uses authorName snapshot and avatar resolver", () => {
    const msg = remoteGroupLineMessage(
      {
        id: "a1",
        at: 2,
        role: "agent",
        authorId: "loc-a",
        authorName: "旧名快照",
        text: "ok",
        mentionIds: [],
        summary: "总结正文",
      },
      {
        members,
        resolveAvatar: (id) => (id === "loc-a" ? "data:image/png;a" : undefined),
      },
    );
    expect(msg).toEqual({
      id: "a1",
      role: "assistant",
      text: "总结正文",
      author_id: "loc-a",
      author_name: "旧名快照",
      avatar_url: "data:image/png;a",
    });
  });

  it("falls back to member name when no authorName", () => {
    const msg = remoteGroupLineMessage(
      {
        id: "d1",
        at: 3,
        role: "delegation",
        authorId: "loc-b",
        text: "",
        mentionIds: [],
        userSummary: "子任务结果",
      },
      { members, resolveAvatar: () => undefined },
    );
    expect(msg?.author_name).toBe("小B");
    expect(msg?.text).toBe("子任务结果");
  });
});
