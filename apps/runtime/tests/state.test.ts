import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, it } from "vitest";

import { readLocalPackageVersions } from "../src/local/agents/versions.js";
import { startLocalServer } from "../src/local/server.js";
import {
  bumpUnread,
  clearAgentChatUi,
  clearSessionCommandAllow,
  clearSessionToolAllow,
  clearUnread,
  readState,
  setCommandAllow,
  setToolAllow,
  setAgentPreview,
  touchLastActiveAt,
  writeUiState,
} from "../src/local/user/state.js";

it("persists unread, previews, lastActiveAt, openSurface and command allow under state.json", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-state-"));
  expect(readState(root, "patient-a")).toEqual({
    unread: {},
    previews: {},
    lastActiveAt: {},
    openSurface: null,
    commandAllow: {},
    delegationAllow: {},
    toolAllow: {},
    pathMountAllow: {},
  });
  writeUiState(
    root,
    "patient-a",
    { weather: 2, "respiratory-doctor": 0 },
    { weather: "明天晴吗" },
    { weather: 1_700_000_000_000 },
    { kind: "agent", id: "weather" },
  );
  setCommandAllow(root, "patient-a", "weather", "session");
  expect(readState(root, "patient-a")).toEqual({
    unread: { weather: 2 },
    previews: { weather: "明天晴吗" },
    lastActiveAt: { weather: 1_700_000_000_000 },
    openSurface: { kind: "agent", id: "weather" },
    commandAllow: { weather: "session" },
    delegationAllow: {},
    toolAllow: {},
    pathMountAllow: {},
  });
  if (process.platform !== "win32") {
    expect(fs.statSync(path.join(root, "users", "patient-a", "state.json")).mode & 0o777).toBe(0o600);
  }
});

it("touchLastActiveAt bumps one agent without clearing other ui fields", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-state-touch-"));
  writeUiState(
    root,
    "patient-a",
    { weather: 1 },
    { weather: "晴" },
    { weather: 10, ledger: 5 },
    { kind: "agent", id: "weather" },
  );
  const before = Date.now();
  touchLastActiveAt(root, "patient-a", "ledger", before + 1);
  const state = readState(root, "patient-a");
  expect(state.lastActiveAt).toEqual({ weather: 10, ledger: before + 1 });
  expect(state.unread).toEqual({ weather: 1 });
  expect(state.previews).toEqual({ weather: "晴" });
  expect(state.openSurface).toEqual({ kind: "agent", id: "weather" });
});

it("bumpUnread / clearUnread keep other ui fields", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-state-unread-"));
  writeUiState(root, "patient-a", { weather: 1 }, { weather: "晴" }, { weather: 10 });
  bumpUnread(root, "patient-a", "weather");
  bumpUnread(root, "patient-a", "group-room1");
  expect(readState(root, "patient-a").unread).toEqual({ weather: 2, "group-room1": 1 });
  expect(readState(root, "patient-a").previews).toEqual({ weather: "晴" });
  clearUnread(root, "patient-a", "weather");
  expect(readState(root, "patient-a").unread).toEqual({ "group-room1": 1 });
  clearUnread(root, "patient-a", "missing");
  expect(readState(root, "patient-a").unread).toEqual({ "group-room1": 1 });
});

it("setAgentPreview writes clipped text and deletes on empty", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-state-preview-"));
  writeUiState(root, "patient-a", {}, { weather: "旧" }, { weather: 1 });
  setAgentPreview(root, "patient-a", "weather", "  今天  晴朗  ");
  expect(readState(root, "patient-a").previews).toEqual({ weather: "今天 晴朗" });
  setAgentPreview(root, "patient-a", "weather", "   ");
  expect(readState(root, "patient-a").previews).toEqual({});
});

it("keeps openSurface when unread updates omit it, and accepts null to clear", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-state-keep-"));
  writeUiState(
    root,
    "patient-a",
    { weather: 1 },
    { weather: "晴" },
    { weather: 10 },
    { kind: "group", id: "g-boot" },
  );
  setCommandAllow(root, "patient-a", "weather", "agent");
  writeUiState(root, "patient-a", { weather: 3 }, { weather: "晴" }, { weather: 20 });
  expect(readState(root, "patient-a")).toEqual({
    unread: { weather: 3 },
    previews: { weather: "晴" },
    lastActiveAt: { weather: 20 },
    openSurface: { kind: "group", id: "g-boot" },
    commandAllow: { weather: "agent" },
    delegationAllow: {},
    toolAllow: {},
    pathMountAllow: {},
  });
  writeUiState(root, "patient-a", { weather: 3 }, { weather: "晴" }, { weather: 20 }, null);
  expect(readState(root, "patient-a").openSurface).toBeNull();
});

it("defaults missing previews, lastActiveAt and openSurface in legacy state.json", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-state-req-"));
  const dir = path.join(root, "users", "patient-a");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "state.json"),
    `${JSON.stringify({ unread: {}, commandAllow: { weather: "session" }, remarks: { weather: "旧备注" } }, null, 2)}\n`,
  );
  expect(readState(root, "patient-a")).toEqual({
    unread: {},
    previews: {},
    lastActiveAt: {},
    openSurface: null,
    commandAllow: { weather: "session" },
    delegationAllow: {},
    toolAllow: {},
    pathMountAllow: {},
  });
});

it("clears chat UI fields without dropping command allow or openSurface", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-state-chat-ui-"));
  writeUiState(
    root,
    "patient-a",
    { weather: 2 },
    { weather: "明天晴吗" },
    { weather: 1_700_000_000_000 },
    { kind: "agent", id: "weather" },
  );
  setCommandAllow(root, "patient-a", "weather", "agent");
  expect(clearAgentChatUi(root, "patient-a", "weather")).toEqual({
    unread: {},
    previews: {},
    lastActiveAt: {},
    openSurface: { kind: "agent", id: "weather" },
    commandAllow: { weather: "agent" },
    delegationAllow: {},
    toolAllow: {},
    pathMountAllow: {},
  });
});

it("clears only session-scoped command allow", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-state-scope-"));
  setCommandAllow(root, "patient-a", "weather", "session");
  setCommandAllow(root, "patient-a", "doctor", "agent");
  clearSessionCommandAllow(root, "patient-a", "weather");
  clearSessionCommandAllow(root, "patient-a", "doctor");
  expect(readState(root, "patient-a").commandAllow).toEqual({ doctor: "agent" });
});

it("does not downgrade agent allow to session", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-state-rank-"));
  setCommandAllow(root, "patient-a", "weather", "agent");
  setCommandAllow(root, "patient-a", "weather", "session");
  expect(readState(root, "patient-a").commandAllow).toEqual({ weather: "agent" });
});

it("persists and clears session-scoped tool allow per agent tool", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-state-tool-"));
  setToolAllow(root, "patient-a", "weather", "mcp__hospital__write", "session");
  setToolAllow(root, "patient-a", "weather", "mcp__hospital__read", "agent");
  expect(readState(root, "patient-a").toolAllow).toEqual({
    weather: {
      "mcp__hospital__write": "session",
      "mcp__hospital__read": "agent",
    },
  });
  clearSessionToolAllow(root, "patient-a", "weather");
  expect(readState(root, "patient-a").toolAllow).toEqual({
    weather: { "mcp__hospital__read": "agent" },
  });
  setToolAllow(root, "patient-a", "weather", "mcp__hospital__read", "session");
  expect(readState(root, "patient-a").toolAllow).toEqual({
    weather: { "mcp__hospital__read": "agent" },
  });
});

it("persists SDK namespaced tool allow keys with templateId slash", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-state-sdk-tool-"));
  setToolAllow(root, "patient-a", "pa", "codebuddy-sdk/Bash", "session");
  setToolAllow(root, "patient-a", "pa", "claude-sdk/Bash", "agent");
  expect(readState(root, "patient-a").toolAllow).toEqual({
    pa: {
      "codebuddy-sdk/Bash": "session",
      "claude-sdk/Bash": "agent",
    },
  });
  clearSessionToolAllow(root, "patient-a", "pa");
  expect(readState(root, "patient-a").toolAllow).toEqual({
    pa: { "claude-sdk/Bash": "agent" },
  });
});

it("reads local package versions from instance.json", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-local-ver-"));
  const agentRoot = path.join(root, "users", "patient-a", "agents", "weather");
  fs.mkdirSync(agentRoot, { recursive: true });
  fs.writeFileSync(
    path.join(agentRoot, "instance.json"),
    JSON.stringify({ agent_id: "weather", package_version: 3 }),
  );
  expect(readLocalPackageVersions(root, "patient-a")).toEqual({ weather: 3 });
  expect(readLocalPackageVersions(root, "patient-b")).toEqual({});
});

it("exposes state through the loopback API", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-state-api-"));
  const local = await startLocalServer({
    backendUrl: "http://127.0.0.1:9",
    userDataRoot: root,
    host: "127.0.0.1",
    port: 0,
  });
  try {
    const empty = await fetch(`${local.url}/state?user_id=patient-a`, {
      headers: { authorization: "Bearer token" },
    });
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({
      unread: {},
      previews: {},
      last_active_at: {},
      open_surface: null,
      command_allow: {},
    });

    const saved = await fetch(`${local.url}/state`, {
      method: "POST",
      headers: { authorization: "Bearer token", "content-type": "application/json" },
      body: JSON.stringify({
        user_id: "patient-a",
        unread: { weather: 1 },
        previews: { weather: "晴" },
        last_active_at: { weather: 42 },
        open_surface: { kind: "agent", id: "weather" },
      }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      unread: { weather: 1 },
      previews: { weather: "晴" },
      last_active_at: { weather: 42 },
      open_surface: { kind: "agent", id: "weather" },
      command_allow: {},
    });
    expect(readState(root, "patient-a")).toEqual({
      unread: { weather: 1 },
      previews: { weather: "晴" },
      lastActiveAt: { weather: 42 },
      openSurface: { kind: "agent", id: "weather" },
      commandAllow: {},
      delegationAllow: {},
      toolAllow: {},
      pathMountAllow: {},
    });

    // 省略 open_surface 时保留原记忆
    const keepSurface = await fetch(`${local.url}/state`, {
      method: "POST",
      headers: { authorization: "Bearer token", "content-type": "application/json" },
      body: JSON.stringify({
        user_id: "patient-a",
        unread: { weather: 2 },
        previews: { weather: "多云" },
        last_active_at: { weather: 43 },
      }),
    });
    expect(keepSurface.status).toBe(200);
    expect(await keepSurface.json()).toMatchObject({
      unread: { weather: 2 },
      open_surface: { kind: "agent", id: "weather" },
    });

    const missingPreviews = await fetch(`${local.url}/state`, {
      method: "POST",
      headers: { authorization: "Bearer token", "content-type": "application/json" },
      body: JSON.stringify({ user_id: "patient-a", unread: { weather: 2 } }),
    });
    expect(missingPreviews.status).toBe(400);

    // 群未读与单聊共用 unread 表，键为 group-<id>（须过 AGENT_ID）。
    const groupUnread = await fetch(`${local.url}/state`, {
      method: "POST",
      headers: { authorization: "Bearer token", "content-type": "application/json" },
      body: JSON.stringify({
        user_id: "patient-a",
        unread: { "group-gUnread01": 1, weather: 1 },
        previews: { weather: "晴" },
        last_active_at: { weather: 42 },
      }),
    });
    expect(groupUnread.status).toBe(200);
    expect(await groupUnread.json()).toMatchObject({
      unread: { "group-gUnread01": 1, weather: 1 },
    });

    const colonRejected = await fetch(`${local.url}/state`, {
      method: "POST",
      headers: { authorization: "Bearer token", "content-type": "application/json" },
      body: JSON.stringify({
        user_id: "patient-a",
        unread: { "group:gUnread01": 1 },
        previews: {},
        last_active_at: {},
      }),
    });
    expect(colonRejected.status).toBe(400);
  } finally {
    await local.close();
  }
});
