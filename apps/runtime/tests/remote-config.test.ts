import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, it } from "vitest";

import {
  readRemoteConfig,
  rememberRemoteDisabled,
  rememberRemoteEnabled,
  writeRemoteConfig,
} from "../src/local/user/remote-config.js";

it("persists allow_remote + device_id under users/<id>/remote.json and restores after reread", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-cfg-"));
  expect(readRemoteConfig(root, "patient-a")).toEqual({
    deviceId: null,
    allowRemote: false,
  });

  rememberRemoteEnabled(root, "patient-a", "dev-abc");
  expect(readRemoteConfig(root, "patient-a")).toEqual({
    deviceId: "dev-abc",
    allowRemote: true,
  });

  const file = path.join(root, "users", "patient-a", "remote.json");
  expect(fs.existsSync(file)).toBe(true);
  if (process.platform !== "win32") {
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  }

  // 关掉远程：保留 device_id，便于下次开启复用
  rememberRemoteDisabled(root, "patient-a");
  expect(readRemoteConfig(root, "patient-a")).toEqual({
    deviceId: "dev-abc",
    allowRemote: false,
  });

  // 显式写入仍校验
  writeRemoteConfig(root, "patient-a", { deviceId: "dev-xyz", allowRemote: true });
  expect(readRemoteConfig(root, "patient-a")).toEqual({
    deviceId: "dev-xyz",
    allowRemote: true,
  });
});

it("rejects unsafe userId and ignores corrupt remote.json as empty", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-bad-"));
  expect(() => readRemoteConfig(root, "../x")).toThrow();
  expect(() => rememberRemoteEnabled(root, "a/b", "dev")).toThrow();

  const userDir = path.join(root, "users", "patient-a");
  fs.mkdirSync(userDir, { recursive: true });
  fs.writeFileSync(path.join(userDir, "remote.json"), "{not-json", "utf8");
  expect(readRemoteConfig(root, "patient-a")).toEqual({
    deviceId: null,
    allowRemote: false,
  });
});
