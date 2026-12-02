import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  writeCachedAvatarDataUrl,
  writeCachedUserAvatarDataUrl,
} from "../../local/agents/cached-avatar.js";
import { createLocalAgent } from "../../local/agents/local-agent.js";
import {
  ensurePersonalAssistant,
  writePersonalAssistantProfile,
} from "../../local/assistant/personal-assistant.js";
import {
  clampRemoteAvatarDataUrl,
  REMOTE_AVATAR_DATA_URL_MAX_CHARS,
  resolveRemoteAgentAvatar,
  resolveRemoteAvatarRef,
  resolveRemoteGroupFaces,
  resolveRemoteUserAvatar,
} from "./visit-avatar.js";

/** 1×1 PNG，过 decodeAvatar 签名校验 */
const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("clampRemoteAvatarDataUrl", () => {
  it("drops oversized data URLs so list_visits stays under Gateway frame limit", () => {
    expect(clampRemoteAvatarDataUrl(TINY_PNG)).toBe(TINY_PNG);
    const huge = `data:image/png;base64,${"A".repeat(REMOTE_AVATAR_DATA_URL_MAX_CHARS)}`;
    expect(clampRemoteAvatarDataUrl(huge)).toBeUndefined();
  });
});

describe("resolveRemoteAvatarRef", () => {
  it("prefers small local data URL over COS so signed links do not expire in /app", () => {
    const cos =
      "https://files.agentup.me/prod/avatars/agents/abc/1.webp?q-sign-algorithm=sha1&q-sign-time=1;2";
    expect(resolveRemoteAvatarRef(TINY_PNG, cos)).toBe(TINY_PNG);
    expect(resolveRemoteAvatarRef(undefined, cos)).toBe(cos);
    const huge = `data:image/png;base64,${"A".repeat(REMOTE_AVATAR_DATA_URL_MAX_CHARS)}`;
    expect(resolveRemoteAvatarRef(huge, cos)).toBe(cos);
  });
});

describe("resolveRemoteAgentAvatar", () => {
  it("reads personal / local / recruited small data URLs (not COS)", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-avatar-"));
    const userId = "u-av";
    ensurePersonalAssistant(root, userId);
    writePersonalAssistantProfile(
      root,
      userId,
      { name: "助理", role: "r", background: "b", avatarDataUrl: TINY_PNG },
      "zh",
    );
    const local = await createLocalAgent(
      root,
      userId,
      {
        name: "本机",
        role: "r",
        background: "b",
        rules: "c",
        avatarDataUrl: TINY_PNG,
      },
      "zh",
    );
    const cos = "https://files.agentup.me/prod/avatars/agents/weather-bot/1.webp?sig=1";
    writeCachedAvatarDataUrl(root, userId, "weather-bot", TINY_PNG, cos);

    expect(resolveRemoteAgentAvatar(root, userId, "personal-assistant")).toBe(TINY_PNG);
    expect(resolveRemoteAgentAvatar(root, userId, local.agentId)).toBe(TINY_PNG);
    expect(resolveRemoteAgentAvatar(root, userId, "weather-bot")).toBe(TINY_PNG);
    expect(resolveRemoteAgentAvatar(root, userId, "missing-agent")).toBeUndefined();
  });
});

describe("resolveRemoteGroupFaces / user", () => {
  it("builds up to 4 faces; user avatar prefers local data URL", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-faces-"));
    const userId = "u-faces";
    const cos = "https://files.agentup.me/prod/avatars/users/u-faces/1.webp?sig=1";
    writeCachedUserAvatarDataUrl(root, userId, TINY_PNG, cos);
    const a = await createLocalAgent(
      root,
      userId,
      { name: "A", role: "r", background: "b", rules: "c", avatarDataUrl: TINY_PNG },
      "zh",
    );
    const faces = resolveRemoteGroupFaces(root, userId, [
      { agentId: a.agentId },
      { agentId: "no-avatar" },
      { agentId: "x3" },
      { agentId: "x4" },
      { agentId: "x5" },
    ]);
    expect(faces).toHaveLength(4);
    expect(faces[0]?.avatar_url?.startsWith("data:image/png")).toBe(true);
    expect(faces[1]?.avatar_url).toBeUndefined();
    expect(resolveRemoteUserAvatar(root, userId)).toBe(TINY_PNG);
  });
});
