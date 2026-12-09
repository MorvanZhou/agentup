import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, expect, it } from "vitest";

import {
  applyNetworkSettingsToProcessEnv,
  captureShellProxySnapshot,
  emptyNetworkSettings,
  readNetworkSettings,
  validateNetworkSettings,
  writeNetworkSettings,
} from "../src/config/network/index.js";
import { AGENT_SDK_PROXY_ENV_KEYS, agentSdkChildEnv } from "../src/session/external/sdk/host/child-env.js";

const PROXY_KEYS = [...AGENT_SDK_PROXY_ENV_KEYS];
const saved: Partial<Record<string, string | undefined>> = {};

afterEach(() => {
  for (const key of PROXY_KEYS) {
    if (key in saved) {
      const prev = saved[key];
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
      delete saved[key];
    } else {
      delete process.env[key];
    }
  }
});

function stash(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

it("persists network.json under settings/ and restores after reread", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-network-cfg-"));
  expect(readNetworkSettings(root)).toEqual(emptyNetworkSettings());

  const savedCfg = writeNetworkSettings(root, {
    mode: "custom",
    proxyUrl: "http://127.0.0.1:7891",
  });
  expect(savedCfg).toEqual({ mode: "custom", proxyUrl: "http://127.0.0.1:7891" });
  expect(readNetworkSettings(root).proxyUrl).toBe("http://127.0.0.1:7891");

  const file = path.join(root, "settings", "network.json");
  expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({
    version: 1,
    mode: "custom",
    proxy_url: "http://127.0.0.1:7891",
  });
  if (process.platform !== "win32") {
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  }
});

it("rejects custom without URL and bad schemes; reads legacy multi-field disk", () => {
  expect(() => validateNetworkSettings({ mode: "custom", proxy_url: "" })).toThrow(/填写/);
  expect(() =>
    validateNetworkSettings({ mode: "custom", proxy_url: "127.0.0.1:7891" }),
  ).toThrow(/http:\/\//i);

  expect(
    validateNetworkSettings({
      mode: "custom",
      http_proxy: "http://127.0.0.1:7890",
      https_proxy: "http://other:1",
      all_proxy: "",
      no_proxy: "localhost",
    }),
  ).toEqual({ mode: "custom", proxyUrl: "http://127.0.0.1:7890" });
});

it("apply custom expands one URL to HTTP(S)/ALL + default NO_PROXY", () => {
  stash("HTTP_PROXY", "http://shell:1");
  stash("HTTPS_PROXY", "http://shell:1");
  captureShellProxySnapshot(process.env);

  applyNetworkSettingsToProcessEnv({
    mode: "custom",
    proxyUrl: "http://127.0.0.1:7891",
  });
  expect(process.env.HTTP_PROXY).toBe("http://127.0.0.1:7891");
  expect(process.env.HTTPS_PROXY).toBe("http://127.0.0.1:7891");
  expect(process.env.ALL_PROXY).toBe("http://127.0.0.1:7891");
  expect(process.env.NO_PROXY).toContain("localhost");

  const child = agentSdkChildEnv({ CODEX_HOME: "/tmp/x" });
  expect(child.HTTP_PROXY).toBe("http://127.0.0.1:7891");
  expect(child.HTTPS_PROXY).toBe("http://127.0.0.1:7891");

  applyNetworkSettingsToProcessEnv({ mode: "off", proxyUrl: "" });
  expect(process.env.HTTP_PROXY).toBeUndefined();

  applyNetworkSettingsToProcessEnv({ mode: "system", proxyUrl: "" });
  expect(process.env.HTTP_PROXY).toBe("http://shell:1");
});
