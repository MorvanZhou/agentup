import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setModelEnabled, upsertProviderConnection } from "../src/config/provider/index.js";
import { createLocalAgent } from "../src/local/agents/local-agent.js";
import { ApprovalBroker } from "../src/session/hitl/approval/index.js";
import { GroupStore } from "../src/session/group/index.js";
import { writeSessionModelRef } from "../src/session/model/session-model.js";
import { computeNextRunAt, validateScheduleTrigger } from "../src/session/schedule/cron.js";
import { getExecutor } from "../src/session/schedule/executors/registry.js";
import { executeScheduledScriptRun } from "../src/session/schedule/runner.js";
import { ScheduleService } from "../src/session/schedule/service.js";
import { ScheduleStore } from "../src/session/schedule/store.js";
import { getTrigger } from "../src/session/schedule/triggers/registry.js";
import { deriveScheduleRunOutcome } from "../src/session/schedule/types.js";
import { createUnattendedApprovalExtension } from "../src/session/schedule/unattended-policy.js";

let dataRoot = "";

beforeEach(() => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-schedules-"));
});

afterEach(() => {
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

it("projects legacy scope into linkedSurfaces and rewrites task.json without scope", () => {
  const store = new ScheduleStore(dataRoot);
  const id = "legacy-scope";
  const dir = store.scheduleDir("guest", id);
  fs.mkdirSync(dir, { recursive: true });
  // 旧 task.json 只有 scope，没有 linkedSurfaces。
  fs.writeFileSync(
    path.join(dir, "task.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        id,
        userId: "guest",
        title: "旧群任务",
        enabled: true,
        scope: { type: "group", groupId: "grp-1", executorAgentId: "agent-1" },
        triggers: [{ type: "schedule", kind: "interval", expr: "1h", timezone: "UTC" }],
        executor: { kind: "model", prompt: "汇总消息", model: { mode: "inherit" } },
        unattendedAckAt: "2026-11-29T08:00:00.000Z",
        nextRunAt: null,
        lastRunAt: null,
        lastRunStatus: null,
        createdAt: "2026-11-29T08:00:00.000Z",
        updatedAt: "2026-11-29T08:00:00.000Z",
      },
      null,
      2,
    )}\n`,
  );

  const got = store.get("guest", id);
  expect(got.linkedSurfaces).toEqual([{ type: "group", groupId: "grp-1" }]);
  expect(got).not.toHaveProperty("scope");

  const disk = JSON.parse(fs.readFileSync(path.join(dir, "task.json"), "utf8")) as Record<
    string,
    unknown
  >;
  expect(disk.linkedSurfaces).toEqual([{ type: "group", groupId: "grp-1" }]);
  expect(disk).not.toHaveProperty("scope");
});

it("stores manual-only tasks without scheduling a future run", () => {
  const store = new ScheduleStore(dataRoot);
  const created = store.create({
    userId: "guest",
    title: "手动整理",
    prompt: "整理今天的笔记",
    linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
    trigger: { kind: "manual" },
    unattendedAck: true,
  });

  expect(created.triggers).toEqual([{ kind: "manual" }]);
  expect(created.nextRunAt).toBeNull();
  expect(created.conditionNextAt).toBeNull();
  const taskDisk = JSON.parse(
    fs.readFileSync(path.join(store.scheduleDir("guest", created.id), "task.json"), "utf8"),
  );
  expect(taskDisk.triggers).toEqual([{ type: "manual" }]);
});

function seedProviders(root: string) {
  upsertProviderConnection(root, {
    templateId: "ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    customModelId: "qwen2.5:7b",
  });
  upsertProviderConnection(root, {
    templateId: "ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    customModelId: "deepseek-r1:8b",
  });
  setModelEnabled(root, { templateId: "ollama", modelId: "qwen2.5:7b" }, true);
  setModelEnabled(root, { templateId: "ollama", modelId: "deepseek-r1:8b" }, true);
}

/**
 * script 直跑经宿主 command tool：Win 默认 PowerShell，引号路径必须用 call operator；
 * Unix 走 bash，用 JSON 引号即可。勿写跨 shell 不兼容的 `"exe" args`。
 */
function nodeViaHostCommandTool(args: string[]): string {
  if (process.platform === "win32") {
    const exe = process.execPath.replace(/'/g, "''");
    const rest = args
      .map((a) => (/[\s"']/.test(a) ? `'${a.replace(/'/g, "''")}'` : a))
      .join(" ");
    return `& '${exe}' ${rest}`;
  }
  return [process.execPath, ...args].map((a) => JSON.stringify(a)).join(" ");
}

it("copies a conversation staging tree into the task home directory", () => {
  const workspace = path.join(dataRoot, "users", "guest", "personal-assistant", "cwd");
  fs.mkdirSync(path.join(workspace, "WORK", "daily-report", "templates"), { recursive: true });
  fs.writeFileSync(path.join(workspace, "WORK", "daily-report", "job.mjs"), "console.log('ok')\n");
  fs.writeFileSync(
    path.join(workspace, "WORK", "daily-report", "templates", "summary.txt"),
    "template\n",
  );

  const schedules = new ScheduleService({ userDataRoot: dataRoot });
  const created = schedules.create({
    userId: "guest",
    title: "日报",
    executionMode: "script",
    command: "node job.mjs",
    prompt: "",
    // 没有展示挂靠时，收文件回落到私人助理工作区，但不写执行身份。
    linkedSurfaces: [],
    trigger: { kind: "interval", expr: "1h", timezone: "UTC" },
    unattendedAck: true,
    stagingDir: "WORK/daily-report",
  });

  const home = schedules.store.homeRoot("guest", created.id);
  expect(created.linkedSurfaces).toEqual([]);
  expect(fs.readFileSync(path.join(home, "job.mjs"), "utf8")).toBe("console.log('ok')\n");
  expect(fs.readFileSync(path.join(home, "templates", "summary.txt"), "utf8")).toBe("template\n");
});

it("projects legacy files into an empty home directory when a task is read", () => {
  const store = new ScheduleStore(dataRoot);
  const created = store.create({
    userId: "guest",
    title: "旧任务",
    executionMode: "script",
    command: "node job.mjs",
    prompt: "",
    linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
    trigger: { kind: "interval", expr: "1h", timezone: "UTC" },
    unattendedAck: true,
  });
  const legacyFiles = store.filesRoot("guest", created.id);
  fs.mkdirSync(legacyFiles, { recursive: true });
  fs.writeFileSync(path.join(legacyFiles, "job.mjs"), "console.log('legacy')\n");

  store.get("guest", created.id);

  expect(fs.readFileSync(path.join(store.homeRoot("guest", created.id), "job.mjs"), "utf8")).toBe(
    "console.log('legacy')\n",
  );
});

it("runs script tasks with their permanent home as cwd", async () => {
  const workspaceDir = path.join(dataRoot, "run-workspace");
  const homeDir = path.join(dataRoot, "task-home");
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  const result = await executeScheduledScriptRun({
    schedule: { id: "task", command: nodeViaHostCommandTool(["-e", "console.log(process.cwd())"]) } as never,
    runId: "run",
    workspaceDir,
    homeDir,
  });

  expect(fs.realpathSync(result.summary)).toBe(fs.realpathSync(homeDir));
});

it("marks a non-zero script that printed stdout as attention", async () => {
  const workspaceDir = path.join(dataRoot, "run-workspace");
  const homeDir = path.join(dataRoot, "task-home");
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  const result = await executeScheduledScriptRun({
    schedule: {
      id: "task",
      command: nodeViaHostCommandTool(["-e", "console.log('look'); process.exit(2)"]),
    } as never,
    runId: "run",
    workspaceDir,
    homeDir,
  });
  expect(result.summary).toContain("look");
  expect(result.needsAttention).toBe(true);
  expect(result.error).toBeTruthy();
  expect(deriveScheduleRunOutcome({ status: "failed", needsAttention: true })).toBe("attention");
  expect(deriveScheduleRunOutcome({ status: "skipped_busy" })).toBe("skipped");
});

it("registers the built-in trigger and executor kinds", () => {
  expect(getTrigger("manual")?.schedulesNextRun).toBe(false);
  expect(getTrigger("cron")?.schedulesNextRun).toBe(true);
  expect(getTrigger("condition")?.probes).toBe(true);
  expect(getTrigger("interval")?.summarize({ kind: "interval", expr: "2h", timezone: "UTC" })).toContain("interval");
  expect(getExecutor("code")?.requiresProvider).toBe(false);
  expect(getExecutor("model")?.requiresProvider).toBe(true);
});

it("parses interval and 5-field cron triggers and rejects invalid expressions", () => {
  expect(() => validateScheduleTrigger({ kind: "interval", expr: "0m", timezone: "UTC" })).toThrow();
  expect(() => validateScheduleTrigger({ kind: "cron", expr: "99 * * * *", timezone: "UTC" })).toThrow();
  expect(() => validateScheduleTrigger({ kind: "cron", expr: "0 9 * * *", timezone: "Mars/Phobos" })).toThrow();
  // 模型/摘要常给整段包引号；校验前剥掉，勿把 "0 当成字段
  expect(
    validateScheduleTrigger({ kind: "cron", expr: '"0 7 * * *"', timezone: "Asia/Shanghai" }),
  ).toEqual({ kind: "cron", expr: "0 7 * * *", timezone: "Asia/Shanghai" });
  expect(validateScheduleTrigger({ kind: "interval", expr: "'2h'", timezone: "UTC" })).toEqual({
    kind: "interval",
    expr: "2h",
    timezone: "UTC",
  });

  const base = new Date("2026-11-30T08:30:00.000Z");
  const nextInterval = computeNextRunAt({ kind: "interval", expr: "30m", timezone: "UTC" }, base);
  expect(nextInterval).toBe("2026-11-30T09:00:00.000Z");

  // Asia/Shanghai (UTC+8): 2026-11-30T00:30Z 是北京时间 08:30，每天 09:00 应落在 01:00Z
  const nextCron = computeNextRunAt(
    { kind: "cron", expr: "0 9 * * *", timezone: "Asia/Shanghai" },
    new Date("2026-11-30T00:30:00.000Z"),
  );
  expect(nextCron).toBe("2026-11-30T01:00:00.000Z");
});

it("recovers interrupted running tasks on startup and skips missed runs without firing", () => {
  const store = new ScheduleStore(dataRoot);
  const created = store.create({
    userId: "u1",
    title: "早报",
    linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
    prompt: "汇总今日待办",
    trigger: { kind: "cron", expr: "0 9 * * *", timezone: "UTC" },
    model: { mode: "inherit" },
    unattendedAck: true,
    now: new Date("2026-11-29T08:00:00.000Z"),
  });
  expect(created.nextRunAt).toBe("2026-11-29T09:00:00.000Z");

  const orphanRun = store.createRun({
    userId: "u1",
    scheduleId: created.id,
    triggerSource: "timer",
    startedAt: "2026-11-29T09:00:00.000Z",
  });
  expect(orphanRun.status).toBe("running");

  // 模拟关机错过 11-29 09:00 与 11-30 09:00，在 11-30 10:15 重启
  store.recoverStartup(new Date("2026-11-30T10:15:00.000Z"));

  const healedRun = store.getRun("u1", created.id, orphanRun.id);
  expect(healedRun?.status).toBe("failed");
  expect(healedRun?.error).toBeTruthy();

  const updated = store.get("u1", created.id);
  // 漏跑跳过：直接推进到未来 12-01 09:00，不补跑
  expect(updated?.nextRunAt).toBe("2026-12-01T09:00:00.000Z");
  expect(store.listRuns("u1", created.id)).toHaveLength(1);
});

it("unattended approval policy auto-allows regular tools in memory without mutating state.json and blocks computer takeover", async () => {
  const broker = new ApprovalBroker(dataRoot);
  const ext = createUnattendedApprovalExtension();
  let handler!: (event: { toolCallId: string; toolName: string; input: Record<string, unknown> }, ctx: { cwd: string; signal?: AbortSignal }) => Promise<unknown>;
  void ext({
    on: (name: string, fn: typeof handler) => {
      if (name === "tool_call") handler = fn;
    },
  } as never);

  // bash、第三方 MCP、browser-use、后台 computer-use 自动放行
  expect(await handler({ toolCallId: "1", toolName: "bash", input: { command: "ls" } }, { cwd: dataRoot })).toBeUndefined();
  expect(await handler({ toolCallId: "2", toolName: "mcp__weather__forecast", input: { city: "SH" } }, { cwd: dataRoot })).toBeUndefined();
  expect(await handler({ toolCallId: "3", toolName: "mcp__browser__browser_snapshot", input: {} }, { cwd: dataRoot })).toBeUndefined();
  expect(await handler({ toolCallId: "4", toolName: "mcp__computer__click_element", input: { click_method: "ax" } }, { cwd: dataRoot })).toBeUndefined();

  // Computer Use 接管真鼠标/置顶窗口（raise / global）必须硬拦截
  const raiseRes = (await handler(
    { toolCallId: "5", toolName: "mcp__computer__perform_secondary_action", input: { action: "raise" } },
    { cwd: dataRoot },
  )) as { block?: boolean; reason?: string };
  expect(raiseRes?.block).toBe(true);

  const globalClickRes = (await handler(
    { toolCallId: "6", toolName: "mcp__computer__click_element", input: { click_method: "global" } },
    { cwd: dataRoot },
  )) as { block?: boolean; reason?: string };
  expect(globalClickRes?.block).toBe(true);

  // 不污染日常会话的 ApprovalBroker 授权表
  expect(broker.allowsCommand("u1", "a1")).toBe(false);
});

it("executes due schedules from a fixed provider without reading chat or group models, and records skipped_busy on overlap", async () => {
  seedProviders(dataRoot);
  const agent = await createLocalAgent(dataRoot, "u1", {
    name: "日报员",
    role: "分析师",
    background: "整理日报",
  });
  // 会话里放一个不该被隔离跑读到的模型
  const paSessionFile = path.join(
    dataRoot,
    "users",
    "u1",
    "personal-assistant",
    "sessions",
    "s1.jsonl",
  );
  fs.mkdirSync(path.dirname(paSessionFile), { recursive: true });
  fs.writeFileSync(paSessionFile, "", "utf8");
  writeSessionModelRef(paSessionFile, { templateId: "ollama", modelId: "should-not-use:1b" });
  const singleSessionFile = path.join(dataRoot, "users", "u1", "agents", agent.agentId, "sessions", "s1.jsonl");
  fs.mkdirSync(path.dirname(singleSessionFile), { recursive: true });
  fs.writeFileSync(singleSessionFile, "", "utf8");
  writeSessionModelRef(singleSessionFile, { templateId: "ollama", modelId: "should-not-use:1b" });

  // 群上的模型不参与隔离跑；任务自己带固定 Provider
  const groupStore = new GroupStore(dataRoot);
  const agent2 = await createLocalAgent(dataRoot, "u1", {
    name: "审校员",
    role: "编辑",
    background: "审校",
  });
  const room = groupStore.create({
    userId: "u1",
    title: "编辑部",
    members: [
      { agentId: agent.agentId, name: "日报员" },
      { agentId: agent2.agentId, name: "审校员" },
    ],
    defaultHolderId: agent.agentId,
  });
  groupStore.setModel("u1", room.id, { templateId: "ollama", modelId: "should-not-use:1b" });
  groupStore.setModelMode("u1", room.id, "unified");

  let unblockFirstRun: (() => void) | undefined;
  const seenModels: string[] = [];

  const service = new ScheduleService({
    userDataRoot: dataRoot,
    groupStore,
    executeRun: vi.fn(async ({ schedule, model, workspaceDir }) => {
      seenModels.push(`${schedule.id}:${model.modelId}`);
      if (unblockFirstRun) {
        await new Promise<void>((resolve) => {
          unblockFirstRun = resolve;
        });
      }
      fs.mkdirSync(path.join(workspaceDir, "ARTIFACT"), { recursive: true });
      fs.writeFileSync(path.join(workspaceDir, "ARTIFACT", "digest.md"), `# Result for ${schedule.title}\n`, "utf8");
      return { summary: `已完成：${schedule.title}` };
    }),
  });

  // 未确认无人值守权限时拒绝创建
  expect(() =>
    service.create({
      userId: "u1",
      title: "未授权任务",
      linkedSurfaces: [{ type: "agent", agentId: agent.agentId }],
      prompt: "do it",
      trigger: { kind: "interval", expr: "10m", timezone: "UTC" },
      model: { mode: "inherit" },
      unattendedAck: false,
    }),
  ).toThrow();

  const t0 = new Date("2026-11-30T08:00:00.000Z");
  const agentSched = service.create({
    userId: "u1",
    title: "单聊日报",
    linkedSurfaces: [{ type: "agent", agentId: agent.agentId }],
    prompt: "生成单聊日报",
    trigger: { kind: "interval", expr: "10m", timezone: "UTC" },
    model: { mode: "fixed", ref: { templateId: "ollama", modelId: "deepseek-r1:8b" } },
    unattendedAck: true,
    now: t0,
  });

  const groupSched = service.create({
    userId: "u1",
    title: "群聊周报",
    linkedSurfaces: [{ type: "group", groupId: room.id }],
    prompt: "生成群周报",
    trigger: { kind: "interval", expr: "30m", timezone: "UTC" },
    model: { mode: "fixed", ref: { templateId: "ollama", modelId: "qwen2.5:7b" } },
    unattendedAck: true,
    now: t0,
  });

  // 先卡住单聊任务，测试同一任务重叠触发记 skipped_busy
  unblockFirstRun = () => {};
  await service.tick(new Date("2026-11-30T08:10:01.000Z"));
  expect(service.runningScheduleIds("u1")).toContain(agentSched.id);

  // 08:20 再次到点，但上一拍仍在 running → 记录 skipped_busy，不重复执行
  await service.tick(new Date("2026-11-30T08:20:02.000Z"));
  const midRuns = service.listRuns("u1", agentSched.id);
  expect(midRuns.some((r) => r.status === "skipped_busy" && r.outcome === "skipped")).toBe(true);

  // 放行第一拍完成
  const release = unblockFirstRun;
  unblockFirstRun = undefined;
  release();
  await service.waitForIdle();

  // 08:30 触发群任务
  await service.tick(new Date("2026-11-30T08:30:05.000Z"));
  await service.waitForIdle();

  expect(seenModels).toContain(`${agentSched.id}:deepseek-r1:8b`);
  expect(seenModels).toContain(`${groupSched.id}:qwen2.5:7b`);

  const completedRuns = service.listRuns("u1", groupSched.id);
  expect(completedRuns).toHaveLength(1);
  expect(completedRuns[0]?.status).toBe("completed");
  expect(completedRuns[0]?.outcome).toBe("completed");
  expect(seenModels.join(" ")).not.toContain("should-not-use");
  expect(completedRuns[0]?.summary).toBe("已完成：群聊周报");
  expect(completedRuns[0]?.artifacts.map((a) => a.path)).toEqual(["digest.md"]);

  // 验证日常一对一 sessions 和群聊天记录完全未被污染
  expect(fs.readdirSync(path.join(dataRoot, "users", "u1", "agents", agent.agentId, "sessions")).filter((f) => f.endsWith(".jsonl"))).toEqual(["s1.jsonl"]);
  expect(groupStore.get("u1", room.id).lines).toHaveLength(0);
});

it("fails an isolated model run clearly when the provider is inherited", async () => {
  seedProviders(dataRoot);
  const seen: string[] = [];
  const service = new ScheduleService({
    userDataRoot: dataRoot,
    executeRun: vi.fn(async () => {
      seen.push("ran");
      return { summary: "should-not" };
    }),
  });
  const t0 = new Date("2026-11-30T08:00:00.000Z");
  const created = service.create({
    userId: "u1",
    title: "跟随会话",
    linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
    prompt: "do it",
    trigger: { kind: "interval", expr: "10m", timezone: "UTC" },
    model: { mode: "inherit" },
    unattendedAck: true,
    now: t0,
  });
  await service.tick(new Date("2026-11-30T08:10:01.000Z"));
  await service.waitForIdle();
  expect(seen).toEqual([]);
  const runs = service.listRuns("u1", created.id);
  expect(runs[0]?.status).toBe("failed");
  expect(runs[0]?.outcome).toBe("failed");
  expect(runs[0]?.error).toContain("固定的服务商和模型");
});

it("serves /schedules CRUD, run-now, and /desktop-pulse schedule notices over HTTP", async () => {
  const { startLocalServer } = await import("../src/local/server.js");
  seedProviders(dataRoot);
  const server = await startLocalServer(
    {
      host: "127.0.0.1",
      port: 0,
      userDataRoot: dataRoot,
      backendUrl: "http://127.0.0.1:65530",
    },
    {
      scheduleExecuteRun: async ({ schedule, workspaceDir }) => {
        fs.mkdirSync(path.join(workspaceDir, "ARTIFACT"), { recursive: true });
        fs.writeFileSync(path.join(workspaceDir, "ARTIFACT", "report.txt"), "ok\n", "utf8");
        return { summary: `HTTP 完成：${schedule.title}` };
      },
    },
  );

  try {
    const headers = {
      authorization: "Bearer guest",
      "content-type": "application/json",
    };

    // 未勾选无人值守确认应返回 400
    const badRes = await fetch(`${server.url}/schedules`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: "guest",
        title: "漏勾任务",
        linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
        prompt: "hi",
        trigger: { kind: "interval", expr: "30m", timezone: "UTC" },
        unattendedAck: false,
      }),
    });
    expect(badRes.status).toBe(400);

    // 正常创建
    const createRes = await fetch(`${server.url}/schedules`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: "guest",
        title: "每日巡检",
        linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
        prompt: "巡检状态",
        trigger: { kind: "cron", expr: "0 9 * * *", timezone: "UTC" },
        model: { mode: "fixed", ref: { templateId: "ollama", modelId: "deepseek-r1:8b" } },
        unattendedAck: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const { schedule } = (await createRes.json()) as {
      schedule: { id: string; enabled: boolean; runCount: number };
    };
    expect(schedule.enabled).toBe(true);
    expect(schedule.runCount).toBe(0);

    // 按 agent_id 筛选列表
    const listRes = await fetch(
      `${server.url}/schedules?user_id=guest&agent_id=personal-assistant`,
      { headers },
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      schedules: Array<{ id: string; runCount: number }>;
    };
    expect(listJson.schedules.map((s) => s.id)).toEqual([schedule.id]);
    expect(listJson.schedules[0]?.runCount).toBe(0);

    // PATCH 标题
    const patchRes = await fetch(`${server.url}/schedules/${schedule.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ user_id: "guest", title: "每日巡检 v2" }),
    });
    expect(patchRes.status).toBe(200);
    const patchedJson = (await patchRes.json()) as { schedule: { title: string } };
    expect(patchedJson.schedule.title).toBe("每日巡检 v2");

    // 立即执行一次
    const runRes = await fetch(`${server.url}/schedules/${schedule.id}/run-now`, {
      method: "POST",
      headers,
      body: JSON.stringify({ user_id: "guest" }),
    });
    expect(runRes.status).toBe(202);
    const { run } = (await runRes.json()) as { run: { id: string } };

    // 等待异步 run 完成并检查详情与 desktop-pulse 通知消费
    let runDetail: { status: string; summary: string | null; artifacts: Array<{ path: string }> } | null = null;
    for (let i = 0; i < 30; i += 1) {
      const r = await fetch(`${server.url}/schedules/${schedule.id}/runs/${run.id}?user_id=guest`, {
        headers,
      });
      const data = (await r.json()) as { run: typeof runDetail };
      if (data.run && data.run.status !== "running") {
        runDetail = data.run;
        break;
      }
      await new Promise((res) => setTimeout(res, 20));
    }
    expect(runDetail?.status).toBe("completed");
    expect(runDetail?.summary).toBe("HTTP 完成：每日巡检 v2");
    expect(runDetail?.artifacts.map((a) => a.path)).toEqual(["report.txt"]);

    // 列表/详情应带回更新后的执行次数
    const afterRunList = await fetch(`${server.url}/schedules?user_id=guest`, { headers });
    const afterRunJson = (await afterRunList.json()) as {
      schedules: Array<{ id: string; runCount: number }>;
    };
    expect(afterRunJson.schedules.find((s) => s.id === schedule.id)?.runCount).toBe(1);

    const pulseRes = await fetch(`${server.url}/desktop-pulse?user_id=guest`, { headers });
    expect(pulseRes.status).toBe(200);
    const pulseJson = (await pulseRes.json()) as {
      schedules: { runningIds: string[]; recentFinished: Array<{ runId: string; status: string }> };
    };
    expect(pulseJson.schedules.recentFinished.map((n) => n.runId)).toEqual([run.id]);

    // 再次拉取 pulse 不重复通知同一条 run
    const pulseRes2 = await fetch(`${server.url}/desktop-pulse?user_id=guest`, { headers });
    const pulseJson2 = (await pulseRes2.json()) as typeof pulseJson;
    expect(pulseJson2.schedules.recentFinished).toEqual([]);

    // 删除任务
    const delRes = await fetch(`${server.url}/schedules/${schedule.id}?user_id=guest`, {
      method: "DELETE",
      headers,
    });
    expect(delRes.status).toBe(200);
  } finally {
    await server.close();
  }
});

it("bundles task dependency files from conversation workspace & uploads, blocks traversal/symlinks, and stages them into run workspace root on each run", async () => {
  const { startLocalServer } = await import("../src/local/server.js");
  seedProviders(dataRoot);
  const paCwd = path.join(dataRoot, "users", "guest", "personal-assistant", "cwd");
  fs.mkdirSync(path.join(paCwd, "WORK"), { recursive: true });
  fs.writeFileSync(
    path.join(paCwd, "WORK", "pipeline.mjs"),
    "console.log('pipeline v1');\n",
    "utf8",
  );
  // 越界符号链接：必须拒绝打包进任务配置
  const secretFile = path.join(dataRoot, "outside-secret.txt");
  fs.writeFileSync(secretFile, "top-secret", "utf8");
  fs.symlinkSync(secretFile, path.join(paCwd, "WORK", "leak.txt"));

  let observedHomeFiles: string[] = [];
  let observedFileBody = "";
  const server = await startLocalServer(
    {
      host: "127.0.0.1",
      port: 0,
      userDataRoot: dataRoot,
      backendUrl: "http://127.0.0.1:65530",
    },
    {
      scheduleExecuteRun: async ({ workspaceDir }) => {
        // home 相对路径投影到 run 工作区根，不再进 ATTACHMENTS/
        observedHomeFiles = fs
          .readdirSync(workspaceDir)
          .filter((name) => fs.statSync(path.join(workspaceDir, name)).isFile())
          .sort();
        const p = path.join(workspaceDir, "pipeline.mjs");
        if (fs.existsSync(p)) {
          observedFileBody = fs.readFileSync(p, "utf8");
        }
        return { summary: "pipeline executed" };
      },
    },
  );

  try {
    const headers = {
      authorization: "Bearer guest",
      "content-type": "application/json",
    };

    // 1. 拒绝路径穿越与符号链接
    const traversalRes = await fetch(`${server.url}/schedules`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: "guest",
        title: "越界测试",
        linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
        prompt: "run",
        trigger: { kind: "interval", expr: "1h", timezone: "UTC" },
        unattendedAck: true,
        workspaceFiles: ["../outside-secret.txt"],
      }),
    });
    expect(traversalRes.status).toBe(400);

    const symlinkRes = await fetch(`${server.url}/schedules`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: "guest",
        title: "软链测试",
        linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
        prompt: "run",
        trigger: { kind: "interval", expr: "1h", timezone: "UTC" },
        unattendedAck: true,
        workspaceFiles: ["WORK/leak.txt"],
      }),
    });
    expect(symlinkRes.status).toBe(400);

    // 2. 正常从会话 WORK/pipeline.mjs 打包 + 附带上传 README.md
    const createRes = await fetch(`${server.url}/schedules`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: "guest",
        title: "数据管道",
        linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
        prompt: "node ATTACHMENTS/pipeline.mjs",
        trigger: { kind: "interval", expr: "1h", timezone: "UTC" },
        model: { mode: "fixed", ref: { templateId: "ollama", modelId: "deepseek-r1:8b" } },
        unattendedAck: true,
        workspaceFiles: ["WORK/pipeline.mjs"],
        uploadFiles: [
          {
            name: "README.md",
            contentBase64: Buffer.from("# Pipeline Guide\n", "utf8").toString("base64"),
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const createdJson = (await createRes.json()) as {
      schedule: { id: string; files: Array<{ path: string; size: number }> };
    };
    expect(createdJson.schedule.files.map((f) => f.path)).toEqual(["README.md", "pipeline.mjs"]);

    // 修改原会话里的 WORK/pipeline.mjs，验证任务快照独立不受污染
    fs.writeFileSync(path.join(paCwd, "WORK", "pipeline.mjs"), "corrupted draft\n", "utf8");

    // 3. 运行时按 home 相对路径投影到本次 run 工作区根
    const runRes = await fetch(`${server.url}/schedules/${createdJson.schedule.id}/run-now`, {
      method: "POST",
      headers,
      body: JSON.stringify({ user_id: "guest" }),
    });
    expect(runRes.status).toBe(202);
    const { run } = (await runRes.json()) as { run: { id: string } };
    for (let i = 0; i < 30; i += 1) {
      const r = await fetch(
        `${server.url}/schedules/${createdJson.schedule.id}/runs/${run.id}?user_id=guest`,
        { headers },
      );
      const data = (await r.json()) as { run: { status: string } };
      if (data.run.status !== "running") break;
      await new Promise((res) => setTimeout(res, 20));
    }
    expect(observedHomeFiles).toEqual(["README.md", "pipeline.mjs"]);
    expect(observedFileBody).toBe("console.log('pipeline v1');\n");

    // 4. 删除单个依赖文件 & 新增依赖文件
    const delFileRes = await fetch(
      `${server.url}/schedules/${createdJson.schedule.id}/files?user_id=guest&path=README.md`,
      { method: "DELETE", headers },
    );
    expect(delFileRes.status).toBe(200);
    const afterDel = (await delFileRes.json()) as { files: Array<{ path: string }> };
    expect(afterDel.files.map((f) => f.path)).toEqual(["pipeline.mjs"]);
  } finally {
    await server.close();
  }
});

it("script executionMode runs command directly without any LLM model, captures stdout + ARTIFACT, and surfaces non-zero exit errors", async () => {
  const { startLocalServer } = await import("../src/local/server.js");
  // 注意：故意不调用 seedProviders(dataRoot)，验证纯脚本模式零模型配置也能跑通！
  const paCwd = path.join(dataRoot, "users", "guest", "personal-assistant", "cwd");
  fs.mkdirSync(path.join(paCwd, "WORK"), { recursive: true });
  fs.writeFileSync(
    path.join(paCwd, "WORK", "job.mjs"),
    [
      'import fs from "node:fs";',
      'fs.writeFileSync("ARTIFACT/metrics.txt", "ok=1\\n", "utf8");',
      'console.log("## Daily Metrics\\n\\n- Status: GREEN");',
    ].join("\n"),
    "utf8",
  );

  let llmInvocations = 0;
  const server = await startLocalServer(
    {
      host: "127.0.0.1",
      port: 0,
      userDataRoot: dataRoot,
      backendUrl: "http://127.0.0.1:65530",
    },
    {
      scheduleExecuteRun: async () => {
        llmInvocations += 1;
        return { summary: "should-not-be-called" };
      },
    },
  );

  try {
    const headers = {
      Authorization: "Bearer guest",
      "Content-Type": "application/json",
    };

    // 1. script 模式缺少 command 时 400 拒绝
    const missingCmdRes = await fetch(`${server.url}/schedules`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: "guest",
        title: "缺命令脚本任务",
        executionMode: "script",
        command: "   ",
        linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
        trigger: { kind: "interval", expr: "1h", timezone: "UTC" },
        unattendedAck: true,
      }),
    });
    expect(missingCmdRes.status).toBe(400);

    // 2. 创建纯脚本直跑任务（无需 prompt，打包 WORK/job.mjs -> home/job.mjs；旧 ATTACHMENTS/ 命令在执行时剥前缀）
    const createRes = await fetch(`${server.url}/schedules`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: "guest",
        title: "纯脚本日报拉取",
        executionMode: "script",
        command: nodeViaHostCommandTool(["ATTACHMENTS/job.mjs"]),
        prompt: "",
        linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
        trigger: { kind: "interval", expr: "1h", timezone: "UTC" },
        unattendedAck: true,
        workspaceFiles: ["WORK/job.mjs"],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      schedule: { id: string; executionMode: string; command: string };
    };
    expect(created.schedule.executionMode).toBe("script");
    expect(created.schedule.command).toContain("job.mjs");

    // 3. 触发执行：零 LLM 调用，stdout 进入 summary，ARTIFACT 自动归档
    const runRes = await fetch(`${server.url}/schedules/${created.schedule.id}/run-now`, {
      method: "POST",
      headers,
      body: JSON.stringify({ user_id: "guest" }),
    });
    expect(runRes.status).toBe(202);
    const { run } = (await runRes.json()) as { run: { id: string } };

    let finishedRun: {
      status: string;
      summary: string | null;
      error: string | null;
      modelRef: unknown;
      artifacts: Array<{ path: string }>;
    } | null = null;
    // Win 冷启 powershell+node 可能更慢，多轮轮询
    for (let i = 0; i < 120; i += 1) {
      const r = await fetch(
        `${server.url}/schedules/${created.schedule.id}/runs/${run.id}?user_id=guest`,
        { headers },
      );
      const data = (await r.json()) as { run: NonNullable<typeof finishedRun> };
      if (data.run.status !== "running") {
        finishedRun = data.run;
        break;
      }
      await new Promise((res) => setTimeout(res, 50));
    }
    expect(llmInvocations).toBe(0);
    expect(finishedRun?.status, `error=${finishedRun?.error ?? "null"}`).toBe("completed");
    expect(finishedRun?.modelRef).toBeNull();
    expect(finishedRun?.summary).toContain("## Daily Metrics");
    expect(finishedRun?.summary).toContain("Status: GREEN");
    expect(finishedRun?.artifacts.map((a) => a.path)).toEqual(["metrics.txt"]);

    // 4. 更新命令为非 0 退出脚本，验证 stderr 进 error 且部分 stdout 保留在 summary
    const patchRes = await fetch(`${server.url}/schedules/${created.schedule.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        user_id: "guest",
        command: nodeViaHostCommandTool([
          "-e",
          "console.log('partial-out'); console.error('boom-err'); process.exit(2);",
        ]),
      }),
    });
    expect(patchRes.status).toBe(200);

    const failTrigger = await fetch(`${server.url}/schedules/${created.schedule.id}/run-now`, {
      method: "POST",
      headers,
      body: JSON.stringify({ user_id: "guest" }),
    });
    const failStart = (await failTrigger.json()) as { run: { id: string } };
    let failedRun: NonNullable<typeof finishedRun> | null = null;
    for (let i = 0; i < 120; i += 1) {
      const r = await fetch(
        `${server.url}/schedules/${created.schedule.id}/runs/${failStart.run.id}?user_id=guest`,
        { headers },
      );
      const data = (await r.json()) as { run: NonNullable<typeof finishedRun> };
      if (data.run.status !== "running") {
        failedRun = data.run;
        break;
      }
      await new Promise((res) => setTimeout(res, 50));
    }
    expect(llmInvocations).toBe(0);
    expect(failedRun?.status, `error=${failedRun?.error ?? "null"}`).toBe("failed");
    expect(failedRun?.summary).toContain("partial-out");
    expect(failedRun?.error).toContain("boom-err");
  } finally {
    await server.close();
  }
});

it("manual run-now accepts launch_target: thread for model, rejects for script; timer stays isolated", async () => {
  seedProviders(dataRoot);
  const agent = await createLocalAgent(dataRoot, "u1", {
    name: "会话员",
    role: "助理",
    background: "回话",
  });

  const isolatedCalls: string[] = [];
  const threadCalls: string[] = [];

  const service = new ScheduleService({
    userDataRoot: dataRoot,
    executeRun: vi.fn(async ({ schedule }) => {
      isolatedCalls.push(schedule.id);
      return { summary: `isolated:${schedule.title}` };
    }),
    executeThreadRun: vi.fn(async ({ schedule }) => {
      threadCalls.push(schedule.id);
      return { summary: `thread:${schedule.title}` };
    }),
  });

  const modelTask = service.create({
    userId: "u1",
    title: "模型任务",
    linkedSurfaces: [{ type: "agent", agentId: agent.agentId }],
    prompt: "说你好",
    trigger: { kind: "interval", expr: "1h", timezone: "UTC" },
    model: { mode: "fixed", ref: { templateId: "ollama", modelId: "deepseek-r1:8b" } },
    unattendedAck: true,
    now: new Date("2026-12-03T10:00:00.000Z"),
  });

  const scriptTask = service.create({
    userId: "u1",
    title: "脚本任务",
    linkedSurfaces: [{ type: "agent", agentId: agent.agentId }],
    executionMode: "script",
    command: "echo ok",
    prompt: "",
    trigger: { kind: "interval", expr: "1h", timezone: "UTC" },
    model: { mode: "inherit" },
    unattendedAck: true,
    now: new Date("2026-12-03T10:00:00.000Z"),
  });

  // 代码型禁止 thread
  expect(() =>
    service.runNow("u1", scriptTask.id, {
      launchTarget: "thread",
      now: new Date("2026-12-03T10:05:00.000Z"),
    }),
  ).toThrow(/thread|会话|脚本|code|script/i);

  // 模型型默认 isolated
  const isolatedMeta = service.runNow("u1", modelTask.id, {
    now: new Date("2026-12-03T10:05:00.000Z"),
  });
  expect(isolatedMeta.launchTarget ?? "isolated").toBe("isolated");
  await service.waitForIdle();
  expect(isolatedCalls).toContain(modelTask.id);
  expect(threadCalls).not.toContain(modelTask.id);

  // 模型型手动 thread
  const threadMeta = service.runNow("u1", modelTask.id, {
    launchTarget: "thread",
    now: new Date("2026-12-03T10:06:00.000Z"),
  });
  expect(threadMeta.launchTarget).toBe("thread");
  await service.waitForIdle();
  expect(threadCalls).toContain(modelTask.id);
  const finished = service.getRun("u1", modelTask.id, threadMeta.id);
  expect(finished.summary).toBe("thread:模型任务");
  expect(finished.launchTarget).toBe("thread");

  // 定时触发强制 isolated（即使用过 thread）
  isolatedCalls.length = 0;
  threadCalls.length = 0;
  // 把 nextRunAt 拨到过去以便 tick 触发
  service.store.save({
    ...service.get("u1", modelTask.id),
    nextRunAt: "2026-12-03T09:00:00.000Z",
    enabled: true,
  });
  await service.tick(new Date("2026-12-03T10:10:00.000Z"));
  await service.waitForIdle();
  expect(isolatedCalls).toContain(modelTask.id);
  expect(threadCalls).toHaveLength(0);
});

it("condition trigger: probe false skips executor; probe true launches isolated run; probe logs stay out of runs", async () => {
  seedProviders(dataRoot);
  const agent = await createLocalAgent(dataRoot, "u1", {
    name: "探针员",
    role: "监控",
    background: "条件触发",
  });

  const probeScript = path.join(dataRoot, "probe-gate.mjs");
  // 写一个由环境变量控制的探针：PROBE_FIRE=1 时 exit 0，否则 exit 1
  fs.writeFileSync(
    probeScript,
    `process.exit(process.env.PROBE_FIRE === "1" ? 0 : 1);\n`,
    "utf8",
  );

  let executorCalls = 0;
  const service = new ScheduleService({
    userDataRoot: dataRoot,
    executeRun: vi.fn(async ({ schedule }) => {
      executorCalls += 1;
      return { summary: `exec:${schedule.title}` };
    }),
    executeScriptRun: vi.fn(async () => {
      executorCalls += 1;
      return { summary: "script-should-not" };
    }),
  });

  const created = service.create({
    userId: "u1",
    title: "条件巡检",
    linkedSurfaces: [{ type: "agent", agentId: agent.agentId }],
    prompt: "条件为真时跑我",
    triggers: [
      {
        kind: "condition",
        command: nodeViaHostCommandTool([probeScript]),
        interval: "1m",
      },
    ],
    model: { mode: "fixed", ref: { templateId: "ollama", modelId: "deepseek-r1:8b" } },
    unattendedAck: true,
    now: new Date("2026-12-03T12:00:00.000Z"),
  });

  expect(created.conditionNextAt).toBeTruthy();
  expect(created.nextRunAt).toBeNull();

  // 到期但探针 false → 不跑 executor，只记探针日志
  process.env.PROBE_FIRE = "0";
  service.store.save({
    ...service.get("u1", created.id),
    conditionNextAt: "2026-12-03T11:59:00.000Z",
    enabled: true,
  });
  await service.tick(new Date("2026-12-03T12:01:00.000Z"));
  await service.waitForIdle();
  expect(executorCalls).toBe(0);
  expect(service.listRuns("u1", created.id)).toHaveLength(0);
  const probesFalse = service.listProbes("u1", created.id);
  expect(probesFalse.length).toBeGreaterThanOrEqual(1);
  expect(probesFalse[0]?.fired).toBe(false);
  expect(probesFalse[0]?.outcome).toBe("not_fired");

  // 再到期且探针 true → 跑一轮 isolated executor；探针日志仍独立
  process.env.PROBE_FIRE = "1";
  service.store.save({
    ...service.get("u1", created.id),
    conditionNextAt: "2026-12-03T12:00:30.000Z",
    enabled: true,
  });
  await service.tick(new Date("2026-12-03T12:02:00.000Z"));
  await service.waitForIdle();
  expect(executorCalls).toBe(1);
  const runs = service.listRuns("u1", created.id);
  expect(runs).toHaveLength(1);
  expect(runs[0]?.triggerSource).toBe("timer");
  expect(runs[0]?.launchTarget ?? "isolated").toBe("isolated");
  expect(runs[0]?.summary).toBe("exec:条件巡检");
  const probesTrue = service.listProbes("u1", created.id);
  expect(probesTrue.some((p) => p.fired)).toBe(true);
  expect(probesTrue.some((p) => p.outcome === "fired")).toBe(true);

  delete process.env.PROBE_FIRE;
});

it("condition probe due while executor running writes skipped_busy and does not launch another run", async () => {
  seedProviders(dataRoot);
  const agent = await createLocalAgent(dataRoot, "u1", {
    name: "忙跳过",
    role: "监控",
    background: "executor 忙时探针跳过",
  });

  let releaseExecutor: (() => void) | null = null;
  const executorGate = new Promise<void>((resolve) => {
    releaseExecutor = resolve;
  });
  let executorCalls = 0;
  const service = new ScheduleService({
    userDataRoot: dataRoot,
    executeRun: vi.fn(async () => {
      executorCalls += 1;
      await executorGate;
      return { summary: "held" };
    }),
  });

  const created = service.create({
    userId: "u1",
    title: "忙时条件",
    linkedSurfaces: [{ type: "agent", agentId: agent.agentId }],
    prompt: "忙时勿叠跑",
    triggers: [
      {
        kind: "condition",
        command: process.platform === "win32" ? "cmd /c exit 0" : "true",
        interval: "1m",
      },
    ],
    model: { mode: "fixed", ref: { templateId: "ollama", modelId: "deepseek-r1:8b" } },
    unattendedAck: true,
    now: new Date("2026-12-03T12:00:00.000Z"),
  });

  // 手动拉起并卡住 executor，使 isRunning=true
  const held = service.runNow("u1", created.id, { locale: "zh" });
  expect(held.status).toBe("running");
  expect(service.isRunning("u1", created.id)).toBe(true);

  service.store.save({
    ...service.get("u1", created.id),
    conditionNextAt: "2026-12-03T11:59:00.000Z",
    enabled: true,
  });
  // 忙跳过同步落盘，不进 activeProbes；勿 waitForIdle（executor 仍握着）
  await service.tick(new Date("2026-12-03T12:01:00.000Z"));

  const probes = service.listProbes("u1", created.id);
  expect(probes.length).toBeGreaterThanOrEqual(1);
  expect(probes[0]?.outcome).toBe("skipped_busy");
  expect(probes[0]?.skipReason).toBe("executor_running");
  expect(probes[0]?.fired).toBe(false);
  // 仅手动那一轮；忙跳过不得再 launch
  expect(executorCalls).toBe(1);
  expect(service.listRuns("u1", created.id)).toHaveLength(1);

  releaseExecutor?.();
  await service.waitForIdle();
});
