import fs from "node:fs";
import path from "node:path";

import { t, type UiLocale } from "../../i18n/index.js";
import { shortId } from "../../ids/short-id.js";
import { isBlockedPath, isInside } from "../workspace/project-roots.js";
import {
  computeEarliestConditionNextAt,
  computeEarliestNextRunAt,
  defaultLocalTimezone,
  validateScheduleTrigger,
} from "./cron.js";
import {
  legacyScheduleToTask,
  parseTaskDiskJson,
  taskToScheduleCompat,
  type TaskRecord,
} from "./task-shape.js";
import {
  MAX_SCHEDULE_FILES,
  MAX_SCHEDULE_SINGLE_FILE_BYTES,
  MAX_SCHEDULE_TOTAL_FILES_BYTES,
  ScheduleError,
  isConditionTrigger,
  normalizeScheduleProbeLog,
  type ScheduleArtifactEntry,
  type ScheduleExecutionMode,
  type ScheduleFileEntry,
  type ScheduleLaunchTarget,
  type ScheduleModelSpec,
  type ScheduleProbeLog,
  type ScheduleRecord,
  type ScheduleRunMeta,
  type ScheduleRunStatus,
  type ScheduleScope,
  type ScheduleTrigger,
} from "./types.js";

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

function assertSafeId(value: string, label: string): string {
  const trimmed = value.trim();
  if (!SAFE_ID_RE.test(trimmed)) {
    throw new ScheduleError(`Invalid ${label}`, 400);
  }
  return trimmed;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, filePath);
}

export type CreateScheduleInput = {
  userId: string;
  title: string;
  enabled?: boolean;
  scope: ScheduleScope;
  executionMode?: ScheduleExecutionMode;
  command?: string;
  prompt?: string;
  /** 单个触发器（兼容）；与 triggers 二选一，triggers 优先。 */
  trigger?: ScheduleTrigger;
  /** 多触发器 OR；缺省则用 trigger。 */
  triggers?: ScheduleTrigger[];
  model?: ScheduleModelSpec;
  unattendedAck: boolean;
  proposalKey?: string;
  now?: Date;
  locale?: UiLocale;
};

export type UpdateScheduleInput = {
  title?: string;
  enabled?: boolean;
  scope?: ScheduleScope;
  executionMode?: ScheduleExecutionMode;
  command?: string;
  prompt?: string;
  trigger?: ScheduleTrigger;
  triggers?: ScheduleTrigger[];
  model?: ScheduleModelSpec;
  proposalKey?: string;
  now?: Date;
};

function normalizeTriggersInput(
  trigger: ScheduleTrigger | undefined,
  triggers: ScheduleTrigger[] | undefined,
  fallbackTimezone?: string,
): ScheduleTrigger[] {
  const rawList =
    Array.isArray(triggers) && triggers.length > 0
      ? triggers
      : trigger
        ? [trigger]
        : [];
  if (rawList.length === 0) {
    throw new ScheduleError("无效的触发规则", 400);
  }
  return rawList.map((item) => {
    if (isConditionTrigger(item)) {
      return validateScheduleTrigger(item);
    }
    return validateScheduleTrigger({
      kind: item.kind,
      expr: item.expr,
      timezone: item.timezone || fallbackTimezone || defaultLocalTimezone(),
    });
  });
}

export class ScheduleStore {
  constructor(private readonly userDataRoot: string) {}

  /** 权威落盘根：`users/<uid>/.runtime/tasks/`（S1 起）。 */
  tasksRoot(userId: string): string {
    return path.join(this.userDataRoot, "users", assertSafeId(userId, "userId"), ".runtime", "tasks");
  }

  /** 旧目录，仅迁移读取。 */
  legacySchedulesRoot(userId: string): string {
    return path.join(
      this.userDataRoot,
      "users",
      assertSafeId(userId, "userId"),
      ".runtime",
      "schedules",
    );
  }

  /** @deprecated 用 tasksRoot；保留别名避免外部引用瞬间断裂 */
  schedulesRoot(userId: string): string {
    return this.tasksRoot(userId);
  }

  scheduleDir(userId: string, scheduleId: string): string {
    const id = assertSafeId(scheduleId, "scheduleId");
    const taskDir = path.join(this.tasksRoot(userId), id);
    if (fs.existsSync(taskDir)) return taskDir;
    const legacyDir = path.join(this.legacySchedulesRoot(userId), id);
    if (fs.existsSync(legacyDir)) return legacyDir;
    return taskDir;
  }

  taskFile(userId: string, scheduleId: string): string {
    return path.join(this.scheduleDir(userId, scheduleId), "task.json");
  }

  /** @deprecated 旧 schedule.json；迁移后不再写入 */
  scheduleFile(userId: string, scheduleId: string): string {
    return path.join(this.scheduleDir(userId, scheduleId), "schedule.json");
  }

  /** 任务配置依赖文件夹：`users/<uid>/.runtime/tasks/<sid>/files/`。 */
  filesRoot(userId: string, scheduleId: string): string {
    return path.join(this.scheduleDir(userId, scheduleId), "files");
  }

  runsRoot(userId: string, scheduleId: string): string {
    return path.join(this.scheduleDir(userId, scheduleId), "runs");
  }

  runDir(userId: string, scheduleId: string, runId: string): string {
    return path.join(this.runsRoot(userId, scheduleId), assertSafeId(runId, "runId"));
  }

  runMetaFile(userId: string, scheduleId: string, runId: string): string {
    return path.join(this.runDir(userId, scheduleId, runId), "meta.json");
  }

  runSessionsDir(userId: string, scheduleId: string, runId: string): string {
    return path.join(this.runDir(userId, scheduleId, runId), "sessions");
  }

  runWorkspaceDir(userId: string, scheduleId: string, runId: string): string {
    return path.join(this.runDir(userId, scheduleId, runId), "workspace");
  }

  /** 条件探针日志目录（与 runs 分离）。 */
  probesRoot(userId: string, scheduleId: string): string {
    return path.join(this.scheduleDir(userId, scheduleId), "probes");
  }

  probeFile(userId: string, scheduleId: string, probeId: string): string {
    return path.join(this.probesRoot(userId, scheduleId), `${assertSafeId(probeId, "probeId")}.json`);
  }

  allocateProbeId(userId: string, scheduleId: string): string {
    for (let i = 0; i < 8; i += 1) {
      const id = shortId();
      if (!fs.existsSync(this.probeFile(userId, scheduleId, id))) return id;
    }
    return `${shortId()}${Date.now().toString(36)}`;
  }

  saveProbe(log: ScheduleProbeLog): void {
    atomicWriteJson(
      this.probeFile(log.userId, log.scheduleId, log.id),
      normalizeScheduleProbeLog(log),
    );
  }

  listProbes(userId: string, scheduleId: string, limit = 50): ScheduleProbeLog[] {
    const root = this.probesRoot(userId, scheduleId);
    if (!fs.existsSync(root)) return [];
    const logs: ScheduleProbeLog[] = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const raw = readJsonSafe<ScheduleProbeLog>(path.join(root, entry.name));
      if (raw && typeof raw.id === "string") logs.push(normalizeScheduleProbeLog(raw));
    }
    logs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    return logs.slice(0, Math.max(1, limit));
  }

  listUserIds(): string[] {
    const usersDir = path.join(this.userDataRoot, "users");
    if (!fs.existsSync(usersDir)) return [];
    const out: string[] = [];
    for (const entry of fs.readdirSync(usersDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !SAFE_ID_RE.test(entry.name)) continue;
      const runtime = path.join(usersDir, entry.name, ".runtime");
      if (
        fs.existsSync(path.join(runtime, "tasks")) ||
        fs.existsSync(path.join(runtime, "schedules"))
      ) {
        out.push(entry.name);
      }
    }
    return out;
  }

  /**
   * 若仅有旧 `schedules/<id>/`，整目录迁到 `tasks/<id>/` 并写入 `task.json`。
   * 已是 tasks 权威则只保证能读出 TaskRecord。
   */
  ensureMigratedToTask(userId: string, scheduleId: string): TaskRecord | null {
    const id = assertSafeId(scheduleId, "scheduleId");
    const uid = assertSafeId(userId, "userId");
    const taskDir = path.join(this.tasksRoot(uid), id);
    const taskJsonPath = path.join(taskDir, "task.json");
    if (fs.existsSync(taskJsonPath)) {
      const parsed = readJsonSafe<unknown>(taskJsonPath);
      if (!parsed) return null;
      try {
        return parseTaskDiskJson(parsed);
      } catch {
        return null;
      }
    }

    const legacyDir = path.join(this.legacySchedulesRoot(uid), id);
    const legacyJsonPath = path.join(legacyDir, "schedule.json");
    if (!fs.existsSync(legacyJsonPath)) return null;

    const legacyRaw = readJsonSafe<unknown>(legacyJsonPath);
    if (!legacyRaw) return null;
    let task: TaskRecord;
    try {
      task = parseTaskDiskJson(legacyRaw);
    } catch {
      return null;
    }

    fs.mkdirSync(this.tasksRoot(uid), { recursive: true });
    if (fs.existsSync(taskDir)) {
      // 目标已存在但无 task.json：把 legacy 内容合并进现目录后删旧树
      this.copyDirSparse(legacyDir, taskDir);
      fs.rmSync(legacyDir, { recursive: true, force: true });
    } else {
      fs.renameSync(legacyDir, taskDir);
    }
    atomicWriteJson(path.join(taskDir, "task.json"), task);
    const leftoverSchedule = path.join(taskDir, "schedule.json");
    if (fs.existsSync(leftoverSchedule)) {
      fs.unlinkSync(leftoverSchedule);
    }
    return task;
  }

  private copyDirSparse(src: string, dest: string): void {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      const from = path.join(src, entry.name);
      const to = path.join(dest, entry.name);
      if (entry.isDirectory()) {
        this.copyDirSparse(from, to);
      } else if (!fs.existsSync(to)) {
        fs.copyFileSync(from, to);
      }
    }
  }

  private listTaskIds(userId: string): string[] {
    const ids = new Set<string>();
    const collect = (root: string) => {
      if (!fs.existsSync(root)) return;
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !SAFE_ID_RE.test(entry.name)) continue;
        ids.add(entry.name);
      }
    };
    collect(this.tasksRoot(userId));
    collect(this.legacySchedulesRoot(userId));
    return [...ids];
  }

  private readTaskOrThrow(userId: string, scheduleId: string, locale: UiLocale): TaskRecord {
    const migrated = this.ensureMigratedToTask(userId, scheduleId);
    if (migrated) return migrated;
    throw new ScheduleError(t("schedule.notFound", locale), 404);
  }

  create(input: CreateScheduleInput): ScheduleRecord {
    const locale = input.locale ?? "zh";
    if (input.unattendedAck !== true) {
      throw new ScheduleError(t("schedule.unattendedAckRequired", locale), 400);
    }
    const title = input.title.trim();
    if (!title) throw new ScheduleError("任务标题不能为空", 400);
    if (title.length > 120) throw new ScheduleError("任务标题不能超过 120 个字符", 400);

    const executionMode: ScheduleExecutionMode =
      input.executionMode === "script" ? "script" : "agent";
    const command = typeof input.command === "string" ? input.command.trim() : "";
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (executionMode === "script") {
      if (!command) throw new ScheduleError(t("schedule.commandRequired", locale), 400);
      if (command.length > 8_000) throw new ScheduleError("脚本执行命令过长", 400);
      if (prompt.length > 32_000) throw new ScheduleError("任务备注过长", 400);
    } else {
      if (!prompt) throw new ScheduleError("任务指令不能为空", 400);
      if (prompt.length > 32_000) throw new ScheduleError("任务指令过长", 400);
      if (command.length > 8_000) throw new ScheduleError("脚本执行命令过长", 400);
    }

    const scope = validateScope(input.scope);
    const triggers = normalizeTriggersInput(input.trigger, input.triggers);
    const trigger = triggers[0]!;
    const model = validateModelSpec(input.model ?? { mode: "inherit" });
    const enabled = input.enabled !== false;
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();

    const id = this.allocateScheduleId(input.userId);
    const proposalKey = typeof input.proposalKey === "string" ? input.proposalKey.trim().slice(0, 160) : "";
    const record: ScheduleRecord = {
      id,
      userId: assertSafeId(input.userId, "userId"),
      title,
      enabled,
      scope,
      executionMode,
      ...(command ? { command } : {}),
      prompt,
      trigger,
      triggers,
      model,
      unattendedAckAt: nowIso,
      ...(proposalKey ? { appliedProposalKeys: [proposalKey] } : {}),
      nextRunAt: enabled ? computeEarliestNextRunAt(triggers, now) : null,
      conditionNextAt: enabled ? computeEarliestConditionNextAt(triggers, now) : null,
      lastRunAt: null,
      lastRunStatus: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.save(record);
    return record;
  }

  get(userId: string, scheduleId: string, locale: UiLocale = "zh"): ScheduleRecord {
    return taskToScheduleCompat(this.readTaskOrThrow(userId, scheduleId, locale));
  }

  list(
    userId: string,
    filter?: { agentId?: string; groupId?: string },
  ): ScheduleRecord[] {
    const items: ScheduleRecord[] = [];
    for (const id of this.listTaskIds(userId)) {
      const task = this.ensureMigratedToTask(userId, id);
      if (!task) continue;
      const rec = taskToScheduleCompat(task);
      if (filter?.agentId) {
        const matchAgent = rec.scope.type === "agent" && rec.scope.agentId === filter.agentId;
        if (!matchAgent) continue;
      }
      if (filter?.groupId) {
        const matchGroup = rec.scope.type === "group" && rec.scope.groupId === filter.groupId;
        if (!matchGroup) continue;
      }
      items.push(rec);
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return items;
  }

  update(
    userId: string,
    scheduleId: string,
    patch: UpdateScheduleInput,
    locale: UiLocale = "zh",
  ): ScheduleRecord {
    const current = this.get(userId, scheduleId, locale);
    const now = patch.now ?? new Date();
    const nowIso = now.toISOString();

    let title = current.title;
    if (patch.title !== undefined) {
      title = patch.title.trim();
      if (!title) throw new ScheduleError("任务标题不能为空", 400);
      if (title.length > 120) throw new ScheduleError("任务标题不能超过 120 个字符", 400);
    }

    const executionMode: ScheduleExecutionMode =
      patch.executionMode !== undefined
        ? patch.executionMode === "script"
          ? "script"
          : "agent"
        : current.executionMode === "script"
          ? "script"
          : "agent";

    let command = current.command ?? "";
    if (patch.command !== undefined) {
      command = patch.command.trim();
    }

    let prompt = current.prompt;
    if (patch.prompt !== undefined) {
      prompt = patch.prompt.trim();
    }

    if (executionMode === "script") {
      if (!command) throw new ScheduleError(t("schedule.commandRequired", locale), 400);
      if (command.length > 8_000) throw new ScheduleError("脚本执行命令过长", 400);
      if (prompt.length > 32_000) throw new ScheduleError("任务备注过长", 400);
    } else {
      if (!prompt) throw new ScheduleError("任务指令不能为空", 400);
      if (prompt.length > 32_000) throw new ScheduleError("任务指令过长", 400);
      if (command.length > 8_000) throw new ScheduleError("脚本执行命令过长", 400);
    }

    const scope = patch.scope !== undefined ? validateScope(patch.scope) : current.scope;
    const triggerChanged = patch.trigger !== undefined || patch.triggers !== undefined;
    const currentTriggers =
      Array.isArray(current.triggers) && current.triggers.length > 0
        ? current.triggers
        : [current.trigger];
    const fallbackTz =
      (!isConditionTrigger(current.trigger) && current.trigger.timezone) ||
      defaultLocalTimezone();
    const triggers = triggerChanged
      ? normalizeTriggersInput(patch.trigger, patch.triggers, fallbackTz)
      : currentTriggers.map((item) => validateScheduleTrigger(item));
    const trigger = triggers[0]!;
    const model = patch.model !== undefined ? validateModelSpec(patch.model) : current.model;
    const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled;

    let nextRunAt = current.nextRunAt;
    let conditionNextAt = current.conditionNextAt ?? null;
    if (!enabled) {
      nextRunAt = null;
      conditionNextAt = null;
    } else if (
      !current.enabled ||
      triggerChanged ||
      !nextRunAt ||
      Date.parse(nextRunAt) <= now.getTime()
    ) {
      nextRunAt = computeEarliestNextRunAt(triggers, now);
    }
    if (
      enabled &&
      (triggerChanged ||
        !current.enabled ||
        !conditionNextAt ||
        Date.parse(conditionNextAt) <= now.getTime())
    ) {
      conditionNextAt = computeEarliestConditionNextAt(triggers, now);
    }

    const proposalKey = typeof patch.proposalKey === "string" ? patch.proposalKey.trim().slice(0, 160) : "";
    const prevKeys = Array.isArray(current.appliedProposalKeys) ? current.appliedProposalKeys : [];
    const mergedKeys = proposalKey
      ? [...prevKeys.filter((k) => k !== proposalKey), proposalKey].slice(-100)
      : prevKeys;

    const updated: ScheduleRecord = {
      ...current,
      title,
      enabled,
      scope,
      executionMode,
      command: command || undefined,
      prompt,
      trigger,
      triggers,
      model,
      ...(mergedKeys.length > 0 ? { appliedProposalKeys: mergedKeys } : {}),
      nextRunAt,
      conditionNextAt,
      updatedAt: nowIso,
    };
    this.save(updated);
    return updated;
  }

  save(record: ScheduleRecord): void {
    const uid = assertSafeId(record.userId, "userId");
    const id = assertSafeId(record.id, "scheduleId");
    // 若仍停在 legacy 目录，先迁走再写 task.json，避免双份
    this.ensureMigratedToTask(uid, id);
    const taskDir = path.join(this.tasksRoot(uid), id);
    fs.mkdirSync(taskDir, { recursive: true });
    const task = legacyScheduleToTask(record);
    atomicWriteJson(path.join(taskDir, "task.json"), task);
    const leftover = path.join(taskDir, "schedule.json");
    if (fs.existsSync(leftover)) fs.unlinkSync(leftover);
    const legacyDir = path.join(this.legacySchedulesRoot(uid), id);
    if (fs.existsSync(legacyDir)) {
      fs.rmSync(legacyDir, { recursive: true, force: true });
    }
  }

  delete(userId: string, scheduleId: string, locale: UiLocale = "zh"): void {
    const uid = assertSafeId(userId, "userId");
    const id = assertSafeId(scheduleId, "scheduleId");
    const taskDir = path.join(this.tasksRoot(uid), id);
    const legacyDir = path.join(this.legacySchedulesRoot(uid), id);
    const existed = fs.existsSync(taskDir) || fs.existsSync(legacyDir);
    if (!existed) {
      throw new ScheduleError(t("schedule.notFound", locale), 404);
    }
    if (fs.existsSync(taskDir)) fs.rmSync(taskDir, { recursive: true, force: true });
    if (fs.existsSync(legacyDir)) fs.rmSync(legacyDir, { recursive: true, force: true });
  }

  allocateRunId(userId: string, scheduleId: string): string {
    for (let i = 0; i < 16; i += 1) {
      const id = shortId();
      if (!fs.existsSync(this.runDir(userId, scheduleId, id))) return id;
    }
    return `${shortId()}${Date.now().toString(36)}`;
  }

  createRun(input: {
    userId: string;
    scheduleId: string;
    triggerSource: "timer" | "manual";
    startedAt?: string;
    launchTarget?: ScheduleLaunchTarget;
  }): ScheduleRunMeta {
    const startedAt = input.startedAt ?? new Date().toISOString();
    const id = this.allocateRunId(input.userId, input.scheduleId);
    const launchTarget = input.launchTarget ?? "isolated";
    const meta: ScheduleRunMeta = {
      id,
      scheduleId: input.scheduleId,
      userId: input.userId,
      status: "running",
      triggerSource: input.triggerSource,
      launchTarget,
      summary: null,
      error: null,
      modelRef: null,
      artifacts: [],
      notified: false,
      startedAt,
      finishedAt: null,
    };
    this.saveRun(meta);
    return meta;
  }

  saveRun(meta: ScheduleRunMeta): void {
    atomicWriteJson(this.runMetaFile(meta.userId, meta.scheduleId, meta.id), meta);
  }

  getRun(
    userId: string,
    scheduleId: string,
    runId: string,
    locale: UiLocale = "zh",
  ): ScheduleRunMeta {
    const file = this.runMetaFile(userId, scheduleId, runId);
    const meta = readJsonSafe<ScheduleRunMeta>(file);
    if (!meta) {
      throw new ScheduleError(t("schedule.runNotFound", locale), 404);
    }
    return meta;
  }

  listRuns(userId: string, scheduleId: string, limit = 50): ScheduleRunMeta[] {
    const root = this.runsRoot(userId, scheduleId);
    if (!fs.existsSync(root)) return [];
    const runs: ScheduleRunMeta[] = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !SAFE_ID_RE.test(entry.name)) continue;
      const meta = readJsonSafe<ScheduleRunMeta>(path.join(root, entry.name, "meta.json"));
      if (meta) runs.push(meta);
    }
    runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    return runs.slice(0, Math.max(1, limit));
  }

  /** 统计某任务历史运行次数（有 meta.json 的 run 目录）。 */
  countRuns(userId: string, scheduleId: string): number {
    const root = this.runsRoot(userId, scheduleId);
    if (!fs.existsSync(root)) return 0;
    let count = 0;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !SAFE_ID_RE.test(entry.name)) continue;
      if (fs.existsSync(path.join(root, entry.name, "meta.json"))) count += 1;
    }
    return count;
  }

  /**
   * 扫描运行完毕的 `ARTIFACT/` 目录生成产物清单（排除隐藏项，最多 200 个文件）。
   */
  collectRunArtifacts(userId: string, scheduleId: string, runId: string): ScheduleArtifactEntry[] {
    const artifactRoot = path.join(this.runWorkspaceDir(userId, scheduleId, runId), "ARTIFACT");
    if (!fs.existsSync(artifactRoot)) return [];
    const entries: ScheduleArtifactEntry[] = [];
    const walk = (dir: string, relPrefix: string) => {
      if (entries.length >= 200) return;
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entries.length >= 200) return;
        if (item.name.startsWith(".")) continue;
        const full = path.join(dir, item.name);
        const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
        let stat: fs.Stats;
        try {
          stat = fs.lstatSync(full);
        } catch {
          continue;
        }
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory()) {
          walk(full, rel);
        } else if (stat.isFile()) {
          entries.push({ path: rel, fullPath: full, size: stat.size });
        }
      }
    };
    walk(artifactRoot, "");
    return entries;
  }

  /** 列出该任务配置文件夹 `files/` 下的全部常规依赖文件（按相对路径升序）。 */
  listFiles(userId: string, scheduleId: string): ScheduleFileEntry[] {
    const root = this.filesRoot(userId, scheduleId);
    if (!fs.existsSync(root)) return [];
    const entries: ScheduleFileEntry[] = [];
    const walk = (dir: string, relPrefix: string) => {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        if (item.name.startsWith(".")) continue;
        const full = path.join(dir, item.name);
        const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
        let stat: fs.Stats;
        try {
          stat = fs.lstatSync(full);
        } catch {
          continue;
        }
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory()) {
          walk(full, rel);
        } else if (stat.isFile()) {
          entries.push({ path: rel, fullPath: full, size: stat.size });
        }
      }
    };
    walk(root, "");
    entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return entries;
  }

  /** 将二进制字节写入任务配置依赖文件 `files/<relPath>`（校验上限与路径安全）。 */
  writeBundleFile(
    userId: string,
    scheduleId: string,
    relPath: string,
    bytes: Buffer,
    locale: UiLocale = "zh",
  ): ScheduleFileEntry {
    this.get(userId, scheduleId, locale);
    const normalized = normalizeScheduleBundlePath(relPath, locale);
    if (bytes.length > MAX_SCHEDULE_SINGLE_FILE_BYTES) {
      throw new ScheduleError(t("schedule.fileTooLarge", locale), 400);
    }
    const root = path.resolve(this.filesRoot(userId, scheduleId));
    const dest = path.resolve(root, normalized);
    if (!isInside(root, dest) || dest === root) {
      throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
    }
    this.assertBundleQuota(userId, scheduleId, [{ relPath: normalized, size: bytes.length }], locale);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
    return { path: normalized, fullPath: dest, size: bytes.length };
  }

  /**
   * 将同机常规文件或目录快照拷入任务配置文件夹 `files/`。
   * 拒绝符号链接、敏感系统路径、超文件数与超总大小。
   */
  copyIntoBundle(
    userId: string,
    scheduleId: string,
    sourceAbsPath: string,
    targetRelPath: string,
    locale: UiLocale = "zh",
  ): ScheduleFileEntry[] {
    this.get(userId, scheduleId, locale);
    const resolvedSrc = path.resolve(sourceAbsPath);
    if (isBlockedPath(resolvedSrc)) {
      throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
    }
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(resolvedSrc);
    } catch {
      throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
    }
    if (stat.isSymbolicLink()) {
      throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
    }

    const baseRel = normalizeScheduleBundlePath(targetRelPath, locale);
    const pendingCopies: Array<{ src: string; relPath: string; size: number }> = [];

    if (stat.isFile()) {
      if (stat.size > MAX_SCHEDULE_SINGLE_FILE_BYTES) {
        throw new ScheduleError(t("schedule.fileTooLarge", locale), 400);
      }
      pendingCopies.push({ src: resolvedSrc, relPath: baseRel, size: stat.size });
    } else if (stat.isDirectory()) {
      const walkSrc = (dir: string, prefix: string) => {
        for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
          if (item.name.startsWith(".")) continue;
          const nextSrc = path.join(dir, item.name);
          let st: fs.Stats;
          try {
            st = fs.lstatSync(nextSrc);
          } catch {
            throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
          }
          if (st.isSymbolicLink()) {
            throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
          }
          const nextRel = normalizeScheduleBundlePath(`${prefix}/${item.name}`, locale);
          if (st.isDirectory()) {
            walkSrc(nextSrc, nextRel);
          } else if (st.isFile()) {
            if (st.size > MAX_SCHEDULE_SINGLE_FILE_BYTES) {
              throw new ScheduleError(t("schedule.fileTooLarge", locale), 400);
            }
            pendingCopies.push({ src: nextSrc, relPath: nextRel, size: st.size });
          } else {
            throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
          }
        }
      };
      walkSrc(resolvedSrc, baseRel);
    } else {
      throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
    }

    this.assertBundleQuota(userId, scheduleId, pendingCopies, locale);
    const root = path.resolve(this.filesRoot(userId, scheduleId));
    const written: ScheduleFileEntry[] = [];
    for (const item of pendingCopies) {
      const dest = path.resolve(root, item.relPath);
      if (!isInside(root, dest) || dest === root) {
        throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(item.src, dest);
      written.push({ path: item.relPath, fullPath: dest, size: item.size });
    }
    return written;
  }

  /** 从任务配置文件夹移除指定依赖文件，并顺手收掉空子目录。 */
  deleteFile(userId: string, scheduleId: string, relPath: string, locale: UiLocale = "zh"): void {
    this.get(userId, scheduleId, locale);
    const normalized = normalizeScheduleBundlePath(relPath, locale);
    const root = path.resolve(this.filesRoot(userId, scheduleId));
    const target = path.resolve(root, normalized);
    if (!isInside(root, target) || target === root) {
      throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
    }
    if (!fs.existsSync(target)) return;
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(target);
      return;
    }
    if (stat.isDirectory()) {
      fs.rmSync(target, { recursive: true, force: true });
    } else if (stat.isFile()) {
      fs.unlinkSync(target);
    }
    let parent = path.dirname(target);
    while (parent !== root && isInside(root, parent)) {
      try {
        if (fs.readdirSync(parent).length === 0) {
          fs.rmdirSync(parent);
          parent = path.dirname(parent);
        } else {
          break;
        }
      } catch {
        break;
      }
    }
  }

  /**
   * 每次运行前将 `tasks/<id>/files/` 快照复制到 `runs/<runId>/workspace/ATTACHMENTS/`，
   * 既保证单次运行在 `processCwd` 内合法读取/执行，又保护任务配置母本不被运行期改写。
   */
  stageFilesIntoRunWorkspace(
    userId: string,
    scheduleId: string,
    runId: string,
  ): ScheduleFileEntry[] {
    const files = this.listFiles(userId, scheduleId);
    if (files.length === 0) return [];
    const attachmentsDir = path.join(this.runWorkspaceDir(userId, scheduleId, runId), "ATTACHMENTS");
    fs.mkdirSync(attachmentsDir, { recursive: true });
    for (const file of files) {
      const dest = path.resolve(attachmentsDir, file.path);
      if (!isInside(attachmentsDir, dest) || dest === attachmentsDir) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(file.fullPath, dest);
    }
    return files;
  }

  private assertBundleQuota(
    userId: string,
    scheduleId: string,
    incoming: ReadonlyArray<{ relPath: string; size: number }>,
    locale: UiLocale,
  ): void {
    const existing = new Map(this.listFiles(userId, scheduleId).map((f) => [f.path, f.size]));
    for (const item of incoming) {
      existing.set(item.relPath, item.size);
    }
    if (existing.size > MAX_SCHEDULE_FILES) {
      throw new ScheduleError(t("schedule.fileLimitExceeded", locale), 400);
    }
    let totalBytes = 0;
    for (const sz of existing.values()) totalBytes += sz;
    if (totalBytes > MAX_SCHEDULE_TOTAL_FILES_BYTES) {
      throw new ScheduleError(t("schedule.fileTooLarge", locale), 400);
    }
  }

  /**
   * 进程启动恢复（合盖即停 + 漏跑 skip）：
   * 1. 将盘上残留 `running` 的 run 标为 `failed`（应用退出中断），并标记 `notified = true` 避免冷启动刷屏横幅
   * 2. 对所有 `enabled` 且 `nextRunAt <= now` 的任务重算推进到未来下一次 `nextRunAt`，绝不补跑
   */
  recoverStartup(now: Date = new Date(), locale: UiLocale = "zh"): void {
    const nowIso = now.toISOString();
    const interruptedText = t("work.interruptedByExit", locale);
    for (const userId of this.listUserIds()) {
      for (const record of this.list(userId)) {
        let dirtyRecord = false;
        let nextStatus: ScheduleRunStatus | null = record.lastRunStatus;

        const runsRoot = this.runsRoot(userId, record.id);
        if (fs.existsSync(runsRoot)) {
          for (const entry of fs.readdirSync(runsRoot, { withFileTypes: true })) {
            if (!entry.isDirectory() || !SAFE_ID_RE.test(entry.name)) continue;
            const metaFile = path.join(runsRoot, entry.name, "meta.json");
            const meta = readJsonSafe<ScheduleRunMeta>(metaFile);
            if (meta && meta.status === "running") {
              const patched: ScheduleRunMeta = {
                ...meta,
                status: "failed",
                error: meta.error || interruptedText,
                notified: true,
                finishedAt: nowIso,
              };
              atomicWriteJson(metaFile, patched);
              if (nextStatus === "running") {
                nextStatus = "failed";
                dirtyRecord = true;
              }
            }
          }
        }

        let nextRunAt = record.nextRunAt;
        let conditionNextAt = record.conditionNextAt ?? null;
        if (record.enabled) {
          const list =
            Array.isArray(record.triggers) && record.triggers.length > 0
              ? record.triggers
              : [record.trigger];
          if (!nextRunAt || Date.parse(nextRunAt) <= now.getTime()) {
            try {
              nextRunAt = computeEarliestNextRunAt(list, now);
              dirtyRecord = true;
            } catch {
              nextRunAt = null;
              dirtyRecord = true;
            }
          }
          if (!conditionNextAt || Date.parse(conditionNextAt) <= now.getTime()) {
            try {
              conditionNextAt = computeEarliestConditionNextAt(list, now);
              dirtyRecord = true;
            } catch {
              conditionNextAt = null;
              dirtyRecord = true;
            }
          }
        } else {
          if (nextRunAt !== null) {
            nextRunAt = null;
            dirtyRecord = true;
          }
          if (conditionNextAt !== null) {
            conditionNextAt = null;
            dirtyRecord = true;
          }
        }

        if (dirtyRecord) {
          this.save({
            ...record,
            lastRunStatus: nextStatus,
            nextRunAt,
            conditionNextAt,
            updatedAt: nowIso,
          });
        }
      }
    }
  }

  /** 拉取尚未推送桌面横幅的已完成/失败 run，并在读取后原位标为已通知。 */
  consumeFinishedRunNotices(userId: string): Array<{
    scheduleId: string;
    scheduleTitle: string;
    runId: string;
    status: "completed" | "failed";
    summary: string | null;
    error: string | null;
    finishedAt: string;
  }> {
    const out: Array<{
      scheduleId: string;
      scheduleTitle: string;
      runId: string;
      status: "completed" | "failed";
      summary: string | null;
      error: string | null;
      finishedAt: string;
    }> = [];
    for (const schedule of this.list(userId)) {
      const runs = this.listRuns(userId, schedule.id, 10);
      for (const run of runs) {
        if (run.notified) continue;
        if (run.status !== "completed" && run.status !== "failed") continue;
        const patched: ScheduleRunMeta = { ...run, notified: true };
        this.saveRun(patched);
        out.push({
          scheduleId: schedule.id,
          scheduleTitle: schedule.title,
          runId: run.id,
          status: run.status,
          summary: run.summary,
          error: run.error,
          finishedAt: run.finishedAt ?? run.startedAt,
        });
      }
    }
    out.sort((a, b) => a.finishedAt.localeCompare(b.finishedAt));
    return out;
  }

  private allocateScheduleId(userId: string): string {
    for (let i = 0; i < 16; i += 1) {
      const id = shortId();
      const inTasks = fs.existsSync(path.join(this.tasksRoot(userId), id));
      const inLegacy = fs.existsSync(path.join(this.legacySchedulesRoot(userId), id));
      if (!inTasks && !inLegacy) return id;
    }
    return `${shortId()}${Date.now().toString(36)}`;
  }
}

function validateScope(scope: ScheduleScope): ScheduleScope {
  if (!scope || typeof scope !== "object") {
    throw new ScheduleError("无效的任务归属配置", 400);
  }
  if (scope.type === "agent") {
    const agentId = assertSafeId(scope.agentId ?? "", "agentId");
    return { type: "agent", agentId };
  }
  if (scope.type === "group") {
    const groupId = assertSafeId(scope.groupId ?? "", "groupId");
    const executorAgentId = assertSafeId(scope.executorAgentId ?? "", "executorAgentId");
    return { type: "group", groupId, executorAgentId };
  }
  throw new ScheduleError("未知的任务归属类型", 400);
}

function validateModelSpec(spec: ScheduleModelSpec): ScheduleModelSpec {
  if (!spec || typeof spec !== "object") {
    return { mode: "inherit" };
  }
  if (spec.mode === "inherit") return { mode: "inherit" };
  if (spec.mode === "fixed") {
    const templateId = spec.ref?.templateId?.trim() ?? "";
    const modelId = spec.ref?.modelId?.trim() ?? "";
    const connectionId = spec.ref?.connectionId?.trim();
    if (!templateId || !modelId) {
      throw new ScheduleError("指定模型缺少 templateId 或 modelId", 400);
    }
    return {
      mode: "fixed",
      ref: {
        templateId,
        modelId,
        ...(connectionId ? { connectionId } : {}),
      },
    };
  }
  throw new ScheduleError("无效的模型配置模式", 400);
}

export function normalizeScheduleBundlePath(raw: string, locale: UiLocale = "zh"): string {
  const cleaned = raw.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!cleaned || cleaned.length > 180 || /[\u0000-\u001f]/.test(cleaned)) {
    throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
  }
  const parts = cleaned.split("/");
  const safeParts: string[] = [];
  for (const part of parts) {
    const seg = part.trim();
    if (!seg || seg === "." || seg === ".." || seg.startsWith(".")) {
      throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
    }
    if (/[<>:"|?*]/.test(seg)) {
      throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
    }
    safeParts.push(seg);
  }
  return safeParts.join("/");
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}
