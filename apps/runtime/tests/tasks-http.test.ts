import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { setModelEnabled, upsertProviderConnection } from "../src/config/provider/index.js";

let dataRoot = "";

beforeEach(() => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-tasks-http-"));
  upsertProviderConnection(dataRoot, {
    templateId: "ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    customModelId: "qwen2.5:7b",
  });
  setModelEnabled(dataRoot, { templateId: "ollama", modelId: "qwen2.5:7b" }, true);
});

afterEach(() => {
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

it("serves /tasks CRUD with tasks/task keys, dual /schedules view, and pulse.tasks alias", async () => {
  const { startLocalServer } = await import("../src/local/server.js");
  const server = await startLocalServer(
    {
      host: "127.0.0.1",
      port: 0,
      userDataRoot: dataRoot,
      backendUrl: "http://127.0.0.1:65530",
    },
    {
      scheduleExecuteRun: async ({ schedule }) => ({
        summary: `task ok：${schedule.title}`,
      }),
    },
  );

  try {
    const headers = {
      authorization: "Bearer guest",
      "content-type": "application/json",
    };

    const createRes = await fetch(`${server.url}/tasks`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: "guest",
        title: "任务巡检",
        scope: { type: "agent", agentId: "personal-assistant" },
        prompt: "巡检",
        trigger: { kind: "cron", expr: "0 9 * * *", timezone: "UTC" },
        model: { mode: "inherit" },
        unattendedAck: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      task: {
        id: string;
        title: string;
        triggers: Array<{ type: string; kind: string }>;
        executor: { kind: string; prompt?: string };
      };
      schedule?: unknown;
    };
    expect(created.schedule).toBeUndefined();
    expect(created.task.title).toBe("任务巡检");
    expect(created.task.triggers).toEqual([
      expect.objectContaining({ type: "schedule", kind: "cron" }),
    ]);
    expect(created.task.executor).toEqual(
      expect.objectContaining({ kind: "model", prompt: "巡检" }),
    );

    const listRes = await fetch(`${server.url}/tasks?user_id=guest`, { headers });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { tasks: Array<{ id: string }>; schedules?: unknown };
    expect(listJson.schedules).toBeUndefined();
    expect(listJson.tasks.map((t) => t.id)).toEqual([created.task.id]);

    // 同一条可通过旧 /schedules 读到
    const legacyList = await fetch(`${server.url}/schedules?user_id=guest`, { headers });
    const legacyJson = (await legacyList.json()) as { schedules: Array<{ id: string }> };
    expect(legacyJson.schedules.map((s) => s.id)).toEqual([created.task.id]);

    const patchRes = await fetch(`${server.url}/tasks/${created.task.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ user_id: "guest", title: "任务巡检 v2" }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { task: { title: string } };
    expect(patched.task.title).toBe("任务巡检 v2");

    const runRes = await fetch(`${server.url}/tasks/${created.task.id}/run-now`, {
      method: "POST",
      headers,
      body: JSON.stringify({ user_id: "guest" }),
    });
    expect(runRes.status).toBe(202);
    const { run } = (await runRes.json()) as { run: { id: string } };

    let status = "running";
    for (let i = 0; i < 30; i += 1) {
      const r = await fetch(
        `${server.url}/tasks/${created.task.id}/runs/${run.id}?user_id=guest`,
        { headers },
      );
      const data = (await r.json()) as { run: { status: string; summary: string | null } };
      if (data.run.status !== "running") {
        status = data.run.status;
        expect(data.run.summary).toBe("task ok：任务巡检 v2");
        break;
      }
      await new Promise((res) => setTimeout(res, 20));
    }
    expect(status).toBe("completed");

    const pulseRes = await fetch(`${server.url}/desktop-pulse?user_id=guest`, { headers });
    const pulseJson = (await pulseRes.json()) as {
      schedules: { recentFinished: Array<{ runId: string }> };
      tasks: { recentFinished: Array<{ runId: string }> };
    };
    expect(pulseJson.schedules.recentFinished.map((n) => n.runId)).toEqual([run.id]);
    expect(pulseJson.tasks.recentFinished.map((n) => n.runId)).toEqual([run.id]);

    const delRes = await fetch(`${server.url}/tasks/${created.task.id}?user_id=guest`, {
      method: "DELETE",
      headers,
    });
    expect(delRes.status).toBe(200);

    // 磁盘落在 tasks/
    expect(
      fs.existsSync(path.join(dataRoot, "users", "guest", ".runtime", "tasks", created.task.id)),
    ).toBe(false);
  } finally {
    await server.close();
  }
});

it("GET /tasks/:id/probes returns condition probe logs including skipped_busy", async () => {
  const { startLocalServer } = await import("../src/local/server.js");
  const server = await startLocalServer(
    {
      host: "127.0.0.1",
      port: 0,
      userDataRoot: dataRoot,
      backendUrl: "http://127.0.0.1:65530",
    },
    {
      scheduleExecuteRun: async ({ schedule }) => ({
        summary: `task ok：${schedule.title}`,
      }),
    },
  );

  try {
    const headers = {
      authorization: "Bearer guest",
      "content-type": "application/json",
    };

    const createRes = await fetch(`${server.url}/tasks`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: "guest",
        title: "条件探针 HTTP",
        scope: { type: "agent", agentId: "personal-assistant" },
        prompt: "条件为真时跑",
        triggers: [
          {
            kind: "condition",
            command: process.platform === "win32" ? "cmd /c exit 1" : "false",
            interval: "1m",
          },
        ],
        model: { mode: "inherit" },
        unattendedAck: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { task: { id: string } };

    // 落两条探针：旧 JSON（无 outcome）+ skipped_busy，验 GET 归一化与排序
    const probesDir = path.join(
      dataRoot,
      "users",
      "guest",
      ".runtime",
      "tasks",
      created.task.id,
      "probes",
    );
    fs.mkdirSync(probesDir, { recursive: true });
    fs.writeFileSync(
      path.join(probesDir, "probeNotFire.json"),
      JSON.stringify({
        id: "probeNotFire",
        scheduleId: created.task.id,
        userId: "guest",
        command: "false",
        interval: "1m",
        fired: false,
        exitCode: 1,
        stdout: "",
        stderr: "",
        error: null,
        startedAt: "2026-12-03T12:00:00.000Z",
        finishedAt: "2026-12-03T12:00:00.100Z",
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(probesDir, "probeSkip.json"),
      JSON.stringify({
        id: "probeSkip",
        scheduleId: created.task.id,
        userId: "guest",
        command: "false",
        interval: "1m",
        fired: false,
        outcome: "skipped_busy",
        skipReason: "executor_running",
        exitCode: null,
        stdout: "",
        stderr: "",
        error: null,
        startedAt: "2026-12-03T12:01:00.000Z",
        finishedAt: "2026-12-03T12:01:00.000Z",
      }),
      "utf8",
    );

    const probesRes = await fetch(
      `${server.url}/tasks/${created.task.id}/probes?user_id=guest&limit=20`,
      { headers },
    );
    expect(probesRes.status).toBe(200);
    const probesJson = (await probesRes.json()) as {
      probes: Array<{ id: string; outcome: string; skipReason?: string; fired: boolean }>;
    };
    expect(probesJson.probes.map((p) => p.id)).toEqual(["probeSkip", "probeNotFire"]);
    expect(probesJson.probes[0]).toMatchObject({
      outcome: "skipped_busy",
      skipReason: "executor_running",
      fired: false,
    });
    // 旧 JSON 无 outcome → 回推 not_fired
    expect(probesJson.probes[1]).toMatchObject({
      outcome: "not_fired",
      fired: false,
    });

    const legacyRes = await fetch(
      `${server.url}/schedules/${created.task.id}/probes?user_id=guest`,
      { headers },
    );
    expect(legacyRes.status).toBe(200);
  } finally {
    await server.close();
  }
});
