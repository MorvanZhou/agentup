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
  taskDiskDropsLegacyScope,
  taskToScheduleCompat,
  type TaskTrigger,
  type TaskRecord,
} from "./task-shape.js";
import { getExecutor } from "./executors/registry.js";
import {
  requireTaskTemplate,
  requireTaskTemplateManifest,
  type ImportTaskTemplateOptions,
  type TaskTemplateManifest,
} from "./task-template.js";
import { buildTaskTemplateZip, readTaskTemplateZip } from "./task-template-zip.js";
import {
  MAX_SCHEDULE_FILES,
  MAX_SCHEDULE_SINGLE_FILE_BYTES,
  MAX_SCHEDULE_TOTAL_FILES_BYTES,
  ScheduleError,
  withDerivedRunOutcome,
  isConditionTrigger,
  isTimeTrigger,
  normalizeScheduleProbeLog,
  type ScheduleArtifactEntry,
  type ScheduleCreatedBy,
  type ScheduleExecutionMode,
  type ScheduleFileEntry,
  type ScheduleLinkedSurface,
  type ScheduleLaunchTarget,
  type ScheduleModelSpec,
  type ScheduleProbeLog,
  type ScheduleRecord,
  type ScheduleRunMeta,
  type ScheduleRunStatus,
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
  createdBy?: ScheduleCreatedBy;
  /** 展示挂靠；省略或空数组表示不挂在任何会话。 */
  linkedSurfaces?: ScheduleLinkedSurface[];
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
  createdBy?: ScheduleCreatedBy;
  linkedSurfaces?: ScheduleLinkedSurface[];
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
    if (!isTimeTrigger(item)) {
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

  /** 任务脚本的常驻工作目录：`users/<uid>/.runtime/tasks/<sid>/home/`。 */
  homeRoot(userId: string, scheduleId: string): string {
    return path.join(this.scheduleDir(userId, scheduleId), "home");
  }

  /** 旧任务依赖目录，仅供一次性迁移读取。 */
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
        const task = parseTaskDiskJson(parsed);
        // 旧 task.json 只带 scope：投影成 linkedSurfaces 后写回，盘面不再留 scope。
        if (taskDiskDropsLegacyScope(parsed)) {
          atomicWriteJson(taskJsonPath, task);
        }
        return task;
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
    if (migrated) {
      this.ensureHomeFromLegacyFiles(userId, scheduleId);
      return migrated;
    }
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

    const linkedSurfaces = validateLinkedSurfaces(input.linkedSurfaces);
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
      ...(input.createdBy ? { createdBy: validateCreatedBy(input.createdBy) } : {}),
      linkedSurfaces,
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
      const linkedSurfaces = rec.linkedSurfaces;
      if (filter?.agentId) {
        const matchAgent = linkedSurfaces.some(
          (surface) => surface.type === "agent" && surface.agentId === filter.agentId,
        );
        if (!matchAgent) continue;
      }
      if (filter?.groupId) {
        const matchGroup = linkedSurfaces.some(
          (surface) => surface.type === "group" && surface.groupId === filter.groupId,
        );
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

    const linkedSurfaces =
      patch.linkedSurfaces !== undefined
        ? validateLinkedSurfaces(patch.linkedSurfaces)
        : current.linkedSurfaces;
    const triggerChanged = patch.trigger !== undefined || patch.triggers !== undefined;
    const currentTriggers =
      Array.isArray(current.triggers) && current.triggers.length > 0
        ? current.triggers
        : [current.trigger];
    const fallbackTz =
      (isTimeTrigger(current.trigger) && current.trigger.timezone) ||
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
      ...(patch.createdBy !== undefined ? { createdBy: validateCreatedBy(patch.createdBy) } : {}),
      linkedSurfaces,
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
    return withDerivedRunOutcome(meta);
  }

  listRuns(userId: string, scheduleId: string, limit = 50): ScheduleRunMeta[] {
    const root = this.runsRoot(userId, scheduleId);
    if (!fs.existsSync(root)) return [];
    const runs: ScheduleRunMeta[] = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !SAFE_ID_RE.test(entry.name)) continue;
      const meta = readJsonSafe<ScheduleRunMeta>(path.join(root, entry.name, "meta.json"));
      if (meta) runs.push(withDerivedRunOutcome(meta));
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

  /**
   * 一次性把旧 `files/` 投影到空 `home/`。
   * 旧目录保留，避免中断升级期间的旧版本读盘；home 一旦有内容便不再覆盖。
   */
  ensureHomeFromLegacyFiles(userId: string, scheduleId: string): void {
    const home = this.homeRoot(userId, scheduleId);
    if (!isDirectoryEmpty(home)) return;
    const legacyFiles = this.filesRoot(userId, scheduleId);
    if (isDirectoryEmpty(legacyFiles)) return;
    copyTree(legacyFiles, home);
  }

  /** 列出任务常驻 `home/` 下的全部常规文件（按相对路径升序）。 */
  listFiles(userId: string, scheduleId: string): ScheduleFileEntry[] {
    this.ensureHomeFromLegacyFiles(userId, scheduleId);
    const root = this.homeRoot(userId, scheduleId);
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

  /**
   * 导出可移植任务包（zip）：manifest.json + home/ 真文件。
   * 不导出 userId、任务 ID、展示挂靠、本机 connection、runs、ARTIFACT 运行产物。
   */
  exportTaskTemplateZip(
    userId: string,
    scheduleId: string,
    locale: UiLocale = "zh",
  ): { bytes: Buffer; title: string; fileCount: number } {
    const task = this.readTaskOrThrow(userId, scheduleId, locale);
    this.ensureHomeFromLegacyFiles(userId, scheduleId);
    const plugin = getExecutor(task.executor.kind);
    if (!plugin) {
      throw new ScheduleError(
        locale === "zh" ? "这种执行方式还不能导出" : "This executor cannot be exported yet",
        400,
      );
    }
    // 打包 home 内依赖；跳过 ARTIFACT（运行产物，不是分发依赖）
    const homeFiles = this.listFiles(userId, scheduleId)
      .filter((file) => !file.path.split(/[/\\]/).includes("ARTIFACT"))
      .map((file) => ({
        path: file.path,
        bytes: fs.readFileSync(file.fullPath),
      }));
    const triggers = task.triggers.map(copyTaskTrigger);
    let manifest: TaskTemplateManifest;
    if (!plugin.requiresProvider) {
      if (task.executor.kind !== "code") {
        throw new ScheduleError(
          locale === "zh" ? "这种执行方式还不能导出" : "This executor cannot be exported yet",
          400,
        );
      }
      const command = task.executor.command.trim();
      // 命令像引用了本地脚本，但 home 空 → 导入端必挂；导出前拦住
      if (homeFiles.length === 0 && /\.(mjs|js|cjs|py|sh|ts)\b/i.test(command)) {
        throw new ScheduleError(
          locale === "zh"
            ? "当前任务 home 里没有可打包的依赖文件。请先把脚本与第三方依赖放进 WORK/<任务名>/，用 propose_task 的 staging_dir 同步进任务后再导出。"
            : "This task home has no packable dependency files. Put scripts and vendored deps in WORK/<slug>/, sync with staging_dir, then export.",
          400,
        );
      }
      manifest = {
        schemaVersion: 1,
        title: task.title,
        ...(task.executor.prompt ? { description: task.executor.prompt } : {}),
        triggers,
        executor: { kind: "code", command: task.executor.command },
      };
    } else {
      if (task.executor.kind !== "model") {
        throw new ScheduleError(
          locale === "zh" ? "这种执行方式还不能导出" : "This executor cannot be exported yet",
          400,
        );
      }
      // 市场包只认 Provider 绑定，inherit 与 connection 都会把本机状态泄漏到安装端。
      const model = task.executor.model;
      if (model.mode !== "fixed" || !model.ref.templateId || !model.ref.modelId) {
        throw new ScheduleError(
          locale === "zh"
            ? "请先为模型任务选择一个固定服务商和模型，再导出自动任务"
            : "Choose a fixed provider and model before exporting this automated task",
          400,
        );
      }
      manifest = {
        schemaVersion: 1,
        title: task.title,
        triggers,
        executor: {
          kind: "model",
          prompt: task.executor.prompt,
          modelBinding: {
            provider: {
              templateId: model.ref.templateId,
              modelId: model.ref.modelId,
            },
          },
        },
      };
    }
    try {
      const bytes = buildTaskTemplateZip(manifest, homeFiles);
      return { bytes, title: task.title, fileCount: homeFiles.length };
    } catch (error) {
      if (error instanceof Error && error.message === "package too large") {
        throw new ScheduleError(t("schedule.fileTooLarge", locale), 400);
      }
      throw error;
    }
  }

  /** 旧 JSON（files[]+base64）一次性兼容导入。新包请走 zip。 */
  importTaskTemplate(
    userId: string,
    rawTemplate: unknown,
    options: ImportTaskTemplateOptions,
  ): ScheduleRecord {
    const locale = options.locale ?? "zh";
    const template = requireTaskTemplate(rawTemplate, locale);
    const files = template.files.map((file) => {
      if (!file || typeof file !== "object") {
        throw new ScheduleError(
          locale === "zh" ? "自动任务文件不正确" : "Automated task files are not valid",
          400,
        );
      }
      const relPath = normalizeScheduleBundlePath(file.path, locale);
      const base64 = typeof file.contentBase64 === "string" ? file.contentBase64.replace(/\s+/g, "") : "";
      if (!base64 || !/^[A-Za-z0-9+/=]+$/.test(base64)) {
        throw new ScheduleError(
          locale === "zh" ? "自动任务文件不正确" : "Automated task files are not valid",
          400,
        );
      }
      return { path: relPath, bytes: Buffer.from(base64, "base64") };
    });
    const { files: _files, ...manifest } = template;
    return this.installImportedTemplate(userId, manifest, files, options);
  }

  /** 从 zip 新建本地任务，home/ 里的真文件写入该任务 home/。 */
  async importTaskTemplateZip(
    userId: string,
    bytes: Buffer,
    options: ImportTaskTemplateOptions,
  ): Promise<ScheduleRecord> {
    const locale = options.locale ?? "zh";
    const unpacked = await readTaskTemplateZip(bytes, locale);
    const manifest = requireTaskTemplateManifest(unpacked.manifest, locale);
    const files = unpacked.files.map((file) => ({
      path: normalizeScheduleBundlePath(file.path, locale),
      bytes: file.bytes,
    }));
    return this.installImportedTemplate(userId, manifest, files, options);
  }

  /** 从已校验的 manifest + 文件字节创建任务并写入 home/。失败则删掉半成品。 */
  private installImportedTemplate(
    userId: string,
    template: TaskTemplateManifest,
    files: ReadonlyArray<{ path: string; bytes: Buffer }>,
    options: ImportTaskTemplateOptions,
  ): ScheduleRecord {
    const locale = options.locale ?? "zh";
    const description =
      typeof template.description === "string" ? template.description.trim() : "";
    if (description.length > 32_000) {
      throw new ScheduleError(locale === "zh" ? "任务说明过长" : "Task description is too long", 400);
    }
    if (new Set(files.map((file) => file.path)).size !== files.length) {
      throw new ScheduleError(
        locale === "zh" ? "自动任务包里有重复文件" : "Automated task package contains duplicate files",
        400,
      );
    }
    const plugin = getExecutor(template.executor.kind);
    if (!plugin) {
      throw new ScheduleError(
        locale === "zh" ? "这种执行方式还不能导入" : "This executor cannot be imported yet",
        400,
      );
    }

    const common = {
      userId,
      title: template.title,
      ...(options.linkedSurfaces ? { linkedSurfaces: options.linkedSurfaces } : {}),
      createdBy: { kind: "template" as const },
      triggers: template.triggers.map(taskTriggerToScheduleTrigger),
      unattendedAck: options.unattendedAck,
      locale,
    };
    const created = !plugin.requiresProvider
      ? this.create({
          ...common,
          executionMode: "script",
          command: template.executor.kind === "code" ? template.executor.command : "",
          prompt: description,
        })
      : this.create({
          ...common,
          executionMode: "agent",
          command: "",
          prompt: template.executor.kind === "model" ? template.executor.prompt : "",
          model:
            template.executor.kind === "model"
              ? {
                  mode: "fixed",
                  ref: {
                    templateId: template.executor.modelBinding.provider.templateId,
                    modelId: template.executor.modelBinding.provider.modelId,
                  },
                }
              : { mode: "inherit" },
        });
    try {
      for (const file of files) {
        this.writeBundleFile(userId, created.id, file.path, file.bytes, locale);
      }
      return this.get(userId, created.id, locale);
    } catch (error) {
      this.delete(userId, created.id, locale);
      throw error;
    }
  }

  /** 将二进制字节写入任务常驻目录 `home/<relPath>`（校验上限与路径安全）。 */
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
    this.ensureHomeFromLegacyFiles(userId, scheduleId);
    const root = path.resolve(this.homeRoot(userId, scheduleId));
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
   * 将同机常规文件或目录快照拷入任务常驻目录 `home/`。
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
    this.ensureHomeFromLegacyFiles(userId, scheduleId);
    const root = path.resolve(this.homeRoot(userId, scheduleId));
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

  /** 从任务常驻目录移除指定文件，并顺手收掉空子目录。 */
  deleteFile(userId: string, scheduleId: string, relPath: string, locale: UiLocale = "zh"): void {
    this.get(userId, scheduleId, locale);
    const normalized = normalizeScheduleBundlePath(relPath, locale);
    this.ensureHomeFromLegacyFiles(userId, scheduleId);
    const root = path.resolve(this.homeRoot(userId, scheduleId));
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
   * 模型型任务：把 home 快照按相对路径投影进本次 run 工作区根。
   * 与脚本 cwd=home/ 同一套相对路径，不再拷进 ATTACHMENTS/。
   */
  stageFilesIntoRunWorkspace(
    userId: string,
    scheduleId: string,
    runId: string,
  ): ScheduleFileEntry[] {
    const files = this.listFiles(userId, scheduleId);
    if (files.length === 0) return [];
    const workspaceDir = this.runWorkspaceDir(userId, scheduleId, runId);
    fs.mkdirSync(workspaceDir, { recursive: true });
    for (const file of files) {
      const dest = path.resolve(workspaceDir, file.path);
      if (!isInside(workspaceDir, dest) || dest === workspaceDir) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(file.fullPath, dest);
    }
    return files;
  }

  /** 用已校验的会话暂存目录整树替换任务 `home/`。 */
  replaceHomeFromDirectory(
    userId: string,
    scheduleId: string,
    sourceDir: string,
    locale: UiLocale = "zh",
  ): ScheduleFileEntry[] {
    this.get(userId, scheduleId, locale);
    const source = path.resolve(sourceDir);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(source);
    } catch {
      throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
    }
    assertRegularTreeWithinLimits(source, locale);
    replaceTree(source, this.homeRoot(userId, scheduleId));
    return this.listFiles(userId, scheduleId);
  }

  /** 用已校验的会话文件快照整树替换任务 `home/`（旧 workspaceFiles 兼容）。 */
  replaceHomeFromFiles(
    userId: string,
    scheduleId: string,
    files: readonly { sourceAbsPath: string; targetRelPath: string }[],
    locale: UiLocale = "zh",
  ): ScheduleFileEntry[] {
    this.get(userId, scheduleId, locale);
    const home = this.homeRoot(userId, scheduleId);
    const temp = `${home}.${process.pid}.${Date.now()}.tmp`;
    fs.rmSync(temp, { recursive: true, force: true });
    fs.mkdirSync(temp, { recursive: true });
    try {
      for (const file of files) {
        const target = path.resolve(temp, normalizeScheduleBundlePath(file.targetRelPath, locale));
        if (!isInside(temp, target) || target === temp) {
          throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
        }
        copyTreeOrFile(file.sourceAbsPath, target);
      }
      assertRegularTreeWithinLimits(temp, locale);
      replaceTree(temp, home);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
    return this.listFiles(userId, scheduleId);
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
                outcome: "failed",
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
    outcome?: "completed" | "failed" | "skipped" | "attention";
    summary: string | null;
    error: string | null;
    finishedAt: string;
  }> {
    const out: Array<{
      scheduleId: string;
      scheduleTitle: string;
      runId: string;
      status: "completed" | "failed";
      outcome?: "completed" | "failed" | "skipped" | "attention";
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
          ...(run.outcome ? { outcome: run.outcome } : {}),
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

function isDirectoryEmpty(root: string): boolean {
  if (!fs.existsSync(root)) return true;
  try {
    return fs.readdirSync(root).length === 0;
  } catch {
    return true;
  }
}

function copyTree(source: string, destination: string): void {
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    copyTreeOrFile(path.join(source, entry.name), path.join(destination, entry.name));
  }
}

function copyTreeOrFile(source: string, destination: string): void {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) {
    throw new ScheduleError("任务文件不能包含符号链接", 400);
  }
  if (stat.isDirectory()) {
    copyTree(source, destination);
    return;
  }
  if (stat.isFile()) {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination);
    return;
  }
  throw new ScheduleError("任务文件类型不受支持", 400);
}

function replaceTree(source: string, destination: string): void {
  const temp = `${destination}.${process.pid}.${Date.now()}.replace`;
  fs.rmSync(temp, { recursive: true, force: true });
  try {
    copyTree(source, temp);
    fs.rmSync(destination, { recursive: true, force: true });
    fs.renameSync(temp, destination);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function assertRegularTreeWithinLimits(root: string, locale: UiLocale): void {
  let count = 0;
  let totalBytes = 0;
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) {
        throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
      }
      if (stat.isDirectory()) {
        walk(full);
        continue;
      }
      if (!stat.isFile() || stat.size > MAX_SCHEDULE_SINGLE_FILE_BYTES) {
        throw new ScheduleError(t("schedule.fileTooLarge", locale), 400);
      }
      count += 1;
      totalBytes += stat.size;
      if (count > MAX_SCHEDULE_FILES || totalBytes > MAX_SCHEDULE_TOTAL_FILES_BYTES) {
        throw new ScheduleError(
          count > MAX_SCHEDULE_FILES
            ? t("schedule.fileLimitExceeded", locale)
            : t("schedule.fileTooLarge", locale),
          400,
        );
      }
    }
  };
  walk(root);
}

function validateCreatedBy(createdBy: ScheduleCreatedBy): ScheduleCreatedBy {
  if (!createdBy || typeof createdBy !== "object") {
    throw new ScheduleError("无效的任务创建归因", 400);
  }
  if (
    createdBy.kind !== "agent" &&
    createdBy.kind !== "user" &&
    createdBy.kind !== "template"
  ) {
    throw new ScheduleError("无效的任务创建归因", 400);
  }
  const agentId = typeof createdBy.agentId === "string" ? createdBy.agentId.trim() : "";
  return {
    kind: createdBy.kind,
    ...(agentId ? { agentId: assertSafeId(agentId, "createdBy.agentId") } : {}),
  };
}

/** 展示挂靠可选。未传视为不挂靠；传入则必须是合法数组。 */
function validateLinkedSurfaces(
  linkedSurfaces: readonly ScheduleLinkedSurface[] | undefined,
): ScheduleLinkedSurface[] {
  if (linkedSurfaces === undefined) return [];
  if (!Array.isArray(linkedSurfaces)) {
    throw new ScheduleError("无效的任务展示挂靠", 400);
  }
  const out: ScheduleLinkedSurface[] = [];
  const seen = new Set<string>();
  for (const surface of linkedSurfaces) {
    if (!surface || typeof surface !== "object") {
      throw new ScheduleError("无效的任务展示挂靠", 400);
    }
    const normalized =
      surface.type === "agent"
        ? ({ type: "agent", agentId: assertSafeId(surface.agentId ?? "", "linkedSurfaces.agentId") } as const)
        : surface.type === "group"
          ? ({ type: "group", groupId: assertSafeId(surface.groupId ?? "", "linkedSurfaces.groupId") } as const)
          : null;
    if (!normalized) throw new ScheduleError("无效的任务展示挂靠", 400);
    const key = `${normalized.type}:${normalized.type === "agent" ? normalized.agentId : normalized.groupId}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(normalized);
    }
  }
  return out;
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

function copyTaskTrigger(trigger: TaskTrigger): TaskTrigger {
  if (trigger.type === "manual") return { type: "manual" };
  if (trigger.type === "condition") {
    return { type: "condition", command: trigger.command, interval: trigger.interval };
  }
  return {
    type: "schedule",
    kind: trigger.kind,
    expr: trigger.expr,
    timezone: trigger.timezone,
  };
}

function taskTriggerToScheduleTrigger(trigger: unknown): ScheduleTrigger {
  if (!trigger || typeof trigger !== "object" || Array.isArray(trigger)) {
    throw new ScheduleError("自动任务触发规则不正确", 400);
  }
  const record = trigger as Record<string, unknown>;
  if (record.type === "manual") return { kind: "manual" };
  if (
    record.type === "condition" &&
    typeof record.command === "string" &&
    typeof record.interval === "string"
  ) {
    return { kind: "condition", command: record.command, interval: record.interval };
  }
  if (
    record.type === "schedule" &&
    (record.kind === "cron" || record.kind === "interval") &&
    typeof record.expr === "string" &&
    typeof record.timezone === "string"
  ) {
    return { kind: record.kind, expr: record.expr, timezone: record.timezone };
  }
  throw new ScheduleError("自动任务触发规则不正确", 400);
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
