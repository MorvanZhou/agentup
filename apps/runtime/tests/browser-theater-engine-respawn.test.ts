import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  readBrowserEngineChoice,
  writeBrowserEngineChoice,
} from "../src/session/mcp/browser-engine-choice.js";
import {
  browserUpstreamArgs,
  type BrowserUseLaunchHost,
} from "../src/session/mcp/browser-platform.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_RESPAWN = path.resolve(
  HERE,
  "../src/session/mcp/browser-theater/engine-respawn.mjs",
);
const HUB = path.resolve(HERE, "../src/session/mcp/browser-theater/upstream-hub.mjs");

const { resolveDesiredBrowserEngine, shouldRespawnForEngineDrift } = await import(
  ENGINE_RESPAWN
);

describe("browser theater engine respawn（审批改引擎）", () => {
  it("guest 活着再选 system → 必须重拉；同引擎不重拉", () => {
    // 线上坑：偏好已写 system，上游仍钉 guest CDP，用户看不到独立窗
    expect(shouldRespawnForEngineDrift("guest", "system")).toBe(true);
    expect(shouldRespawnForEngineDrift("system", "guest")).toBe(true);
    expect(shouldRespawnForEngineDrift("guest", "guest")).toBe(false);
    expect(shouldRespawnForEngineDrift("system", "system")).toBe(false);
    expect(shouldRespawnForEngineDrift(null, "system")).toBe(false);
  });

  it("审批写入 system 后，偏好与 spawn 参数都切到有窗系统引擎", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-engine-respawn-"));
    fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "runtime", "agentup-browser-guest.json"),
      JSON.stringify({ cdpEndpoint: "http://127.0.0.1:9555" }),
      "utf8",
    );

    const host: BrowserUseLaunchHost = {
      platform: "darwin",
      env: {},
      existsSync: () => false,
    };

    // 预热阶段默认 guest：带 CDP
    const guestArgs = browserUpstreamArgs(root, host);
    expect(guestArgs).toEqual(expect.arrayContaining(["--cdp-endpoint", "http://127.0.0.1:9555"]));
    expect(resolveDesiredBrowserEngine({ choice: readBrowserEngineChoice(root) })).toBe("guest");

    // 审批 dock 选系统有窗
    writeBrowserEngineChoice(root, "system");
    expect(readBrowserEngineChoice(root)).toBe("system");
    const desired = resolveDesiredBrowserEngine({ choice: "system" });
    expect(desired).toBe("system");
    expect(shouldRespawnForEngineDrift("guest", desired)).toBe(true);

    const systemArgs = browserUpstreamArgs(root, host);
    expect(systemArgs).toEqual(expect.arrayContaining(["--browser"]));
    expect(systemArgs).not.toContain("--cdp-endpoint");
  });

  it("legacy SYSTEM 环境变量视为 system，相对 guest 预热必须重拉", () => {
    expect(
      resolveDesiredBrowserEngine({ legacySystem: true, choice: "guest" }),
    ).toBe("system");
    expect(shouldRespawnForEngineDrift("guest", "system")).toBe(true);
  });

  it("upstream-hub 真正调用 shouldRespawnForEngineDrift（删调用会红）", () => {
    const hub = fs.readFileSync(HUB, "utf8");
    expect(hub).toContain('from "./engine-respawn.mjs"');
    expect(hub).toContain("shouldRespawnForEngineDrift(spawnedEngine, want)");
    expect(hub).toContain("maybeRespawnForEngineDrift()");
  });
});
