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

it("list_schedules and propose_schedule are exposed on single and group-holder only, never on delegation or schedule", () => {
  const shell = { shellTools: ["bash"], mcp: false };
  expect(resolveExecutionTools("single", shell)).toContain("list_schedules");
  expect(resolveExecutionTools("single", shell)).toContain("propose_schedule");
  expect(resolveExecutionTools("group-holder", shell)).toContain("list_schedules");
  expect(resolveExecutionTools("group-holder", shell)).toContain("propose_schedule");
  expect(resolveExecutionTools("single-delegation", shell)).not.toContain("list_schedules");
  expect(resolveExecutionTools("single-delegation", shell)).not.toContain("propose_schedule");
  expect(resolveExecutionTools("group-delegation", shell)).not.toContain("propose_schedule");
  expect(resolveExecutionTools("schedule", shell)).not.toContain("list_schedules");
  expect(resolveExecutionTools("schedule", shell)).not.toContain("propose_schedule");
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
        executor_agent_id: "reporter",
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
      expect(ok.proposal.executorAgentId).toBe("reporter");
      expect(ok.proposal.files).toEqual([
        {
          sourcePath: "WORK/pipeline.mjs",
          bundlePath: "pipeline.mjs",
          size: Buffer.byteLength("console.log('ok');\n"),
        },
      ]);
    }

    // 非群成员拒绝
    const badMember = buildProposedSchedule(
      { workspaceRoot: root, groupMemberIds: ["weather"] },
      {
        title: "测试",
        prompt: "run",
        preset: "interval",
        interval_value: 2,
        interval_unit: "h",
        executor_agent_id: "stranger",
      },
    );
    expect(badMember.ok).toBe(false);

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

it("scopes list_schedules and propose_schedule update/delete strictly to current conversation", () => {
  const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-sched-scope-"));
  const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-sched-ws-"));
  try {
    const store = new ScheduleStore(userDataRoot);
    const mine = store.create({
      userId: "u1",
      title: "每日 GitHub 热榜抓取",
      scope: { type: "agent", agentId: "weather" },
      prompt: "运行 ATTACHMENTS/github.py",
      trigger: { kind: "cron", expr: "0 9 * * *", timezone: "Asia/Shanghai" },
      unattendedAck: true,
      proposalKey: "m1:github",
    });
    store.writeBundleFile("u1", mine.id, "github.py", Buffer.from("print(1)\n"));

    const otherAgentTask = store.create({
      userId: "u1",
      title: "另一个 Agent 的私密任务",
      scope: { type: "agent", agentId: "other-agent" },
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
    expect(listed.text).toContain("ATTACHMENTS/github.py");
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

it("MCP list_schedules + propose_schedule tools and parts fallback round-trip cleanly", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-propose-mcp-"));
  try {
    const tools = proposeScheduleTools({ workspaceRoot: root });
    expect(tools.map((t) => t.name)).toEqual(["list_schedules", "propose_schedule"]);
    expect(isListSchedulesToolName("list_schedules")).toBe(true);
    expect(isListSchedulesToolName("mcp__agentup__list_schedules")).toBe(true);
    expect(isProposeScheduleToolName("propose_schedule")).toBe(true);
    expect(isProposeScheduleToolName("mcp__agentup__propose_schedule")).toBe(true);

    const proposeTool = tools[1]!;
    const res = await proposeTool.handler({
      title: "每两小时巡检",
      prompt: "检查服务健康状态",
      preset: "interval",
      interval_value: 2,
      interval_unit: "h",
      timezone: "UTC",
    });
    expect(res.isError).toBeUndefined();
    expect(res.text).toContain("Scheduled task proposal prepared");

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
    expect(scriptRes.text).toContain("command: python3 ATTACHMENTS/fetch.py");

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
