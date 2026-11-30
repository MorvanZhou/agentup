import fs from "node:fs";
import path from "node:path";

import { t, type UiLocale } from "../../i18n/index.js";
import { shortId } from "../../ids/short-id.js";
import { computeNextRunAt, defaultLocalTimezone, validateScheduleTrigger } from "./cron.js";
import {
  ScheduleError,
  type ScheduleArtifactEntry,
  type ScheduleModelSpec,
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
  prompt: string;
  trigger: ScheduleTrigger;
  model?: ScheduleModelSpec;
  unattendedAck: boolean;
  now?: Date;
  locale?: UiLocale;
};

export type UpdateScheduleInput = {
  title?: string;
  enabled?: boolean;
  scope?: ScheduleScope;
  prompt?: string;
  trigger?: ScheduleTrigger;
  model?: ScheduleModelSpec;
  now?: Date;
};

export class ScheduleStore {
  constructor(private readonly userDataRoot: string) {}

  schedulesRoot(userId: string): string {
    return path.join(this.userDataRoot, "users", assertSafeId(userId, "userId"), ".runtime", "schedules");
  }

  scheduleDir(userId: string, scheduleId: string): string {
    return path.join(this.schedulesRoot(userId), assertSafeId(scheduleId, "scheduleId"));
  }

  scheduleFile(userId: string, scheduleId: string): string {
    return path.join(this.scheduleDir(userId, scheduleId), "schedule.json");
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

  listUserIds(): string[] {
    const usersDir = path.join(this.userDataRoot, "users");
    if (!fs.existsSync(usersDir)) return [];
    const out: string[] = [];
    for (const entry of fs.readdirSync(usersDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !SAFE_ID_RE.test(entry.name)) continue;
      if (fs.existsSync(path.join(usersDir, entry.name, ".runtime", "schedules"))) {
        out.push(entry.name);
      }
    }
    return out;
  }

  create(input: CreateScheduleInput): ScheduleRecord {
    const locale = input.locale ?? "zh";
    if (input.unattendedAck !== true) {
      throw new ScheduleError(t("schedule.unattendedAckRequired", locale), 400);
    }
    const title = input.title.trim();
    if (!title) throw new ScheduleError("任务标题不能为空", 400);
    if (title.length > 120) throw new ScheduleError("任务标题不能超过 120 个字符", 400);
    const prompt = input.prompt.trim();
    if (!prompt) throw new ScheduleError("任务指令不能为空", 400);
    if (prompt.length > 32_000) throw new ScheduleError("任务指令过长", 400);

    const scope = validateScope(input.scope);
    const trigger = validateScheduleTrigger({
      kind: input.trigger.kind,
      expr: input.trigger.expr,
      timezone: input.trigger.timezone || defaultLocalTimezone(),
    });
    const model = validateModelSpec(input.model ?? { mode: "inherit" });
    const enabled = input.enabled !== false;
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();

    const id = this.allocateScheduleId(input.userId);
    const record: ScheduleRecord = {
      id,
      userId: assertSafeId(input.userId, "userId"),
      title,
      enabled,
      scope,
      prompt,
      trigger,
      model,
      unattendedAckAt: nowIso,
      nextRunAt: enabled ? computeNextRunAt(trigger, now) : null,
      lastRunAt: null,
      lastRunStatus: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.save(record);
    return record;
  }

  get(userId: string, scheduleId: string, locale: UiLocale = "zh"): ScheduleRecord {
    const file = this.scheduleFile(userId, scheduleId);
    if (!fs.existsSync(file)) {
      throw new ScheduleError(t("schedule.notFound", locale), 404);
    }
    const parsed = readJsonSafe<ScheduleRecord>(file);
    if (!parsed) {
      throw new ScheduleError(t("schedule.notFound", locale), 404);
    }
    return parsed;
  }

  list(
    userId: string,
    filter?: { agentId?: string; groupId?: string },
  ): ScheduleRecord[] {
    const root = this.schedulesRoot(userId);
    if (!fs.existsSync(root)) return [];
    const items: ScheduleRecord[] = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !SAFE_ID_RE.test(entry.name)) continue;
      const file = path.join(root, entry.name, "schedule.json");
      const rec = readJsonSafe<ScheduleRecord>(file);
      if (!rec) continue;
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

    let prompt = current.prompt;
    if (patch.prompt !== undefined) {
      prompt = patch.prompt.trim();
      if (!prompt) throw new ScheduleError("任务指令不能为空", 400);
      if (prompt.length > 32_000) throw new ScheduleError("任务指令过长", 400);
    }

    const scope = patch.scope !== undefined ? validateScope(patch.scope) : current.scope;
    const triggerChanged = patch.trigger !== undefined;
    const trigger = triggerChanged
      ? validateScheduleTrigger({
          kind: patch.trigger!.kind,
          expr: patch.trigger!.expr,
          timezone: patch.trigger!.timezone || current.trigger.timezone || defaultLocalTimezone(),
        })
      : current.trigger;
    const model = patch.model !== undefined ? validateModelSpec(patch.model) : current.model;
    const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled;

    let nextRunAt = current.nextRunAt;
    if (!enabled) {
      nextRunAt = null;
    } else if (
      !current.enabled ||
      triggerChanged ||
      !nextRunAt ||
      Date.parse(nextRunAt) <= now.getTime()
    ) {
      nextRunAt = computeNextRunAt(trigger, now);
    }

    const updated: ScheduleRecord = {
      ...current,
      title,
      enabled,
      scope,
      prompt,
      trigger,
      model,
      nextRunAt,
      updatedAt: nowIso,
    };
    this.save(updated);
    return updated;
  }

  save(record: ScheduleRecord): void {
    atomicWriteJson(this.scheduleFile(record.userId, record.id), record);
  }

  delete(userId: string, scheduleId: string, locale: UiLocale = "zh"): void {
    const dir = this.scheduleDir(userId, scheduleId);
    if (!fs.existsSync(dir)) {
      throw new ScheduleError(t("schedule.notFound", locale), 404);
    }
    fs.rmSync(dir, { recursive: true, force: true });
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
  }): ScheduleRunMeta {
    const startedAt = input.startedAt ?? new Date().toISOString();
    const id = this.allocateRunId(input.userId, input.scheduleId);
    const meta: ScheduleRunMeta = {
      id,
      scheduleId: input.scheduleId,
      userId: input.userId,
      status: "running",
      triggerSource: input.triggerSource,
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
        if (record.enabled) {
          if (!nextRunAt || Date.parse(nextRunAt) <= now.getTime()) {
            try {
              nextRunAt = computeNextRunAt(record.trigger, now);
              dirtyRecord = true;
            } catch {
              nextRunAt = null;
              dirtyRecord = true;
            }
          }
        } else if (nextRunAt !== null) {
          nextRunAt = null;
          dirtyRecord = true;
        }

        if (dirtyRecord) {
          this.save({
            ...record,
            lastRunStatus: nextStatus,
            nextRunAt,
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
    return out;
  }

  private allocateScheduleId(userId: string): string {
    for (let i = 0; i < 16; i += 1) {
      const id = shortId();
      if (!fs.existsSync(this.scheduleDir(userId, id))) return id;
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

function readJsonSafe<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}
