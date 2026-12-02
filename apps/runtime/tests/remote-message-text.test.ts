import { expect, it } from "vitest";
import type { UIMessage } from "ai";

import { remoteMessageText } from "../src/control/remote/message-text.js";

function msg(
  role: string,
  parts: Array<Record<string, unknown>>,
  metadata?: unknown,
): UIMessage {
  return { id: "m1", role, parts, ...(metadata ? { metadata } : {}) } as UIMessage;
}

it("user joins all text parts", () => {
  expect(
    remoteMessageText(
      msg("user", [
        { type: "text", text: "a" },
        { type: "text", text: "b" },
      ]),
    ),
  ).toBe("a\nb");
});

it("assistant without metadata falls back to last non-empty text", () => {
  expect(
    remoteMessageText(
      msg("assistant", [
        { type: "text", text: "process note" },
        { type: "tool-call", toolName: "bash" },
        { type: "text", text: "final summary" },
      ]),
    ),
  ).toBe("final summary");
});

it("assistant with agentUpSummary picks the marked text part only", () => {
  expect(
    remoteMessageText(
      msg(
        "assistant",
        [
          { type: "text", text: "thinking aloud" },
          { type: "text", text: "the answer", id: "sum" },
          { type: "text", text: "should not show" },
        ],
        { custom: { agentUpSummary: { textPartIndex: 1, textPartId: "sum" } } },
      ),
    ),
  ).toBe("the answer");
});

it("assistant with textPartIndex uses non-empty text ordinal", () => {
  // textPartIndex=1 → 第二个非空 text（跳过空 text / 非 text）
  expect(
    remoteMessageText(
      msg(
        "assistant",
        [
          { type: "text", text: "first" },
          { type: "text", text: "" },
          { type: "tool-call", toolName: "x" },
          { type: "text", text: "second" },
        ],
        { custom: { agentUpSummary: { textPartIndex: 1 } } },
      ),
    ),
  ).toBe("second");
});

it("assistant with no text returns empty (no process leak via join)", () => {
  expect(
    remoteMessageText(
      msg("assistant", [{ type: "tool-call", toolName: "bash" }]),
    ),
  ).toBe("");
});
