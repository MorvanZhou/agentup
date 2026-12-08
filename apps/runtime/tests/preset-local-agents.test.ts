import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, it } from "vitest";

import { deleteLocalAgent, listLocalAgents } from "../src/local/agents/local-agent.js";
import {
  dismissPresetLocalAgent,
  ensurePresetLocalAgents,
  loadPresetTemplate,
  PRESET_LOCAL_AGENT_IDS,
  PRESET_LOCAL_KEYS,
} from "../src/local/agents/preset-local-agents.js";
import { migrateUserData } from "../src/local/user/migrate.js";
import { startLocalServer } from "../src/local/server.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-preset-"));
  roots.push(root);
  return root;
}

function presetsRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../preset-agents");
}

const FIXED_IDS = [...PRESET_LOCAL_KEYS].map((key) => PRESET_LOCAL_AGENT_IDS[key]).sort();

it("ensure seeds three local agents with fixed loc ids", async () => {
  const userDataRoot = tempRoot();
  const root = presetsRoot();

  await ensurePresetLocalAgents(userDataRoot, "guest", "zh", { presetsRoot: root });

  const listed = listLocalAgents(userDataRoot, "guest");
  expect(listed).toHaveLength(3);
  expect(listed.map((card) => card.agentId).sort()).toEqual(FIXED_IDS);
  expect(listed.map((card) => card.presetKey).sort()).toEqual([...PRESET_LOCAL_KEYS].sort());

  for (const card of listed) {
    expect(card.skills.length).toBeGreaterThan(0);
    expect(card.rules.length).toBeGreaterThan(0);
  }

  await ensurePresetLocalAgents(userDataRoot, "guest", "zh", { presetsRoot: root });
  expect(listLocalAgents(userDataRoot, "guest").map((card) => card.agentId).sort()).toEqual(
    FIXED_IDS,
  );
});

it("same fixed id already present skips create", async () => {
  const userDataRoot = tempRoot();
  const root = presetsRoot();
  await ensurePresetLocalAgents(userDataRoot, "guest", "zh", { presetsRoot: root });
  const before = fs.statSync(
    path.join(userDataRoot, "users", "guest", "agents", "loc-browserassist", "instance.json"),
  ).mtimeMs;

  await ensurePresetLocalAgents(userDataRoot, "guest", "zh", { presetsRoot: root });
  const after = fs.statSync(
    path.join(userDataRoot, "users", "guest", "agents", "loc-browserassist", "instance.json"),
  ).mtimeMs;
  expect(after).toBe(before);
  expect(listLocalAgents(userDataRoot, "guest")).toHaveLength(3);
});

it("template bump refreshes .pi but keeps fixed loc-id and sessions", async () => {
  const userDataRoot = tempRoot();
  const staging = path.join(tempRoot(), "presets");
  fs.cpSync(presetsRoot(), staging, { recursive: true });

  await ensurePresetLocalAgents(userDataRoot, "guest", "zh", { presetsRoot: staging });
  const agentId = PRESET_LOCAL_AGENT_IDS["browser-assistant"];
  const visitRoot = path.join(userDataRoot, "users", "guest", "agents", agentId);
  const sessionFile = path.join(visitRoot, "sessions", "main.jsonl");
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
  fs.writeFileSync(sessionFile, '{"keep":true}\n');

  const agentsMd = path.join(staging, "browser-assistant", "package", "AGENTS.md");
  fs.writeFileSync(agentsMd, `${fs.readFileSync(agentsMd, "utf8").trim()}\n\n<!-- bump-v2 -->\n`);
  fs.writeFileSync(
    path.join(staging, "browser-assistant", "preset.json"),
    `${JSON.stringify(
      {
        preset_key: "browser-assistant",
        agent_id: "loc-browserassist",
        template_version: 2,
      },
      null,
      2,
    )}\n`,
  );

  await ensurePresetLocalAgents(userDataRoot, "guest", "zh", { presetsRoot: staging });

  const after = listLocalAgents(userDataRoot, "guest").find(
    (card) => card.presetKey === "browser-assistant",
  )!;
  expect(after.agentId).toBe(agentId);
  expect(after.rules).toMatch(/bump-v2/);
  expect(fs.readFileSync(sessionFile, "utf8")).toBe('{"keep":true}\n');
});

it("dismissed preset is not recreated on ensure", async () => {
  const userDataRoot = tempRoot();
  const root = presetsRoot();
  await ensurePresetLocalAgents(userDataRoot, "guest", "zh", { presetsRoot: root });

  dismissPresetLocalAgent(userDataRoot, "guest", "browser-assistant");
  deleteLocalAgent(userDataRoot, "guest", PRESET_LOCAL_AGENT_IDS["browser-assistant"]);

  await ensurePresetLocalAgents(userDataRoot, "guest", "zh", { presetsRoot: root });
  const keys = listLocalAgents(userDataRoot, "guest").map((card) => card.presetKey);
  expect(keys).not.toContain("browser-assistant");
  expect(keys.filter(Boolean)).toHaveLength(2);
});

it("ensure reaps dismissed preset dirs left on disk so sidebar has no empty twin", async () => {
  const userDataRoot = tempRoot();
  const root = presetsRoot();
  await ensurePresetLocalAgents(userDataRoot, "u1", "zh", { presetsRoot: root });
  dismissPresetLocalAgent(userDataRoot, "u1", "browser-assistant");
  // 模拟「只 dismiss、目录残留」：不 delete，再 ensure
  expect(
    fs.existsSync(
      path.join(
        userDataRoot,
        "users",
        "u1",
        "agents",
        PRESET_LOCAL_AGENT_IDS["browser-assistant"],
        "instance.json",
      ),
    ),
  ).toBe(true);

  await ensurePresetLocalAgents(userDataRoot, "u1", "zh", { presetsRoot: root });
  expect(
    listLocalAgents(userDataRoot, "u1").map((c) => c.agentId),
  ).not.toContain(PRESET_LOCAL_AGENT_IDS["browser-assistant"]);
});

it("migrate-user carries preset local agents and ledger", async () => {
  const userDataRoot = tempRoot();
  const root = presetsRoot();
  await ensurePresetLocalAgents(userDataRoot, "guest", "zh", { presetsRoot: root });

  migrateUserData(userDataRoot, "guest", "u-real");

  expect(fs.existsSync(path.join(userDataRoot, "users", "guest"))).toBe(false);
  expect(listLocalAgents(userDataRoot, "u-real").map((card) => card.agentId).sort()).toEqual(
    FIXED_IDS,
  );
  expect(fs.existsSync(path.join(userDataRoot, "users", "u-real", "presets.json"))).toBe(true);
});

it("logout→guest reseed then login does not duplicate preset agents", async () => {
  const userDataRoot = tempRoot();
  const root = presetsRoot();

  await ensurePresetLocalAgents(userDataRoot, "guest", "zh", { presetsRoot: root });
  migrateUserData(userDataRoot, "guest", "u-real");
  expect(listLocalAgents(userDataRoot, "u-real").map((c) => c.agentId).sort()).toEqual(FIXED_IDS);

  // 登出后空 guest 再种子同一批固定 id
  await ensurePresetLocalAgents(userDataRoot, "guest", "zh", { presetsRoot: root });
  expect(listLocalAgents(userDataRoot, "guest").map((c) => c.agentId).sort()).toEqual(FIXED_IDS);

  migrateUserData(userDataRoot, "guest", "u-real");
  const after = listLocalAgents(userDataRoot, "u-real");
  expect(after).toHaveLength(3);
  expect(after.map((c) => c.agentId).sort()).toEqual(FIXED_IDS);
});

it("dedupe renames legacy random id onto fixed loc id", async () => {
  const userDataRoot = tempRoot();
  const root = presetsRoot();
  await ensurePresetLocalAgents(userDataRoot, "guest", "zh", { presetsRoot: root });

  const fixedId = PRESET_LOCAL_AGENT_IDS["browser-assistant"];
  const legacyId = "loc-legacybr01";
  const from = path.join(userDataRoot, "users", "guest", "agents", fixedId);
  const to = path.join(userDataRoot, "users", "guest", "agents", legacyId);
  fs.renameSync(from, to);
  const instance = JSON.parse(fs.readFileSync(path.join(to, "instance.json"), "utf8")) as {
    agent_id: string;
  };
  instance.agent_id = legacyId;
  fs.writeFileSync(path.join(to, "instance.json"), `${JSON.stringify(instance, null, 2)}\n`);

  await ensurePresetLocalAgents(userDataRoot, "guest", "zh", { presetsRoot: root });
  expect(listLocalAgents(userDataRoot, "guest").map((c) => c.agentId).sort()).toEqual(FIXED_IDS);
  expect(fs.existsSync(to)).toBe(false);
});

it("GET /agents/local lazily seeds presets", async () => {
  const userDataRoot = tempRoot();
  const root = presetsRoot();
  const previous = process.env.AGENTUP_PRESET_AGENTS_ROOT;
  process.env.AGENTUP_PRESET_AGENTS_ROOT = root;
  const local = await startLocalServer({
    backendUrl: "http://127.0.0.1:9",
    userDataRoot,
    host: "127.0.0.1",
    port: 0,
  });
  try {
    const response = await fetch(`${local.url}/agents/local?user_id=guest`, {
      headers: { authorization: "Bearer guest", "x-ui-locale": "zh" },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      agents: Array<{ agent_id: string; preset_key: string | null }>;
    };
    expect(body.agents.map((a) => a.agent_id).sort()).toEqual(FIXED_IDS);
  } finally {
    await local.close();
    if (previous === undefined) delete process.env.AGENTUP_PRESET_AGENTS_ROOT;
    else process.env.AGENTUP_PRESET_AGENTS_ROOT = previous;
  }
});

it("DELETE /agents/local marks preset dismissed", async () => {
  const userDataRoot = tempRoot();
  const root = presetsRoot();
  process.env.AGENTUP_PRESET_AGENTS_ROOT = root;
  const local = await startLocalServer({
    backendUrl: "http://127.0.0.1:9",
    userDataRoot,
    host: "127.0.0.1",
    port: 0,
  });
  try {
    await fetch(`${local.url}/agents/local?user_id=guest`, {
      headers: { authorization: "Bearer guest" },
    });
    const deleted = await fetch(
      `${local.url}/agents/local/loc-browserassist?user_id=guest`,
      { method: "DELETE", headers: { authorization: "Bearer guest" } },
    );
    expect(deleted.status).toBe(200);

    const again = await fetch(`${local.url}/agents/local?user_id=guest`, {
      headers: { authorization: "Bearer guest" },
    });
    const againBody = (await again.json()) as {
      agents: Array<{ preset_key: string | null }>;
    };
    expect(againBody.agents.map((a) => a.preset_key)).not.toContain("browser-assistant");
  } finally {
    await local.close();
    delete process.env.AGENTUP_PRESET_AGENTS_ROOT;
  }
});

it("loadPresetTemplate reads runtime preset-agents layout", () => {
  const root = presetsRoot();
  const presetMeta = JSON.parse(
    fs.readFileSync(path.join(root, "computer-assistant", "preset.json"), "utf8"),
  ) as { template_version: number };
  const template = loadPresetTemplate("computer-assistant", root);
  expect(template?.key).toBe("computer-assistant");
  expect(template?.agentId).toBe("loc-computerassist");
  expect(presetMeta.template_version).toBeGreaterThan(1);
  expect(template?.templateVersion).toBe(presetMeta.template_version);
  expect(template?.packageRoot).toMatch(/package$/);
  expect(template?.avatarPath).toBeTruthy();
});
