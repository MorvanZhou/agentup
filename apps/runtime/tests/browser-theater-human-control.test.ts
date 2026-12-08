/**
 * Take Control 门控：Guest / 系统窗共用落盘与拒工具；系统窗绑 init-script origin。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HUB = path.resolve(HERE, "../src/session/mcp/browser-theater/upstream-hub.mjs");

it("upstream-hub 接管门控不限 guestMode，Guest/系统窗同一套", () => {
  const src = fs.readFileSync(HUB, "utf8");
  expect(src).toContain("HUMAN_CONTROL_BLOCKED_TOOLS");
  expect(src).toContain("root && readHumanControl(root) && HUMAN_CONTROL_BLOCKED_TOOLS.has(toolName)");
  // 禁止旧「仅 guestMode 才拒工具」
  expect(src).not.toMatch(/guestMode\s*&&\s*\n?\s*readHumanControl/);
  expect(src).toContain("Human has taken control of the browser");
  // 接管文案须中性（Guest/系统窗共用），禁止旧「仅 in-app」说法
  expect(src).not.toMatch(/Human has taken control of the in-app browser/);
});

it("upstream-hub 系统窗绑控制面 origin 并在动作前抬起遮罩", () => {
  const src = fs.readFileSync(HUB, "utf8");
  expect(src).toContain("function bindInitScriptControlOrigin");
  expect(src).toContain("materializeBoundTheaterInit");
  expect(src).toContain("SYSTEM_CAPTURE_LIFT_TOOLS");
  expect(src).toContain("setTheaterCapture");
  expect(src).toContain("restoreCapture");
});
