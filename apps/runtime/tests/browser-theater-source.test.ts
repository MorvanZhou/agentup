import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { BROWSER_THEATER_INIT_SCRIPT } from "../src/session/mcp/browser-theater/ensure-assets.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_MOD = path.resolve(
  HERE,
  "../src/session/mcp/browser-theater/theater-source.mjs",
);
const HUB = path.resolve(HERE, "../src/session/mcp/browser-theater/upstream-hub.mjs");
const INIT = path.resolve(HERE, "../src/session/mcp/browser-theater/theater-init.js");

const {
  THEATER_INIT_FILE,
  materializeBoundTheaterInit,
  readCanonicalTheaterInit,
  theaterInitPath,
  withTheaterControlOrigin,
} = await import(SOURCE_MOD);

describe("browser theater 唯一设计源", () => {
  it("canonical 文件名与 ensure-assets / theater-init 对齐", () => {
    expect(THEATER_INIT_FILE).toBe("theater-init.js");
    expect(BROWSER_THEATER_INIT_SCRIPT).toBe(THEATER_INIT_FILE);
    expect(fs.existsSync(INIT)).toBe(true);
  });

  it("系统窗 bound 始终从 theater-init.js 生成，不以旧 bound 为源", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-theater-src-"));
    const dir = path.join(root, "runtime", "browser-theater");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      theaterInitPath(root),
      "/* canonical-marker */\n(function(){})();\n",
      "utf8",
    );
    // 故意放一份过期 bound，若误读它会污染结果
    fs.writeFileSync(
      path.join(dir, "theater-init.bound.js"),
      "window.__agentupTheaterControlOrigin=\"http://127.0.0.1:1\";\n/* stale-bound */\n",
      "utf8",
    );

    const out = materializeBoundTheaterInit(root, "http://127.0.0.1:9555");
    const body = fs.readFileSync(out, "utf8");
    expect(body).toContain('window.__agentupTheaterControlOrigin="http://127.0.0.1:9555"');
    expect(body).toContain("canonical-marker");
    expect(body).not.toContain("stale-bound");
    expect(readCanonicalTheaterInit(root)).toContain("canonical-marker");
  });

  it("prelude 幂等，不重复叠 origin", () => {
    const once = withTheaterControlOrigin("BODY", "http://127.0.0.1:9");
    const twice = withTheaterControlOrigin(once, "http://127.0.0.1:9");
    expect(twice).toBe(once);
    expect(twice.startsWith("window.__agentupTheaterControlOrigin=")).toBe(true);
  });

  it("hub 用 materializeBoundTheaterInit，不从 args 路径读旧脚本", () => {
    const hub = fs.readFileSync(HUB, "utf8");
    expect(hub).toContain('from "./theater-source.mjs"');
    expect(hub).toContain("materializeBoundTheaterInit(root,");
    expect(hub).not.toMatch(/fs\.readFileSync\(srcPath/);
  });
});
