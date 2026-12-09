import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { computeEarliestNextRunAt } from "../src/session/schedule/cron.js";
import {
  legacyScheduleToTask,
  parseTaskDiskJson,
  taskToScheduleCompat,
  type TaskRecord,
} from "../src/session/schedule/task-shape.js";
import { ScheduleStore } from "../src/session/schedule/store.js";
import type { ScheduleRecord } from "../src/session/schedule/types.js";

let dataRoot = "";

beforeEach(() => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-task-shape-"));
});

afterEach(() => {
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

const legacySample: ScheduleRecord = {
  id: "sch-1",
  userId: "u1",
  title: "早报",
  enabled: true,
  linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
  executionMode: "agent",
  prompt: "汇总今日待办",
  trigger: { kind: "cron", expr: "0 9 * * *", timezone: "UTC" },
  model: { mode: "inherit" },
  unattendedAckAt: "2026-11-29T08:00:00.000Z",
  nextRunAt: "2026-11-29T09:00:00.000Z",
  lastRunAt: null,
  lastRunStatus: null,
  createdAt: "2026-11-29T08:00:00.000Z",
  updatedAt: "2026-11-29T08:00:00.000Z",
};

it("projects legacy schedule.json fields into TaskRecord triggers[] + executor", () => {
  const task = legacyScheduleToTask(legacySample);
  expect(task.schemaVersion).toBe(1);
  expect(task.triggers).toEqual([
    { type: "schedule", kind: "cron", expr: "0 9 * * *", timezone: "UTC" },
  ]);
  expect(task.executor).toEqual({
    kind: "model",
    prompt: "汇总今日待办",
    model: { mode: "inherit" },
  });
  expect(taskToScheduleCompat(task)).toMatchObject({
    id: "sch-1",
    trigger: { kind: "cron", expr: "0 9 * * *", timezone: "UTC" },
    executionMode: "agent",
    prompt: "汇总今日待办",
  });
});

it("projects script schedule into code executor and round-trips compat view", () => {
  const scriptLegacy: ScheduleRecord = {
    ...legacySample,
    id: "sch-script",
    executionMode: "script",
    command: "node hello.mjs",
    prompt: "备注可选",
  };
  const task = legacyScheduleToTask(scriptLegacy);
  expect(task.executor).toEqual({
    kind: "code",
    command: "node hello.mjs",
    prompt: "备注可选",
    model: { mode: "inherit" },
  });
  const compat = taskToScheduleCompat(task);
  expect(compat.executionMode).toBe("script");
  expect(compat.command).toBe("node hello.mjs");
  expect(compat.prompt).toBe("备注可选");
});

it("parseTaskDiskJson accepts legacy schedule shape and v1 task shape", () => {
  const fromLegacy = parseTaskDiskJson(legacySample);
  expect(fromLegacy.triggers[0]).toMatchObject({ type: "schedule", kind: "cron" });

  const v1: TaskRecord = legacyScheduleToTask(legacySample);
  const fromV1 = parseTaskDiskJson(v1);
  expect(fromV1).toEqual(v1);
});

it("ScheduleStore migrates schedules/ tree into tasks/ with task.json and keeps runs", () => {
  const legacyRoot = path.join(dataRoot, "users", "u1", ".runtime", "schedules", "sch-1");
  fs.mkdirSync(path.join(legacyRoot, "runs", "run-a"), { recursive: true });
  fs.writeFileSync(path.join(legacyRoot, "schedule.json"), `${JSON.stringify(legacySample, null, 2)}\n`);
  fs.writeFileSync(
    path.join(legacyRoot, "runs", "run-a", "meta.json"),
    `${JSON.stringify({ id: "run-a", scheduleId: "sch-1", status: "completed" }, null, 2)}\n`,
  );

  const store = new ScheduleStore(dataRoot);
  const got = store.get("u1", "sch-1");
  expect(got.title).toBe("早报");
  expect(got.trigger.kind).toBe("cron");

  const tasksDir = path.join(dataRoot, "users", "u1", ".runtime", "tasks", "sch-1");
  expect(fs.existsSync(path.join(tasksDir, "task.json"))).toBe(true);
  expect(fs.existsSync(path.join(tasksDir, "runs", "run-a", "meta.json"))).toBe(true);
  expect(fs.existsSync(path.join(dataRoot, "users", "u1", ".runtime", "schedules", "sch-1"))).toBe(
    false,
  );

  const disk = JSON.parse(fs.readFileSync(path.join(tasksDir, "task.json"), "utf8")) as TaskRecord;
  expect(disk.schemaVersion).toBe(1);
  expect(disk.triggers).toHaveLength(1);
  expect(disk.executor.kind).toBe("model");
  expect(disk).not.toHaveProperty("scope");

  const listed = store.list("u1");
  expect(listed.map((x) => x.id)).toEqual(["sch-1"]);
});

it("computeEarliestNextRunAt picks the soonest among OR schedule triggers", () => {
  const after = new Date("2026-11-30T08:30:00.000Z");
  // 09:00 UTC cron vs 10:00 UTC cron → earliest 09:00
  const next = computeEarliestNextRunAt(
    [
      { kind: "cron", expr: "0 10 * * *", timezone: "UTC" },
      { kind: "cron", expr: "0 9 * * *", timezone: "UTC" },
    ],
    after,
  );
  expect(next).toBe("2026-11-30T09:00:00.000Z");
});

it("ScheduleStore persists multiple triggers and nextRunAt uses earliest", () => {
  const store = new ScheduleStore(dataRoot);
  const created = store.create({
    userId: "u1",
    title: "双触发",
    linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
    prompt: "跑",
    triggers: [
      { kind: "cron", expr: "0 10 * * *", timezone: "UTC" },
      { kind: "cron", expr: "0 9 * * *", timezone: "UTC" },
    ],
    model: { mode: "inherit" },
    unattendedAck: true,
    now: new Date("2026-11-30T08:30:00.000Z"),
  });
  expect(created.triggers?.map((t) => t.expr).sort()).toEqual(["0 10 * * *", "0 9 * * *"]);
  expect(created.trigger.expr).toBe("0 10 * * *"); // 首个保持输入顺序
  expect(created.nextRunAt).toBe("2026-11-30T09:00:00.000Z");

  const again = store.get("u1", created.id);
  expect(again.triggers).toHaveLength(2);
  const disk = JSON.parse(
    fs.readFileSync(
      path.join(dataRoot, "users", "u1", ".runtime", "tasks", created.id, "task.json"),
      "utf8",
    ),
  ) as TaskRecord;
  expect(disk.triggers).toHaveLength(2);
});

it("ScheduleStore create writes tasks/task.json not schedules/schedule.json", () => {
  const store = new ScheduleStore(dataRoot);
  const created = store.create({
    userId: "u1",
    title: "新建",
    linkedSurfaces: [{ type: "agent", agentId: "personal-assistant" }],
    prompt: "跑一下",
    trigger: { kind: "interval", expr: "30m", timezone: "UTC" },
    model: { mode: "inherit" },
    unattendedAck: true,
    now: new Date("2026-11-29T08:00:00.000Z"),
  });

  expect(
    fs.existsSync(
      path.join(dataRoot, "users", "u1", ".runtime", "tasks", created.id, "task.json"),
    ),
  ).toBe(true);
  expect(
    fs.existsSync(
      path.join(dataRoot, "users", "u1", ".runtime", "schedules", created.id, "schedule.json"),
    ),
  ).toBe(false);

  const again = store.get("u1", created.id);
  expect(again.prompt).toBe("跑一下");
  expect(again.trigger.kind).toBe("interval");
});
