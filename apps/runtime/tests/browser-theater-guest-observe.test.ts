/**
 * Guest network/console 走控制面旁路；弱工具快速失败，不再进 PW 卡 60s。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HUB = path.resolve(HERE, "../src/session/mcp/browser-theater/upstream-hub.mjs");

it("upstream-hub Guest browser_network_requests / browser_console_messages 走宿主", () => {
  const src = fs.readFileSync(HUB, "utf8");
  expect(src).toContain("async function desktopGuestNetwork");
  expect(src).toContain("`http://127.0.0.1:${port}/network`");
  expect(src).toContain('toolName === "browser_network_requests"');
  expect(src).toContain("await desktopGuestNetwork(root, browserScope)");
  expect(src).toContain("async function desktopGuestConsole");
  expect(src).toContain("`http://127.0.0.1:${port}/console`");
  expect(src).toContain('toolName === "browser_console_messages"');
  expect(src).toContain("await desktopGuestConsole(");
});

it("upstream-hub Guest 弱工具快速旁路（resize/dialog/upload/pdf/install）", () => {
  const src = fs.readFileSync(HUB, "utf8");
  expect(src).toContain('toolName === "browser_resize"');
  expect(src).toContain('toolName === "browser_handle_dialog"');
  expect(src).toContain('toolName === "browser_file_upload"');
  expect(src).toContain('toolName === "browser_pdf_save"');
  expect(src).toContain('toolName === "browser_install"');
  expect(src).toContain("guest viewport follows the theater pane");
});
