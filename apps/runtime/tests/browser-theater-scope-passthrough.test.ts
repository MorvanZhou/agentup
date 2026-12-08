/**
 * 多会话 Browser Use：theater 须把 scope 打到 Desktop 控制面。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HUB = path.resolve(HERE, "../src/session/mcp/browser-theater/upstream-hub.mjs");
const SINGLETON = path.resolve(HERE, "../src/session/mcp/browser-theater/singleton.mjs");

it("upstream-hub 控制面请求带 X-AgentUp-Browser-Scope / body.scope", () => {
  const src = fs.readFileSync(HUB, "utf8");
  expect(src).toContain("X-AgentUp-Browser-Scope");
  expect(src).toContain("guestControlHeaders");
  expect(src).toContain("desktopGuestNavigate(root, targetUrl, browserScope)");
  expect(src).toContain("desktopGuestSnapshot(root, browserScope)");
  expect(src).toContain("handleClientMessage(message, reply, opts");
});

it("singleton 客户端握手 agentup/browserScope，宿主按 socket scopeRef 透传", () => {
  const src = fs.readFileSync(SINGLETON, "utf8");
  expect(src).toContain('method: "agentup/browserScope"');
  expect(src).toContain("AGENTUP_BROWSER_SCOPE");
  expect(src).toContain("hub.handleClientMessage(message, reply, { scopeRef })");
  expect(src).toContain("privateDefault");
});

it("upstream-hub browser_tabs 支持 share/private 切换群共享与成员私有 scope", () => {
  const src = fs.readFileSync(HUB, "utf8");
  expect(src).toContain('action === "share" || action === "private"');
  expect(src).toContain("sharedBrowserScopeOf");
  expect(src).toContain("scopeRef.current = next");
});
