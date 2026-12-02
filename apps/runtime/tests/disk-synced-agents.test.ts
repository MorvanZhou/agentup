import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, expect, it } from "vitest";

import {
  listDiskSyncedAgents,
  patchProjectedAgentCard,
} from "../src/local/agents/disk-synced.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-disk-synced-"));
  roots.push(root);
  return root;
}

it("lists projected market agents and skips loc-*", () => {
  const root = tempRoot();
  const user = "guest";
  const marketRoot = path.join(root, "users", user, "agents", "ExAgent");
  const localRoot = path.join(root, "users", user, "agents", "loc-private");
  fs.mkdirSync(path.join(marketRoot, "cwd", ".pi"), { recursive: true });
  fs.mkdirSync(localRoot, { recursive: true });
  fs.writeFileSync(
    path.join(marketRoot, "instance.json"),
    JSON.stringify({
      agent_id: "ExAgent",
      name: "Ex",
      role: "汇率员",
      background: "协助用户获取汇率信息",
      package_version: 2,
      package_digest: "abc",
    }),
  );
  fs.mkdirSync(path.join(marketRoot, ".runtime"), { recursive: true });
  fs.writeFileSync(
    path.join(marketRoot, ".runtime", "AGENTS.md"),
    "主责：按用户问题查询并解释汇率。\n",
  );
  fs.writeFileSync(
    path.join(localRoot, "instance.json"),
    JSON.stringify({ kind: "local", agent_id: "loc-private", name: "Draw" }),
  );

  const listed = listDiskSyncedAgents(root, user);
  expect(listed).toHaveLength(1);
  expect(listed[0]).toMatchObject({
    agentId: "ExAgent",
    name: "Ex",
    role: "汇率员",
    background: "协助用户获取汇率信息",
    packageVersion: 2,
    packageDigest: "abc",
  });
  expect(listed[0]?.agentsText).toContain("查询并解释汇率");
});

it("reads name/role/remark only from instance.json card fields", () => {
  const root = tempRoot();
  const user = "guest";
  const marketRoot = path.join(root, "users", user, "agents", "6HhyiCvG");
  fs.mkdirSync(path.join(marketRoot, "cwd", ".pi"), { recursive: true });
  fs.writeFileSync(
    path.join(marketRoot, "instance.json"),
    JSON.stringify({
      agent_id: "6HhyiCvG",
      name: "Cody",
      role: "软件开发",
      remark: "码仔",
      package_version: 2,
      package_digest: "abc",
    }),
  );
  fs.writeFileSync(
    path.join(marketRoot, "cwd", ".pi", "SYSTEM.md"),
    "You are WrongName. Role: ignored.\n",
  );

  const listed = listDiskSyncedAgents(root, user);
  expect(listed).toHaveLength(1);
  expect(listed[0]).toMatchObject({
    agentId: "6HhyiCvG",
    name: "Cody",
    role: "软件开发",
    remark: "码仔",
  });
});

it("does not invent a name from SYSTEM.md when instance name is missing", () => {
  const root = tempRoot();
  const user = "guest";
  const marketRoot = path.join(root, "users", user, "agents", "6HhyiCvG");
  fs.mkdirSync(path.join(marketRoot, "cwd", ".pi"), { recursive: true });
  fs.writeFileSync(
    path.join(marketRoot, "instance.json"),
    JSON.stringify({ agent_id: "6HhyiCvG", package_version: 2, package_digest: "abc" }),
  );
  fs.writeFileSync(
    path.join(marketRoot, "cwd", ".pi", "SYSTEM.md"),
    "You are Cody. Role: 软件开发.\n",
  );

  const listed = listDiskSyncedAgents(root, user);
  expect(listed[0]).toMatchObject({ agentId: "6HhyiCvG", name: "", role: "" });
});

it("patchProjectedAgentCard writes card fields into instance.json", () => {
  const root = tempRoot();
  const user = "guest";
  const marketRoot = path.join(root, "users", user, "agents", "6HhyiCvG");
  fs.mkdirSync(marketRoot, { recursive: true });
  fs.writeFileSync(
    path.join(marketRoot, "instance.json"),
    JSON.stringify({ agent_id: "6HhyiCvG", package_version: 2, package_digest: "abc" }),
  );

  expect(
    patchProjectedAgentCard(root, user, "6HhyiCvG", {
      name: "Cody",
      role: "软件开发",
      remark: "码仔",
    }),
  ).toBe(true);
  const listed = listDiskSyncedAgents(root, user);
  expect(listed[0]).toMatchObject({ name: "Cody", role: "软件开发", remark: "码仔" });
});

it("falls back to cwd/.pi/AGENTS.md when the runtime copy is missing", () => {
  const root = tempRoot();
  const user = "guest";
  const marketRoot = path.join(root, "users", user, "agents", "Cody");
  fs.mkdirSync(path.join(marketRoot, "cwd", ".pi"), { recursive: true });
  fs.writeFileSync(
    path.join(marketRoot, "instance.json"),
    JSON.stringify({
      agent_id: "Cody",
      name: "Cody",
      package_version: 1,
      package_digest: "d",
    }),
  );
  fs.writeFileSync(path.join(marketRoot, "cwd", ".pi", "AGENTS.md"), "实现可运行改动。\n");

  const listed = listDiskSyncedAgents(root, user);
  expect(listed[0]?.agentsText).toContain("实现可运行改动");
});

it("returns empty for invalid user id or missing tree", () => {
  const root = tempRoot();
  expect(listDiskSyncedAgents(root, "")).toEqual([]);
  expect(listDiskSyncedAgents(root, "../x")).toEqual([]);
  expect(listDiskSyncedAgents(root, "nobody")).toEqual([]);
});
