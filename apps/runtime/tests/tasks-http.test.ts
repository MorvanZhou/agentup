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
        linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
        prompt: "巡检",
        trigger: { kind: "cron", expr: "0 9 * * *", timezone: "UTC" },
        model: { mode: "fixed", ref: { templateId: "ollama", modelId: "qwen2.5:7b" } },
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

it("round-trips a task template with its command and home file", async () => {
  const { startLocalServer } = await import("../src/local/server.js");
  const server = await startLocalServer(
    {
      host: "127.0.0.1",
      port: 0,
      userDataRoot: dataRoot,
      backendUrl: "http://127.0.0.1:65530",
    },
    {},
  );
  try {
    const headers = {
      authorization: "Bearer guest",
      "content-type": "application/json",
    };
    const createdRes = await fetch(`${server.url}/tasks`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: "guest",
        title: "脚本模板",
        executionMode: "script",
        command: "node hello.mjs",
        prompt: "生成问候",
        trigger: { kind: "manual" },
        unattendedAck: true,
      }),
    });
    expect(createdRes.status).toBe(201);
    const { task: created } = (await createdRes.json()) as { task: { id: string } };

    const fileRes = await fetch(`${server.url}/tasks/${created.id}/files`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: "guest",
        files: [{ name: "hello.mjs", contentBase64: Buffer.from("console.log('hello')\n").toString("base64") }],
      }),
    });
    expect(fileRes.status).toBe(200);

    const exportRes = await fetch(
      `${server.url}/tasks/${created.id}/export-template?user_id=guest`,
      { headers },
    );
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get("content-type")).toContain("application/zip");
    expect(exportRes.headers.get("x-task-file-count")).toBe("1");
    const zipBytes = Buffer.from(await exportRes.arrayBuffer());
    expect(zipBytes.subarray(0, 2).toString("utf8")).toBe("PK");

    const { readTaskTemplateZip } = await import("../src/session/schedule/task-template-zip.js");
    const unpacked = await readTaskTemplateZip(zipBytes);
    expect(unpacked.manifest).toMatchObject({
      executor: { kind: "code", command: "node hello.mjs" },
    });
    expect(unpacked.files.map((file) => file.path)).toEqual(["hello.mjs"]);
    expect(unpacked.files[0]?.bytes.toString("utf8")).toBe("console.log('hello')\n");
    expect("files" in (unpacked.manifest as object)).toBe(false);

    const importRes = await fetch(
      `${server.url}/tasks/import-template?user_id=guest&unattendedAck=true`,
      {
        method: "POST",
        headers: { authorization: "Bearer guest", "content-type": "application/zip" },
        body: zipBytes,
      },
    );
    expect(importRes.status).toBe(201);
    const { task: imported } = (await importRes.json()) as {
      task: { id: string; command: string; files: Array<{ path: string }> };
    };
    expect(imported.id).not.toBe(created.id);
    expect(imported.command).toBe("node hello.mjs");
    expect(imported.files.map((file) => file.path)).toEqual(["hello.mjs"]);
    expect(
      fs.readFileSync(
        path.join(dataRoot, "users", "guest", ".runtime", "tasks", imported.id, "home", "hello.mjs"),
        "utf8",
      ),
    ).toBe("console.log('hello')\n");

    // 旧 JSON（files[]+base64）仍可导入一次
    const legacyRes = await fetch(`${server.url}/tasks/import-template`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: "guest",
        unattendedAck: true,
        template: {
          schemaVersion: 1,
          title: "旧 JSON",
          triggers: [{ type: "manual" }],
          executor: { kind: "code", command: "node hello.mjs" },
          files: [
            {
              path: "hello.mjs",
              contentBase64: Buffer.from("console.log('legacy')\n").toString("base64"),
            },
          ],
        },
      }),
    });
    expect(legacyRes.status).toBe(201);

    // 脚本命令依赖本地文件但 home 空 → 导出应拒绝（否则导入端不可用）
    const emptyRes = await fetch(`${server.url}/tasks`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: "guest",
        title: "空依赖脚本",
        executionMode: "script",
        command: "node missing.mjs",
        prompt: "缺文件",
        trigger: { kind: "manual" },
        unattendedAck: true,
      }),
    });
    expect(emptyRes.status).toBe(201);
    const { task: emptyTask } = (await emptyRes.json()) as { task: { id: string } };
    const emptyExport = await fetch(
      `${server.url}/tasks/${emptyTask.id}/export-template?user_id=guest`,
      { headers },
    );
    expect(emptyExport.status).toBe(400);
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
        linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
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
