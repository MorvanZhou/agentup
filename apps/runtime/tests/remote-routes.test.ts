import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, expect, it } from "vitest";

import { rememberRemoteDisabled, rememberRemoteEnabled } from "../src/local/user/remote-config.js";
import { startLocalServer } from "../src/local/server.js";

let closeServer: (() => Promise<void>) | undefined;

afterEach(async () => {
  await closeServer?.();
  closeServer = undefined;
});

it("GET /local/remote/config returns persisted allow_remote and device_id", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-route-"));
  rememberRemoteEnabled(root, "patient-a", "dev-1");

  const local = await startLocalServer({
    host: "127.0.0.1",
    port: 0,
    userDataRoot: root,
    backendUrl: "http://127.0.0.1:65530",
  });
  closeServer = local.close;

  const headers = { authorization: "Bearer token-a" };
  const missing = await fetch(`${local.url}/local/remote/config`, { headers });
  expect(missing.status).toBe(400);

  const ok = await fetch(`${local.url}/local/remote/config?user_id=patient-a`, { headers });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({
    device_id: "dev-1",
    allow_remote: true,
  });

  rememberRemoteDisabled(root, "patient-a");
  const off = await fetch(`${local.url}/local/remote/config?user_id=patient-a`, { headers });
  expect(await off.json()).toEqual({
    device_id: "dev-1",
    allow_remote: false,
  });
});

it("POST /local/remote/presence/restore skips start when allow_remote is false", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-restore-"));
  rememberRemoteEnabled(root, "patient-a", "dev-keep");
  rememberRemoteDisabled(root, "patient-a");

  const local = await startLocalServer({
    host: "127.0.0.1",
    port: 0,
    userDataRoot: root,
    backendUrl: "http://127.0.0.1:65530",
  });
  closeServer = local.close;

  const res = await fetch(`${local.url}/local/remote/presence/restore`, {
    method: "POST",
    headers: {
      authorization: "Bearer token-a",
      "content-type": "application/json",
    },
    body: JSON.stringify({ user_id: "patient-a" }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    state: string;
    allow_remote?: boolean;
    deviceId?: string;
  };
  expect(body.state).toBe("idle");
  expect(body.allow_remote).toBe(false);
});

it("presence status includes allow_remote when user_id query is set", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-presence-"));
  rememberRemoteEnabled(root, "patient-a", "dev-2");

  const local = await startLocalServer({
    host: "127.0.0.1",
    port: 0,
    userDataRoot: root,
    backendUrl: "http://127.0.0.1:65530",
  });
  closeServer = local.close;

  const headers = { authorization: "Bearer token-a" };
  const plain = await fetch(`${local.url}/local/remote/presence`, { headers });
  expect(await plain.json()).toEqual({ state: "idle" });

  const withUser = await fetch(`${local.url}/local/remote/presence?user_id=patient-a`, {
    headers,
  });
  expect(await withUser.json()).toEqual({
    state: "idle",
    allow_remote: true,
  });
});
