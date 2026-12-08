/**
 * Guest browser_tabs 走控制面 /tabs，不再单页 stub。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HUB = path.resolve(HERE, "../src/session/mcp/browser-theater/upstream-hub.mjs");

it("upstream-hub Guest browser_tabs 调用 desktopGuestTabs /tabs", () => {
  const src = fs.readFileSync(HUB, "utf8");
  expect(src).toContain("async function desktopGuestTabs");
  expect(src).toContain("`http://127.0.0.1:${port}/tabs`");
  expect(src).toContain("await desktopGuestTabs(root, args, liveScope)");
  expect(src).not.toContain("guest single tab");
  expect(src).not.toContain("guest browser is single-tab");
});
