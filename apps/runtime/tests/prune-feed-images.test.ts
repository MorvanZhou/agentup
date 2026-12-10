import { expect, it } from "vitest";

import {
  KEEP_LATEST_FEED_IMAGES,
  OMITTED_OLDER_SCREENSHOT_NOTE,
  pruneFeedToolResultImages,
} from "../src/session/history/prune-feed-images.js";

function shot(id: string) {
  return { type: "image" as const, data: `img-${id}`, mimeType: "image/png" };
}

function toolResult(id: string, withImage: boolean) {
  const content: Array<Record<string, unknown>> = [{ type: "text", text: `ax-${id}` }];
  if (withImage) content.push(shot(id));
  return { role: "toolResult" as const, toolName: "mcp__computer__get_app_state", content };
}

it("keeps only the latest N image-bearing tool results; older images become a short note", () => {
  const messages = [
    { role: "user", content: "do it" },
    toolResult("1", true),
    toolResult("2", true),
    toolResult("3", true),
    toolResult("text-only", false),
  ];
  const out = pruneFeedToolResultImages(messages, KEEP_LATEST_FEED_IMAGES);

  expect(KEEP_LATEST_FEED_IMAGES).toBe(2);
  // 最旧一张图被剥；文本保留
  expect(out[1]).toMatchObject({
    role: "toolResult",
    content: [
      { type: "text", text: "ax-1" },
      { type: "text", text: OMITTED_OLDER_SCREENSHOT_NOTE },
    ],
  });
  expect(JSON.stringify(out[1])).not.toContain("img-1");
  // 最近两张保留原图
  expect(out[2]).toEqual(messages[2]);
  expect(out[3]).toEqual(messages[3]);
  // 无图 toolResult 原样
  expect(out[4]).toEqual(messages[4]);
});

it("deep-copies mutated messages; original ledger array stays intact", () => {
  const original = [toolResult("a", true), toolResult("b", true), toolResult("c", true)];
  const snapshot = structuredClone(original);
  const out = pruneFeedToolResultImages(original, 2);

  expect(original).toEqual(snapshot);
  expect(out[0]).not.toBe(original[0]);
  expect(out[0]?.content).not.toBe(original[0]?.content);
  expect(JSON.stringify(out[0])).toContain(OMITTED_OLDER_SCREENSHOT_NOTE);
  expect(JSON.stringify(original[0])).toContain("img-a");
});

it("returns the same array reference when nothing needs pruning", () => {
  const messages = [
    { role: "user", content: "hi" },
    toolResult("only", true),
    toolResult("plain", false),
  ];
  const out = pruneFeedToolResultImages(messages, 2);
  expect(out).toBe(messages);
});

it("strips image_url / input_image blocks the same way", () => {
  const messages = [
    {
      role: "toolResult",
      content: [
        { type: "text", text: "old" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } },
      ],
    },
    {
      role: "toolResult",
      content: [
        { type: "text", text: "mid" },
        { type: "input_image", data: "BBB" },
      ],
    },
    {
      role: "toolResult",
      content: [
        { type: "text", text: "new" },
        { type: "image", data: "CCC", mimeType: "image/png" },
      ],
    },
  ];
  const out = pruneFeedToolResultImages(messages, 2);
  expect(JSON.stringify(out[0])).toContain(OMITTED_OLDER_SCREENSHOT_NOTE);
  expect(JSON.stringify(out[0])).not.toContain("AAA");
  expect(JSON.stringify(out[1])).toContain("BBB");
  expect(JSON.stringify(out[2])).toContain("CCC");
});
