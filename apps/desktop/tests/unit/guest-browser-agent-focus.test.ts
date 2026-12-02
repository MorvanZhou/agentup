/**
 * Guest agent-focus 门控：仅真 Browser Use 工具路径通知打开侧栏；
 * MCP 预热 POST /ensure 不得抢开互动列。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOST = path.resolve(HERE, "../../electron/guest-browser/host.cjs");

describe("guest-browser agent-focus", () => {
  const src = fs.readFileSync(HOST, "utf8");

  it("ensureAgentTab 默认不 focus；仅 opts.focus===true 才发 agent-focus", () => {
    expect(src).toContain("const focus = opts && opts.focus === true");
    expect(src).toContain('if (focus) {\n      deps.sendToRenderer("agentup:guest-browser-agent-focus"');
    // 禁止旧「每次 ensure 都 focus」
    expect(src).not.toMatch(
      /async function ensureAgentTab\(\) \{\s*[\s\S]*?sendToRenderer\("agentup:guest-browser-agent-focus"/,
    );
  });

  it("POST /ensure 不带 focus；navigate/act/snapshot 等真工具带 focus", () => {
    expect(src).toContain('if (req.method === "POST" && url.pathname === "/ensure")');
    expect(src).toMatch(
      /pathname === "\/ensure"\) \{\s*const result = await ensureAgentTab\(\);/,
    );
    expect(src).toContain("await ensureAgentTab({ focus: true })");
    expect(src).toContain("await ensureAgentTab({ focus: true });");
  });

  it("可忽略的 load 错误静默吞掉，不打「可忽略」日志", () => {
    expect(src).toContain("if (isIgnorableGuestLoadError(error)) return;");
    expect(src).not.toContain("guest-browser load 可忽略");
  });

  it("window.open 对 Agent 开新 Tab；控制面有 /tabs", () => {
    expect(src).toContain("function handleWindowOpen");
    expect(src).toContain("agentup:guest-browser-tab-opened");
    expect(src).toContain('url.pathname === "/tabs"');
    expect(src).toContain("function tabsOnAgent");
    expect(src).toContain("resolveWindowOpenCoalesce");
    // 同步占位：防两次 open 在 await create 前都看不到 recent
    expect(src).toContain("同步占位");
    expect(src).toContain("recentWindowOpenByOpener.set(openerId");
    expect(src).not.toContain("弹窗改当前 Tab 导航，避免另开未托管窗");
  });
});
