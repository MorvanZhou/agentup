/**
 * Guest 宿主必须与系统窗共用同一份 theater-init.js，禁止另起 Guest 专用 UI 脚本。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VIEWS = path.resolve(HERE, "../../electron/guest-browser/host-views.cjs");

describe("guest-browser theater 同源", () => {
  it("注入与 CDP 注册都读 runtime/browser-theater/theater-init.js", () => {
    const src = fs.readFileSync(VIEWS, "utf8");
    expect(src).toContain('"runtime", "browser-theater", "theater-init.js"');
    expect(src).toContain("function theaterInjectPayload");
    expect(src).toContain("ctx.theaterInjectPayload()");
    // CDP 新文档与 dom-ready 同一 payload（含 control origin）
    expect(src).toContain("source: payload");
    expect(src).not.toMatch(/theater-init\.guest/);
    expect(src).not.toMatch(/guest-theater-init/);
  });
});
