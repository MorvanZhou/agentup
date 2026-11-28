import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { BackendClientError } from "../src/control/errors.js";
import { isCloudAuthSkip, type CloudGroup } from "../src/control/groups-api.js";
import { packTarGz } from "../src/package/archive.js";
import { packageDigest } from "../src/package/digest.js";
import { reconcileGroups } from "../src/local/group-cloud.js";
import { resolveGroupMembers } from "../src/local/group-member-names.js";
import { GroupStore } from "../src/session/group/store.js";

const memberAlpha = "alpha1";
const memberBeta = "beta2";
const filesAlpha = { "SYSTEM.md": Buffer.from("你是Alpha。岗位：产品。") };
const filesBeta = { "SYSTEM.md": Buffer.from("你是Beta。岗位：开发。") };
const packageManifest = { version: 1, tools: [] as string[], modelCapabilities: [] as string[] };
const digestAlpha = packageDigest(packageManifest, filesAlpha);
const digestBeta = packageDigest(packageManifest, filesBeta);
const archiveAlphaPromise = packTarGz(filesAlpha);
const archiveBetaPromise = packTarGz(filesBeta);

afterEach(() => {
  vi.unstubAllGlobals();
});

it("skips cloud sync only on 401", () => {
  expect(isCloudAuthSkip(new BackendClientError("未登录", 401))).toBe(true);
  expect(isCloudAuthSkip(new BackendClientError("找不到群", 404))).toBe(false);
  expect(isCloudAuthSkip(new Error("network"))).toBe(false);
});

it("reconcile pulls cloud-only groups and backfills local-only", async () => {
  const pulled: string[] = [];
  const upserted: string[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && url.endsWith("/v1/groups")) {
      return jsonResponse({
        groups: [
          cloudRow("cloud1", "云端群", ["a1", "b2"]),
          cloudRow("both1", "云端旧名", ["a1", "b2"]),
        ],
      });
    }
    if (method === "POST" && url.endsWith("/v1/groups")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { group_id?: string };
      upserted.push(body.group_id ?? "");
      return jsonResponse(cloudRow(body.group_id ?? "x", "local", ["a1", "b2"]));
    }
    return new Response("nope", { status: 404 });
  }) as typeof fetch;

  const result = await reconcileGroups(
    "http://cloud.test",
    "tok",
    [
      {
        id: "both1",
        title: "本机名",
        members: [
          { agentId: "a1", name: "A" },
          { agentId: "b2", name: "B" },
        ],
      },
      {
        id: "local1",
        title: "仅本机",
        members: [
          { agentId: "a1", name: "A" },
          { agentId: "b2", name: "B" },
        ],
      },
    ],
    async (cloud: CloudGroup) => {
      pulled.push(cloud.groupId);
    },
    fetchImpl,
  );

  expect(result.pulled).toBe(1);
  expect(pulled).toEqual(["cloud1"]);
  expect(upserted).toEqual(["local1"]);
});

it("reconcile skips pull and backfill on guest 401", async () => {
  const pull = vi.fn();
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: "未登录" }), { status: 401 })) as typeof fetch;
  const result = await reconcileGroups(
    "http://cloud.test",
    "guest",
    [
      {
        id: "local1",
        title: "仅本机",
        members: [
          { agentId: "a1", name: "A" },
          { agentId: "b2", name: "B" },
        ],
      },
    ],
    pull,
    fetchImpl,
  );
  expect(result.pulled).toBe(0);
  expect(pull).not.toHaveBeenCalled();
});

it("createWithId restores empty shell and does not overwrite local", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-group-pull-"));
  const store = new GroupStore(root);
  const first = store.createWithId({
    id: "grpshell1",
    userId: "u1",
    title: "云端标题",
    members: [
      { agentId: "a1", name: "Alice" },
      { agentId: "b2", name: "Bob" },
    ],
  });
  expect(first.id).toBe("grpshell1");
  expect(first.title).toBe("云端标题");
  expect(first.lines).toEqual([]);
  expect(first.phase).toBe("idle");

  store.rename("u1", "grpshell1", "本机改名");
  const again = store.createWithId({
    id: "grpshell1",
    userId: "u1",
    title: "云端旧名",
    members: [
      { agentId: "c3", name: "Carl" },
      { agentId: "d4", name: "Dana" },
    ],
  });
  expect(again.title).toBe("本机改名");
  expect(again.members.map((m) => m.agentId)).toEqual(["a1", "b2"]);
});

it("resolveGroupMembers uses disk name or falls back to agent id", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-group-names-"));
  const agentRoot = path.join(root, "users", "u1", "agents", "agent-a");
  fs.mkdirSync(path.join(agentRoot, "cwd", ".pi"), { recursive: true });
  fs.writeFileSync(
    path.join(agentRoot, "instance.json"),
    JSON.stringify({ name: "映月", role: "编辑", package_version: 1, package_digest: "d1" }),
  );
  const members = resolveGroupMembers(root, "u1", ["agent-a", "missing-z"]);
  expect(members).toEqual([
    { agentId: "agent-a", name: "映月" },
    { agentId: "missing-z", name: "missing-z" },
  ]);
});

it("GET /groups pulls cloud shell onto empty device and syncs member packages", async () => {
  const { startLocalServer } = await import("../src/local/server.js");
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-group-http-pull-"));
  const originalFetch = globalThis.fetch;
  const [archiveAlpha, archiveBeta] = await Promise.all([archiveAlphaPromise, archiveBetaPromise]);
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    // 本机 loopback 仍走真 fetch；只拦控制面
    if (!url.includes("cloud.test")) return originalFetch(input, init);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/v1/groups") && method === "GET") {
      return jsonResponse({
        groups: [cloudRow("remote99", "跨设备群", [memberAlpha, memberBeta])],
      });
    }
    if (url.includes("/v1/groups") && method === "POST") {
      return jsonResponse(cloudRow("x", "x", [memberAlpha, memberBeta]));
    }
    if (url.includes("/v1/recruits") && method === "GET") {
      return jsonResponse({
        recruits: [
          recruitRow("u1", memberAlpha, digestAlpha),
          recruitRow("u1", memberBeta, digestBeta),
        ],
      });
    }
    if (url.includes(`/v1/agents/${memberAlpha}/package`) && method === "GET") {
      return packageResponse(memberAlpha, digestAlpha, "Alpha", archiveAlpha);
    }
    if (url.includes(`/v1/agents/${memberBeta}/package`) && method === "GET") {
      return packageResponse(memberBeta, digestBeta, "Beta", archiveBeta);
    }
    return new Response(JSON.stringify({ error: "nope" }), { status: 404 });
  }) as typeof fetch;
  const local = await startLocalServer({
    host: "127.0.0.1",
    port: 0,
    userDataRoot: dataRoot,
    backendUrl: "http://cloud.test",
  });
  try {
    const listed = await originalFetch(`${local.url}/groups?user_id=u1`, {
      headers: { authorization: "Bearer tok" },
    });
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as {
      groups: Array<{ id: string; title: string; members: Array<{ agentId: string; name: string }> }>;
    };
    expect(body.groups).toHaveLength(1);
    expect(body.groups[0]?.id).toBe("remote99");
    expect(body.groups[0]?.title).toBe("跨设备群");
    // sync 后用投影名片补显示名，不再回落成 agentId
    expect(body.groups[0]?.members).toEqual([
      { agentId: memberAlpha, name: "Alpha" },
      { agentId: memberBeta, name: "Beta" },
    ]);
    // 索引已落盘
    expect(
      fs.existsSync(path.join(dataRoot, "users", "u1", ".runtime", "groups", "remote99.json")),
    ).toBe(true);
    // 成员运行包已投影（跨设备可开聊）
    expect(
      fs.existsSync(path.join(dataRoot, "users", "u1", "agents", memberAlpha, "instance.json")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(dataRoot, "users", "u1", "agents", memberBeta, "cwd", ".pi", "SYSTEM.md")),
    ).toBe(true);
  } finally {
    await local.close();
    globalThis.fetch = originalFetch;
  }
});

it("GET /groups heals existing shell that only had avatars", async () => {
  const { startLocalServer } = await import("../src/local/server.js");
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-group-http-heal-"));
  const store = new GroupStore(dataRoot);
  store.createWithId({
    id: "shell001",
    userId: "u1",
    title: "开发小队",
    members: [
      { agentId: memberAlpha, name: memberAlpha },
      { agentId: memberBeta, name: memberBeta },
    ],
  });
  // 模拟跨设备只缓存过头像、未投影运行包
  for (const agentId of [memberAlpha, memberBeta]) {
    const assets = path.join(dataRoot, "users", "u1", "agents", agentId, "assets");
    fs.mkdirSync(assets, { recursive: true });
    fs.writeFileSync(path.join(assets, "avatar.webp"), Buffer.from("fake"));
  }
  const originalFetch = globalThis.fetch;
  const [archiveAlpha, archiveBeta] = await Promise.all([archiveAlphaPromise, archiveBetaPromise]);
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes("cloud.test")) return originalFetch(input, init);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/v1/groups") && method === "GET") {
      return jsonResponse({
        groups: [cloudRow("shell001", "开发小队", [memberAlpha, memberBeta])],
      });
    }
    if (url.includes("/v1/recruits") && method === "GET") {
      return jsonResponse({
        recruits: [
          recruitRow("u1", memberAlpha, digestAlpha),
          recruitRow("u1", memberBeta, digestBeta),
        ],
      });
    }
    if (url.includes(`/v1/agents/${memberAlpha}/package`) && method === "GET") {
      return packageResponse(memberAlpha, digestAlpha, "Alpha", archiveAlpha);
    }
    if (url.includes(`/v1/agents/${memberBeta}/package`) && method === "GET") {
      return packageResponse(memberBeta, digestBeta, "Beta", archiveBeta);
    }
    return jsonResponse({});
  }) as typeof fetch;
  const local = await startLocalServer({
    host: "127.0.0.1",
    port: 0,
    userDataRoot: dataRoot,
    backendUrl: "http://cloud.test",
  });
  try {
    const listed = await originalFetch(`${local.url}/groups?user_id=u1`, {
      headers: { authorization: "Bearer tok" },
    });
    expect(listed.status).toBe(200);
    expect(
      fs.existsSync(path.join(dataRoot, "users", "u1", "agents", memberAlpha, "instance.json")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(dataRoot, "users", "u1", "agents", memberBeta, "instance.json")),
    ).toBe(true);
  } finally {
    await local.close();
    globalThis.fetch = originalFetch;
  }
});

it("POST /groups/:id/messages syncs missing holder before opening turn", async () => {
  const { startLocalServer } = await import("../src/local/server.js");
  const { setModelEnabled, upsertProviderConnection } = await import("../src/config/provider/index.js");
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-group-msg-sync-"));
  // 统一模型路径需要本机已启用连接，否则会卡在密钥/缺模型，测不到 sync
  upsertProviderConnection(dataRoot, {
    templateId: "ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    customModelId: "qwen",
  });
  setModelEnabled(dataRoot, { templateId: "ollama", modelId: "qwen" }, true);
  const store = new GroupStore(dataRoot);
  store.createWithId({
    id: "msgsync1",
    userId: "u1",
    title: "开发小队",
    members: [
      { agentId: memberAlpha, name: "Alpha" },
      { agentId: memberBeta, name: "Beta" },
    ],
    defaultHolderId: memberAlpha,
  });
  const opened: string[] = [];
  const originalFetch = globalThis.fetch;
  const archiveAlpha = await archiveAlphaPromise;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes("cloud.test")) return originalFetch(input, init);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/v1/groups") && method === "GET") {
      return jsonResponse({ groups: [] });
    }
    if (url.includes("/v1/recruits") && method === "GET") {
      return jsonResponse({
        recruits: [
          recruitRow("u1", memberAlpha, digestAlpha),
          recruitRow("u1", memberBeta, digestBeta),
        ],
      });
    }
    if (url.includes(`/v1/agents/${memberAlpha}/package`) && method === "GET") {
      return packageResponse(memberAlpha, digestAlpha, "Alpha", archiveAlpha);
    }
    return jsonResponse({});
  }) as typeof fetch;
  const local = await startLocalServer(
    {
      host: "127.0.0.1",
      port: 0,
      userDataRoot: dataRoot,
      backendUrl: "http://cloud.test",
    },
    {
      openPrompt: async (visit) => {
        opened.push(visit.agentId);
        return {
          prompt: async () => undefined,
          dispose: async () => undefined,
        };
      },
    },
  );
  try {
    const res = await originalFetch(`${local.url}/groups/msgsync1/messages`, {
      method: "POST",
      headers: { authorization: "Bearer tok", "content-type": "application/json" },
      body: JSON.stringify({ user_id: "u1", text: "hi" }),
    });
    expect(res.status).toBe(200);
    // 发消息路径必须把缺投影的执掌者 sync 下来（跨设备半拉壳的修复点）
    expect(
      fs.existsSync(path.join(dataRoot, "users", "u1", "agents", memberAlpha, "instance.json")),
    ).toBe(true);
    await vi.waitFor(() => {
      const room = store.get("u1", "msgsync1");
      // 若 visit 仍打不开会立刻 noteReply「无法打开…」；其它模型/密钥问题不挡本测主契约
      expect(room.lines.some((line) => line.text?.includes("无法打开这位成员的会话"))).toBe(false);
      expect(
        opened.includes(memberAlpha) ||
          room.holderSpeaking === true ||
          room.lines.some((line) => line.role === "agent"),
      ).toBe(true);
    });
  } finally {
    await local.close();
    globalThis.fetch = originalFetch;
  }
});

it("GET /groups keeps local title when cloud has same id", async () => {
  const { startLocalServer } = await import("../src/local/server.js");
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-group-http-keep-"));
  const store = new GroupStore(dataRoot);
  store.createWithId({
    id: "keepme01",
    userId: "u1",
    title: "本机标题",
    members: [
      { agentId: "a1", name: "A" },
      { agentId: "b2", name: "B" },
    ],
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes("cloud.test")) return originalFetch(input, init);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/v1/groups") && method === "GET") {
      return jsonResponse({
        groups: [cloudRow("keepme01", "云端旧标题", ["a1", "b2", "c3", "d4"])],
      });
    }
    return jsonResponse({});
  }) as typeof fetch;
  const local = await startLocalServer({
    host: "127.0.0.1",
    port: 0,
    userDataRoot: dataRoot,
    backendUrl: "http://cloud.test",
  });
  try {
    const listed = await originalFetch(`${local.url}/groups?user_id=u1`, {
      headers: { authorization: "Bearer tok" },
    });
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as {
      groups: Array<{ id: string; title: string; members: Array<{ agentId: string }> }>;
    };
    expect(body.groups).toHaveLength(1);
    expect(body.groups[0]?.title).toBe("本机标题");
    expect(body.groups[0]?.members.map((m) => m.agentId)).toEqual(["a1", "b2"]);
  } finally {
    await local.close();
    globalThis.fetch = originalFetch;
  }
});

it("PUT /groups/:id/members upserts cloud meta then updates local", async () => {
  const { startLocalServer } = await import("../src/local/server.js");
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-group-members-ok-"));
  const store = new GroupStore(dataRoot);
  store.createWithId({
    id: "membrs01",
    userId: "u1",
    title: "小队",
    members: [
      { agentId: "a1", name: "A" },
      { agentId: "b2", name: "B" },
      { agentId: "c3", name: "C" },
    ],
  });
  const upsertBodies: Array<{ group_id?: string; members?: string[] }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes("cloud.test")) return originalFetch(input, init);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/v1/groups") && method === "GET") {
      return jsonResponse({ groups: [] });
    }
    if (url.includes("/v1/groups") && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        group_id?: string;
        members?: string[];
      };
      upsertBodies.push(body);
      return jsonResponse(cloudRow(body.group_id ?? "x", "小队", body.members ?? []));
    }
    return jsonResponse({});
  }) as typeof fetch;
  const local = await startLocalServer({
    host: "127.0.0.1",
    port: 0,
    userDataRoot: dataRoot,
    backendUrl: "http://cloud.test",
  });
  try {
    const res = await originalFetch(`${local.url}/groups/membrs01/members`, {
      method: "PUT",
      headers: { authorization: "Bearer tok", "content-type": "application/json" },
      body: JSON.stringify({
        user_id: "u1",
        members: [
          { agentId: "a1", name: "A" },
          { agentId: "b2", name: "B" },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      group: { members: Array<{ agentId: string }> };
    };
    expect(body.group.members.map((m) => m.agentId)).toEqual(["a1", "b2"]);
    expect(upsertBodies).toEqual([{ group_id: "membrs01", members: ["a1", "b2"], title: "小队" }]);
    expect(store.peek("u1", "membrs01").members.map((m) => m.agentId)).toEqual(["a1", "b2"]);
  } finally {
    await local.close();
    globalThis.fetch = originalFetch;
  }
});

it("PUT /groups/:id/members leaves local unchanged when cloud upsert fails", async () => {
  const { startLocalServer } = await import("../src/local/server.js");
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-group-members-fail-"));
  const store = new GroupStore(dataRoot);
  store.createWithId({
    id: "membrs02",
    userId: "u1",
    title: "小队",
    members: [
      { agentId: "a1", name: "A" },
      { agentId: "b2", name: "B" },
      { agentId: "c3", name: "C" },
    ],
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes("cloud.test")) return originalFetch(input, init);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/v1/groups") && method === "GET") {
      return jsonResponse({ groups: [] });
    }
    if (url.includes("/v1/groups") && method === "POST") {
      return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
    }
    return jsonResponse({});
  }) as typeof fetch;
  const local = await startLocalServer({
    host: "127.0.0.1",
    port: 0,
    userDataRoot: dataRoot,
    backendUrl: "http://cloud.test",
  });
  try {
    const res = await originalFetch(`${local.url}/groups/membrs02/members`, {
      method: "PUT",
      headers: { authorization: "Bearer tok", "content-type": "application/json" },
      body: JSON.stringify({
        user_id: "u1",
        members: [
          { agentId: "a1", name: "A" },
          { agentId: "b2", name: "B" },
        ],
      }),
    });
    expect(res.status).toBe(500);
    expect(store.peek("u1", "membrs02").members.map((m) => m.agentId)).toEqual([
      "a1",
      "b2",
      "c3",
    ]);
  } finally {
    await local.close();
    globalThis.fetch = originalFetch;
  }
});

function cloudRow(groupId: string, title: string, members: string[]) {
  return {
    group_id: groupId,
    title,
    members,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

function recruitRow(userId: string, agentId: string, digest: string) {
  return {
    user_id: userId,
    agent_id: agentId,
    name: agentId,
    latest_version: 1,
    latest_digest: digest,
  };
}

function packageResponse(agentId: string, digest: string, name: string, archive: Uint8Array): Response {
  return new Response(Buffer.from(archive), {
    status: 200,
    headers: {
      "content-type": "application/gzip",
      "x-agent-id": agentId,
      "x-package-version": "1",
      "x-package-digest": digest,
      "x-package-name": encodeURIComponent(name),
      "x-package-background": encodeURIComponent("demo"),
    },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
