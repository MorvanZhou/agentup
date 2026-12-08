/**
 * 剧场 init-script 契约：常驻箭头指针 + 呼吸边框（受控标识）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INIT = path.resolve(HERE, "../src/session/mcp/browser-theater/theater-init.js");

it("theater-init uses glowing arrow pointer, always-on cursor, breathing frame, and glide on teleports", () => {
  const src = fs.readFileSync(INIT, "utf8");
  // 尖头无柄 + 深色衬底/白芯橙边（非圆点、非带茎旧路径）
  expect(src).toContain("<svg");
  expect(src).toContain("M1 1 L1 15.2 L6.4 11.2 L14.6 10.4 Z");
  expect(src).toContain('stroke="rgba(0,0,0,.55)"');
  expect(src).not.toContain("L10.4 22.6");
  expect(src).not.toContain("M3 3 L3 22 L9.2 16.5");
  expect(src).toContain('stroke="#ff6a00"');
  expect(src).toContain('fill="#fff"');
  expect(src).toContain('class="glow"');
  expect(src).toContain("agentup-cursor-breathe");
  expect(src).not.toMatch(/\.cursor \.dot\{/);
  // REV 热替换：Guest/系统窗同文件升级后可换掉旧宿主
  expect(src).toContain("THEATER_REV");
  expect(src).toContain("__agentupTheaterRev");
  expect(src).toContain("previous.remove()");

  // 常驻：不再 1600ms 后隐藏
  expect(src).not.toMatch(/1600/);
  expect(src).toMatch(/opacity:1/);
  // 呼吸边框（边框与指针都有光晕）
  expect(src).toContain("agentup-breathe");
  expect(src).toContain('class="frame"');
  expect(src).toContain("blur(");
  // 自动化 hover 大位移滑动
  expect(src).toContain(".cursor.glide");
  expect(src).toContain("GLIDE_MIN_PX");
});

it("theater-init 默认 Agent 遮罩抢点击，Human 接管后穿透", () => {
  const src = fs.readFileSync(INIT, "utf8");
  // 默认 pointer-events:auto（挡用户点页面）；禁止旧「默认不抢事件」语义
  expect(src).toMatch(/pointer-events:auto;overflow:hidden/);
  expect(src).not.toMatch(/默认不抢事件/);
  // Human → none；Agent+capture → auto（经 syncCaptureStyle，可被系统窗动作短暂抬起）
  expect(src).toContain("function syncCaptureStyle");
  expect(src).toContain('host.style.pointerEvents = "none"');
  expect(src).toContain('host.style.pointerEvents = captureInput ? "auto" : "none"');
  // Take 钮始终可点
  expect(src).toContain(".take{");
  expect(src).toContain("pointer-events:auto;");
});

it("theater-init 未接管时点/滚/键都晃动 Take Control 钮", () => {
  const src = fs.readFileSync(INIT, "utf8");
  expect(src).toContain(".take.nudge");
  expect(src).toContain("agentup-take-nudge");
  expect(src).toContain("function nudgeTake");
  expect(src).toContain("__agentupTheaterNudgeTake");
  expect(src).toContain('host.addEventListener');
  expect(src).toContain('"pointerdown"');
  expect(src).toContain('"wheel"');
  // keydown 挡键并 nudge（系统窗）；Guest 主进程另调 __agentupTheaterNudgeTake
  expect(src).toMatch(/keydown[\s\S]*nudgeTake\(\)/);
});

it("theater-init 未接管时假鼠标不跟随用户遮罩移动", () => {
  const src = fs.readFileSync(INIT, "utf8");
  expect(src).toContain("function isTheaterPointerEvent");
  expect(src).toContain("if (isTheaterPointerEvent(e)) return;");
  expect(src).toContain("不跟用户在遮罩上的移动");
});

it("theater-init Guest/系统窗共用 Take Control 落盘与遮罩抬起", () => {
  const src = fs.readFileSync(INIT, "utf8");
  // 系统窗无 console 桥：POST 控制面
  expect(src).toContain("/human-control");
  expect(src).toContain("__agentupTheaterControlOrigin");
  // 系统窗 PW 动作前抬起遮罩
  expect(src).toContain("__agentupTheaterSetCapture");
  expect(src).toContain("captureInput");
});
