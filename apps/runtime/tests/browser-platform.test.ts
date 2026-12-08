import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, it } from "vitest";

import {
  BROWSER_MCP_NAME,
  browserMcpEntry,
  browserStdioConfig,
  browserUpstreamArgs,
  browserUseProfileDir,
  injectBrowserUseMcp,
  normalizeBrowserPath,
  type BrowserUseLaunchHost,
} from "../src/session/mcp/browser-platform.js";
import { playwrightMcpLaunchPath } from "../src/session/mcp/playwright-platform.js";

function winHost(installed: string[], extraEnv: NodeJS.ProcessEnv = {}): BrowserUseLaunchHost {
  const set = new Set(installed.map((p) => normalizeBrowserPath(p, "win32")));
  return {
    platform: "win32",
    env: {
      PROGRAMFILES: "C:\\Program Files",
      "PROGRAMFILES(X86)": "C:\\Program Files (x86)",
      LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local",
      ...extraEnv,
    },
    existsSync: (p) => set.has(normalizeBrowserPath(p, "win32")),
  };
}

it("defaults to guest CDP args with theater init-script via bridge", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-browser-"));
  fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "runtime", "agentup-browser-guest.json"),
    JSON.stringify({ controlPort: 0, cdpEndpoint: "http://127.0.0.1:9555" }),
    "utf8",
  );
  const host = winHost([]);
  const upstream = browserUpstreamArgs(root, host);
  expect(upstream).toEqual([
    "--cdp-endpoint",
    "http://127.0.0.1:9555",
    "--init-script",
    expect.stringContaining(`${path.sep}theater-init.js`),
  ]);
  expect(upstream).not.toContain("--headless");
  expect(upstream).not.toContain("--browser");
  expect(upstream).not.toContain("-y");

  const stdio = browserStdioConfig(root, host);
  expect(stdio.command).toBe(process.execPath);
  expect(stdio.args[0]).toContain("mcp-bridge.mjs");
  expect(stdio.env.AGENTUP_BROWSER_USER_DATA_ROOT).toBe(root);
  expect(stdio.env.AGENTUP_BROWSER_UPSTREAM_COMMAND).toBe(process.execPath);
  expect(stdio.env.AGENTUP_BROWSER_GUEST_UPSTREAM_ARGS_JSON).toBeTruthy();
  expect(stdio.env.AGENTUP_BROWSER_SYSTEM_UPSTREAM_ARGS_JSON).toBeTruthy();
  const upstreamFull = JSON.parse(stdio.env.AGENTUP_BROWSER_UPSTREAM_ARGS_JSON) as string[];
  expect(upstreamFull[0]).toBe(playwrightMcpLaunchPath());
  expect(upstreamFull[1]).toBe(root);
  expect(upstreamFull).toEqual(expect.arrayContaining(["--cdp-endpoint", "http://127.0.0.1:9555"]));
  expect(upstreamFull.join(" ")).not.toContain("npx");
  expect(stdio.exposure).toBe("deferred");
  const systemArgs = JSON.parse(stdio.env.AGENTUP_BROWSER_SYSTEM_UPSTREAM_ARGS_JSON) as string[];
  expect(systemArgs).toEqual(expect.arrayContaining(["--browser", "--user-data-dir"]));
  expect(stdio.env.AGENTUP_BROWSER_SCOPE).toBeUndefined();

  const scoped = browserStdioConfig(root, host, { browserScope: "weather" });
  expect(scoped.env.AGENTUP_BROWSER_SCOPE).toBe("weather");
});

it("legacy system switch keeps headed chrome profile", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-browser-"));
  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const host = winHost([chrome], { AGENTUP_BROWSER_LEGACY_SYSTEM: "1" });
  const upstream = browserUpstreamArgs(root, host);
  const profile = browserUseProfileDir(root, "chrome");
  expect(upstream).toEqual([
    "--browser",
    "chrome",
    "--user-data-dir",
    profile,
    "--init-script",
    expect.stringContaining(`${path.sep}theater-init.js`),
  ]);
  expect(fs.existsSync(profile)).toBe(true);
});

it("ignores leftover browser-use.json extension mode and uses guest cdp", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-browser-"));
  fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "runtime", "browser-use.json"),
    `${JSON.stringify({ mode: "extension" }, null, 2)}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "runtime", "agentup-browser-guest.json"),
    JSON.stringify({ cdpEndpoint: "http://127.0.0.1:9666" }),
    "utf8",
  );
  const upstream = browserUpstreamArgs(root, winHost([]));
  expect(upstream).toEqual(
    expect.arrayContaining(["--cdp-endpoint", "http://127.0.0.1:9666"]),
  );
  expect(upstream).not.toContain("--extension");
});

it("injectBrowserUseMcp forces deferred platform entry named browser", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-browser-"));
  fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "runtime", "agentup-browser-guest.json"),
    JSON.stringify({ cdpEndpoint: "http://127.0.0.1:9777" }),
    "utf8",
  );
  const next = injectBrowserUseMcp(
    {
      servers: [
        {
          name: BROWSER_MCP_NAME,
          source: "user",
          scope: "global",
          config: { command: "npx", args: ["-y", "@playwright/mcp@old"], exposure: "direct" },
        },
      ],
    },
    root,
    winHost([]),
  );
  expect(next.servers).toHaveLength(1);
  expect(next.servers[0]?.name).toBe(BROWSER_MCP_NAME);
  expect(next.servers[0]?.source).toBe("agentup:platform");
  expect(next.servers[0]?.config.exposure).toBe("deferred");
  const entry = browserMcpEntry(root, winHost([]));
  expect(entry.config.env?.AGENTUP_BROWSER_USER_DATA_ROOT).toBe(root);
});
