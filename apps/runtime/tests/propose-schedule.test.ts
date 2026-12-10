import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, it } from "vitest";

import { resolveExecutionTools } from "../src/session/context/tool-policy.js";
import { proposeScheduleTools } from "../src/session/external/mcp/schedule-tools.js";
import { ScheduleStore } from "../src/session/schedule/store.js";
import {
  buildProposedSchedule,
  isListSchedulesToolName,
  isProposeScheduleToolName,
  listScopedSchedules,
  parseScheduleProposalEntryData,
  scheduleProposalsFromParts,
} from "../src/session/tools/propose-schedule.js";

it("list_tasks/propose_task (and schedule aliases) are exposed on single and group-holder only, never on delegation or schedule", () => {
  const shell = { shellTools: ["bash"], mcp: false };
  for (const mode of ["single", "group-holder"] as const) {
    const tools = resolveExecutionTools(mode, shell);
    expect(tools).toContain("list_tasks");
    expect(tools).toContain("propose_task");
    // 一期旧名 alias 仍挂载，避免提示词/外部瞬间全挂
    expect(tools).toContain("list_schedules");
    expect(tools).toContain("propose_schedule");
  }
  expect(resolveExecutionTools("single-delegation", shell)).not.toContain("list_tasks");
  expect(resolveExecutionTools("single-delegation", shell)).not.toContain("propose_task");
  expect(resolveExecutionTools("single-delegation", shell)).not.toContain("propose_schedule");
  expect(resolveExecutionTools("group-delegation", shell)).not.toContain("propose_task");
  expect(resolveExecutionTools("schedule", shell)).not.toContain("list_tasks");
  expect(resolveExecutionTools("schedule", shell)).not.toContain("propose_schedule");
});

it("accepts task_id alias for schedule_id and recognizes new MCP tool names", () => {
  expect(isListSchedulesToolName("list_tasks")).toBe(true);
  expect(isListSchedulesToolName("mcp__agentup__list_tasks")).toBe(true);
  expect(isProposeScheduleToolName("propose_task")).toBe(true);
  expect(isProposeScheduleToolName("mcp__agentup__propose_task")).toBe(true);
  // 旧名仍识别
  expect(isListSchedulesToolName("list_schedules")).toBe(true);
  expect(isProposeScheduleToolName("propose_schedule")).toBe(true);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-propose-task-id-"));
  try {
    const userDataRoot = path.join(root, "userdata");
    const store = new ScheduleStore(userDataRoot);
    const created = store.create({
      userId: "u1",
      title: "巡检",
      linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
      prompt: "check",
      trigger: { kind: "interval", expr: "1h", timezone: "UTC" },
      model: { mode: "inherit" },
      unattendedAck: true,
      now: new Date("2026-12-03T12:00:00.000Z"),
    });
    const del = buildProposedSchedule(
      {
        workspaceRoot: root,
        userDataRoot,
        userId: "u1",
        conversationScope: { type: "agent", agentId: "personal-assistant" },
      },
      { action: "delete", task_id: created.id },
    );
    expect(del.ok).toBe(true);
    if (del.ok) {
      expect(del.proposal.scheduleId).toBe(created.id);
      expect(del.text).toMatch(/task_id=/);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("buildProposedSchedule validates presets, checks bundled workspace files, and blocks traversal/symlinks", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-propose-schedule-"));
  try {
    fs.mkdirSync(path.join(root, "WORK"), { recursive: true });
    fs.writeFileSync(path.join(root, "WORK", "pipeline.mjs"), "console.log('ok');\n", "utf8");
    const outside = path.join(os.tmpdir(), `outside-${Date.now()}.txt`);
    fs.writeFileSync(outside, "secret", "utf8");
    fs.symlinkSync(outside, path.join(root, "WORK", "bad-link.txt"));

    const ok = buildProposedSchedule(
      { workspaceRoot: root, groupMemberIds: ["weather", "reporter"] },
      {
        title: "每日数据管道",
        prompt: "执行 node ATTACHMENTS/pipeline.mjs 并将汇总写到 ARTIFACT/report.md",
        preset: "daily",
        time: "08:30",
        timezone: "Asia/Shanghai",
        files: ["WORK/pipeline.mjs"],
      },
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.proposal.trigger).toEqual({
        kind: "cron",
        expr: "30 8 * * *",
        timezone: "Asia/Shanghai",
      });
      expect(ok.proposal).not.toHaveProperty("executorAgentId");
      expect(ok.proposal.files).toEqual([
        {
          sourcePath: "WORK/pipeline.mjs",
          bundlePath: "pipeline.mjs",
          size: Buffer.byteLength("console.log('ok');\n"),
        },
      ]);
    }

    // 路径穿越拒绝
    const badTraversal = buildProposedSchedule(
      { workspaceRoot: root },
      {
        title: "越界",
        prompt: "run",
        preset: "daily",
        files: ["../outside.txt"],
      },
    );
    expect(badTraversal.ok).toBe(false);

    // 符号链接拒绝
    const badSymlink = buildProposedSchedule(
      { workspaceRoot: root },
      {
        title: "软链",
        prompt: "run",
        preset: "daily",
        files: ["WORK/bad-link.txt"],
      },
    );
    expect(badSymlink.ok).toBe(false);

    fs.rmSync(outside, { force: true });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("rejects staging_dir outside the conversation workspace", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-propose-staging-"));
  try {
    const result = buildProposedSchedule(
      { workspaceRoot: root },
      {
        title: "越界暂存目录",
        execution_mode: "script",
        command: "node job.mjs",
        preset: "daily",
        staging_dir: "../outside",
      },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("staging_dir");
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("rejects script commands that reference agent package .pi/skills paths", () => {
  const result = buildProposedSchedule(
    {},
    {
      title: "天气",
      execution_mode: "script",
      command: 'node .pi/skills/check-weather/scripts/check-weather.mjs "深圳"',
      preset: "daily",
      time: "09:00",
    },
  );
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error).toMatch(/\.pi\/skills/);
  }
});

it("commits a WORK staging directory and rewrites script paths to home-relative paths", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-propose-home-command-"));
  try {
    fs.mkdirSync(path.join(root, "WORK", "daily-report"), { recursive: true });
    fs.writeFileSync(path.join(root, "WORK", "daily-report", "job.py"), "print('ok')\n");

    const accepted = buildProposedSchedule(
      { workspaceRoot: root },
      {
        title: "日报",
        execution_mode: "script",
        command: "python3 ./WORK/daily-report/job.py",
        preset: "daily",
        staging_dir: "WORK/daily-report",
      },
    );
    expect(accepted.ok).toBe(true);
    if (accepted.ok) {
      expect(accepted.proposal.stagingDir).toBe("WORK/daily-report");
      expect(accepted.proposal.command).toBe("python3 job.py");
    }

    const rejected = buildProposedSchedule(
      { workspaceRoot: root },
      {
        title: "绝对路径",
        execution_mode: "script",
        command: "python3 /Users/example/job.py",
        preset: "daily",
      },
    );
    expect(rejected.ok).toBe(false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("scopes list_schedules and propose_schedule update/delete strictly to current conversation", () => {
  const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-sched-scope-"));
  const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-sched-ws-"));
  try {
    const store = new ScheduleStore(userDataRoot);
    const mine = store.create({
      userId: "u1",
      title: "每日 GitHub 热榜抓取",
      linkedSurfaces: [{ type: "agent", agentId: "weather" }],
      prompt: "运行 ATTACHMENTS/github.py",
      trigger: { kind: "cron", expr: "0 9 * * *", timezone: "Asia/Shanghai" },
      unattendedAck: true,
      proposalKey: "m1:github",
    });
    store.writeBundleFile("u1", mine.id, "github.py", Buffer.from("print(1)\n"));

    const otherAgentTask = store.create({
      userId: "u1",
      title: "另一个 Agent 的私密任务",
      linkedSurfaces: [{ type: "agent", agentId: "other-agent" }],
      prompt: "secret",
      trigger: { kind: "interval", expr: "1h", timezone: "UTC" },
      unattendedAck: true,
    });

    // listScopedSchedules 只列出 weather 会话的任务，绝不泄露 other-agent
    const listed = listScopedSchedules({
      userDataRoot,
      userId: "u1",
      conversationScope: { type: "agent", agentId: "weather" },
    });
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?.id).toBe(mine.id);
    expect(listed.text).toContain("home/github.py");
    expect(listed.text).not.toContain("另一个 Agent");

    // 同会话 update：只改时间与暂停状态，自动继承原 title 与 prompt
    const upd = buildProposedSchedule(
      {
        workspaceRoot: wsRoot,
        userDataRoot,
        userId: "u1",
        conversationScope: { type: "agent", agentId: "weather" },
      },
      {
        action: "update",
        schedule_id: mine.id,
        preset: "daily",
        time: "08:00",
        enabled: false,
      },
    );
    expect(upd.ok).toBe(true);
    if (upd.ok) {
      expect(upd.proposal.action).toBe("update");
      expect(upd.proposal.scheduleId).toBe(mine.id);
      expect(upd.proposal.title).toBe("每日 GitHub 热榜抓取");
      expect(upd.proposal.prompt).toBe("运行 ATTACHMENTS/github.py");
      expect(upd.proposal.enabled).toBe(false);
      expect(upd.proposal.trigger.expr).toBe("0 8 * * *");
    }

    // 跨会话尝试修改或删除别的 Agent 的任务 → 严拒
    const crossUpdate = buildProposedSchedule(
      {
        workspaceRoot: wsRoot,
        userDataRoot,
        userId: "u1",
        conversationScope: { type: "agent", agentId: "weather" },
      },
      {
        action: "update",
        schedule_id: otherAgentTask.id,
        title: "篡改",
      },
    );
    expect(crossUpdate.ok).toBe(false);
    if (!crossUpdate.ok) {
      expect(crossUpdate.error).toContain("does not belong to this conversation");
    }

    // 同会话 delete 提议
    const del = buildProposedSchedule(
      {
        workspaceRoot: wsRoot,
        userDataRoot,
        userId: "u1",
        conversationScope: { type: "agent", agentId: "weather" },
      },
      {
        action: "delete",
        schedule_id: mine.id,
      },
    );
    expect(del.ok).toBe(true);
    if (del.ok) {
      expect(del.proposal.action).toBe("delete");
      expect(del.proposal.scheduleId).toBe(mine.id);
      expect(del.proposal.title).toBe("每日 GitHub 热榜抓取");
    }
  } finally {
    fs.rmSync(userDataRoot, { recursive: true, force: true });
    fs.rmSync(wsRoot, { recursive: true, force: true });
  }
});

it("MCP list_tasks + propose_task tools (with schedule aliases) and parts fallback round-trip cleanly", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-propose-mcp-"));
  try {
    const tools = proposeScheduleTools({ workspaceRoot: root });
    expect(tools.map((t) => t.name)).toEqual([
      "list_tasks",
      "propose_task",
      "list_schedules",
      "propose_schedule",
    ]);
    expect(isListSchedulesToolName("list_schedules")).toBe(true);
    expect(isListSchedulesToolName("mcp__agentup__list_schedules")).toBe(true);
    expect(isProposeScheduleToolName("propose_schedule")).toBe(true);
    expect(isProposeScheduleToolName("mcp__agentup__propose_schedule")).toBe(true);

    const proposeTool = tools.find((t) => t.name === "propose_task")!;
    // 工具描述须写明：需登录态 Browser Use 时用 agent，script 拿不到登录
    expect(proposeTool.description).toContain("logged-in Browser Use");
    expect(proposeTool.description).toContain("mcp__browser__*");
    const res = await proposeTool.handler({
      title: "每两小时巡检",
      prompt: "检查服务健康状态",
      preset: "interval",
      interval_value: 2,
      interval_unit: "h",
      timezone: "UTC",
    });
    expect(res.isError).toBeUndefined();
    expect(res.text).toContain("Task proposal prepared");

    const parsed = parseScheduleProposalEntryData({
      proposals: [
        {
          id: "upd-pipe",
          action: "update",
          scheduleId: "sch-9",
          title: "管道",
          prompt: "run",
          enabled: false,
          trigger: { kind: "interval", expr: "2h", timezone: "UTC" },
          files: [{ sourcePath: "WORK/a.mjs", bundlePath: "a.mjs", size: 12 }],
        },
      ],
    });
    expect(parsed?.proposals).toHaveLength(1);
    expect(parsed?.proposals[0]?.action).toBe("update");
    expect(parsed?.proposals[0]?.scheduleId).toBe("sch-9");

    // SDK MCP 回合（update & delete）parts 回落解析
    const sdkParts = scheduleProposalsFromParts([
      {
        type: "dynamic-tool",
        toolName: "mcp__agentup__propose_schedule",
        state: "output-available",
        input: {
          action: "update",
          schedule_id: "sch-9",
          enabled: false,
        },
        output: [
          "Scheduled task update proposal prepared (upd-sch-9) [schedule_id=sch-9]: SDK 管道巡检",
          "trigger: cron 30 7 * * * (Asia/Shanghai)",
          "enabled: false",
        ].join("\n"),
      },
      {
        type: "dynamic-tool",
        toolName: "mcp__agentup__propose_schedule",
        state: "output-available",
        input: {
          action: "delete",
          schedule_id: "sch-9",
        },
        output: [
          "Scheduled task delete proposal prepared (del-sch-9) [schedule_id=sch-9]: SDK 管道巡检",
          "trigger: cron 30 7 * * * (Asia/Shanghai)",
        ].join("\n"),
      },
    ]);
    expect(sdkParts?.proposals).toHaveLength(2);
    expect(sdkParts?.proposals[0]).toMatchObject({
      id: "upd-sch-9",
      action: "update",
      scheduleId: "sch-9",
      title: "SDK 管道巡检",
      enabled: false,
    });
    expect(sdkParts?.proposals[1]).toMatchObject({
      id: "del-sch-9",
      action: "delete",
      scheduleId: "sch-9",
      title: "SDK 管道巡检",
    });

    // 纯脚本直跑提议（无需 prompt，携带 execution_mode: "script" + command）
    fs.mkdirSync(path.join(root, "WORK"), { recursive: true });
    fs.writeFileSync(path.join(root, "WORK", "fetch.py"), "print('ok')\n", "utf8");
    const scriptRes = await proposeTool.handler({
      title: "定时拉取行情脚本",
      execution_mode: "script",
      command: "python3 ATTACHMENTS/fetch.py",
      preset: "daily",
      time: "08:30",
      timezone: "Asia/Shanghai",
      files: ["WORK/fetch.py"],
    });
    expect(scriptRes.isError).toBeUndefined();
    expect(scriptRes.text).toContain("mode: script");
    expect(scriptRes.text).toContain("command: python3 fetch.py");

    const scriptParts = scheduleProposalsFromParts([
      {
        type: "dynamic-tool",
        toolName: "mcp__agentup__propose_schedule",
        state: "output-available",
        input: {
          title: "定时拉取行情脚本",
          execution_mode: "script",
          command: "python3 ATTACHMENTS/fetch.py",
          preset: "daily",
          time: "08:30",
          timezone: "Asia/Shanghai",
          files: ["WORK/fetch.py"],
        },
        output: scriptRes.text,
      },
    ]);
    expect(scriptParts?.proposals).toHaveLength(1);
    expect(scriptParts?.proposals[0]).toMatchObject({
      title: "定时拉取行情脚本",
      executionMode: "script",
      command: "python3 ATTACHMENTS/fetch.py",
      prompt: "",
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("propose_task supports cron / condition / weekdays / OR triggers matching current task capabilities", () => {
  const cron = buildProposedSchedule(
    { workspaceRoot: os.tmpdir() },
    {
      title: "工作日早报",
      prompt: "汇总早报",
      preset: "cron",
      cron_expr: "0 9 * * 1-5",
      timezone: "UTC",
    },
  );
  expect(cron.ok).toBe(true);
  if (cron.ok) {
    expect(cron.proposal.trigger).toEqual({
      kind: "cron",
      expr: "0 9 * * 1-5",
      timezone: "UTC",
    });
  }

  const weeklyMulti = buildProposedSchedule(
    { workspaceRoot: os.tmpdir() },
    {
      title: "三天巡检",
      prompt: "巡检",
      preset: "weekly",
      time: "18:00",
      weekdays: [1, 3, 5],
      timezone: "UTC",
    },
  );
  expect(weeklyMulti.ok).toBe(true);
  if (weeklyMulti.ok) {
    expect(weeklyMulti.proposal.trigger).toMatchObject({
      kind: "cron",
      expr: "0 18 * * 1,3,5",
    });
  }

  const condition = buildProposedSchedule(
    { workspaceRoot: os.tmpdir() },
    {
      title: "文件就绪再跑",
      execution_mode: "script",
      command: "python3 ATTACHMENTS/job.py",
      preset: "condition",
      condition_command: "test -f /tmp/ready.flag",
      condition_interval: "5m",
    },
  );
  expect(condition.ok).toBe(true);
  if (condition.ok) {
    expect(condition.proposal.trigger).toEqual({
      kind: "condition",
      command: "test -f /tmp/ready.flag",
      interval: "5m",
    });
    expect(condition.text).toContain('condition "test -f /tmp/ready.flag" every 5m');
  }

  const multi = buildProposedSchedule(
    { workspaceRoot: os.tmpdir() },
    {
      title: "定时或条件",
      prompt: "任一触发即跑",
      triggers: [
        { preset: "daily", time: "09:00", timezone: "UTC" },
        {
          preset: "condition",
          condition_command: "test -f /tmp/go",
          condition_interval: "1m",
        },
      ],
    },
  );
  expect(multi.ok).toBe(true);
  if (multi.ok) {
    expect(multi.proposal.triggers).toHaveLength(2);
    expect(multi.proposal.trigger).toMatchObject({ kind: "cron", expr: "0 9 * * *" });
    expect(multi.proposal.triggers?.[1]).toEqual({
      kind: "condition",
      command: "test -f /tmp/go",
      interval: "1m",
    });
    expect(multi.text).toContain("triggers (2, OR)");
  }

  // 模型常发混搭：triggers[{kind:'condition', condition_command}]（无 command / 无 preset）
  const hybrid = buildProposedSchedule(
    { workspaceRoot: os.tmpdir() },
    {
      title: "混搭条件探针",
      execution_mode: "script",
      command: "python3 ATTACHMENTS/job.py",
      triggers: [
        {
          kind: "condition",
          condition_command: "python3 ATTACHMENTS/probe.py --probe",
          condition_interval: "30m",
        },
      ],
    },
  );
  expect(hybrid.ok).toBe(true);
  if (hybrid.ok) {
    expect(hybrid.proposal.trigger).toEqual({
      kind: "condition",
      command: "python3 ATTACHMENTS/probe.py --probe",
      interval: "30m",
    });
  }

  // 仅有 condition_command、未写 preset：勿默成 daily
  const inferred = buildProposedSchedule(
    { workspaceRoot: os.tmpdir() },
    {
      title: "推断条件",
      prompt: "有文件再跑",
      condition_command: "test -f /tmp/ready",
      condition_interval: "2m",
    },
  );
  expect(inferred.ok).toBe(true);
  if (inferred.ok) {
    expect(inferred.proposal.trigger).toEqual({
      kind: "condition",
      command: "test -f /tmp/ready",
      interval: "2m",
    });
  }
});

it("keeps propose_task validation errors for the model and normalizes quoted cron_expr", async () => {
  // 模型常把展示引号写进 cron_expr；应收成裸 5 段，勿让确认卡带着 "0
  const quoted = buildProposedSchedule(
    { workspaceRoot: os.tmpdir() },
    {
      title: "带引号的 cron",
      execution_mode: "script",
      command: "python job.py",
      preset: "cron",
      cron_expr: '"0 7 * * *"',
      timezone: "Asia/Shanghai",
    },
  );
  expect(quoted.ok).toBe(true);
  if (quoted.ok) {
    expect(quoted.proposal.trigger).toEqual({
      kind: "cron",
      expr: "0 7 * * *",
      timezone: "Asia/Shanghai",
    });
    // 成功摘要勿再包一层引号，否则 MCP/SDK 回落建卡会把引号吃进 expr
    expect(quoted.text).toContain("trigger: cron 0 7 * * * (Asia/Shanghai)");
    expect(quoted.text).not.toContain('cron "0 7 * * *"');
  }

  const bad = buildProposedSchedule(
    { workspaceRoot: os.tmpdir() },
    {
      title: "非法 cron",
      prompt: "run",
      preset: "cron",
      cron_expr: "99 9 * * *",
      timezone: "UTC",
    },
  );
  expect(bad.ok).toBe(false);
  if (!bad.ok) {
    expect(bad.text.startsWith("Error:")).toBe(true);
    expect(bad.error.length).toBeGreaterThan(0);
    // 失败文案须提示模型改参重调，而不是静默成功
    expect(bad.text).toMatch(/propose_task|call again|再次调用/i);
  }

  const tools = proposeScheduleTools({ workspaceRoot: os.tmpdir() });
  const proposeTool = tools.find((t) => t.name === "propose_task")!;
  const mcpBad = await proposeTool.handler({
    title: "MCP 非法 cron",
    prompt: "run",
    preset: "cron",
    cron_expr: "abc",
    timezone: "UTC",
  });
  expect(mcpBad.isError).toBe(true);
  expect(mcpBad.text.startsWith("Error:")).toBe(true);

  // 旧摘要若仍带展示引号，parts 回落须剥掉，确认时不再炸给用户
  const fromQuotedBrief = scheduleProposalsFromParts([
    {
      type: "dynamic-tool",
      toolName: "mcp__agentup__propose_task",
      state: "output-available",
      input: {
        title: "回落剥引号",
        execution_mode: "script",
        command: "node job.mjs",
        preset: "cron",
        cron_expr: "0 7 * * *",
        timezone: "Asia/Shanghai",
      },
      output: [
        "Task proposal prepared (strip-quotes): 回落剥引号",
        "mode: script",
        'trigger: cron "0 7 * * *" (Asia/Shanghai)',
        "command: node job.mjs",
      ].join("\n"),
    },
  ]);
  expect(fromQuotedBrief?.proposals).toHaveLength(1);
  expect(fromQuotedBrief?.proposals[0]?.trigger).toEqual({
    kind: "cron",
    expr: "0 7 * * *",
    timezone: "Asia/Shanghai",
  });
});
