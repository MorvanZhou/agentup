import fs from "node:fs";
import path from "node:path";

import { t, type UiLocale } from "../../i18n/index.js";
import { PERSONAL_ASSISTANT_ID } from "../../local/assistant/personal-assistant.js";
import { GroupStore } from "../group/store.js";
import { groupDirPath, groupWorkspaceRoot } from "../group/workspace.js";
import { isInside, readProjectRoots } from "../workspace/project-roots.js";
import { computeNextRunAt } from "./cron.js";
import {
  executeScheduledRun,
  executeScheduledScriptRun,
  resolveScheduleExecutorVisit,
  resolveScheduleModel,
  type ScheduleRunExecutionInput,
  type ScheduleRunExecutionResult,
  type ScheduleScriptExecutionInput,
  type ScheduleVisitResolverDeps,
} from "./runner.js";
import { ScheduleStore, type CreateScheduleInput, type UpdateScheduleInput } from "./store.js";
import {
  ScheduleError,
  type ScheduleFileEntry,
  type ScheduleRecord,
  type ScheduleRunMeta,
  type ScheduleScope,
  type ScheduleUploadFileInput,
  type ScheduleWorkspaceFileSpec,
} from "./types.js";

const DEFAULT_TICK_MS = 10_000;

export type ScheduleServiceOptions = {
  userDataRoot: string;
  store?: ScheduleStore;
  backendUrl?: string;
  tokens?: Map<string, string>;
  groupStore?: GroupStore;
  tickMs?: number;
  /** 可选注入自定义执行器（用于单元测试或替身）。 */
  executeRun?: (input: ScheduleRunExecutionInput) => Promise<ScheduleRunExecutionResult>;
  /** 可选注入自定义纯脚本执行器（用于单元测试或替身）。 */
  executeScriptRun?: (input: ScheduleScriptExecutionInput) => Promise<ScheduleRunExecutionResult>;
};

type ActiveRunSlot = {
  runId: string;
  userId: string;
  abortController: AbortController;
  promise: Promise<void>;
};

export class ScheduleService {
  readonly store: ScheduleStore;
  private readonly tickMs: number;
  private readonly activeRuns = new Map<string, ActiveRunSlot>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly tokens: Map<string, string>;
  private readonly resolverDeps: ScheduleVisitResolverDeps;
  private readonly executeFn: (input: ScheduleRunExecutionInput) => Promise<ScheduleRunExecutionResult>;
  private readonly executeScriptFn: (
    input: ScheduleScriptExecutionInput,
  ) => Promise<ScheduleRunExecutionResult>;

  constructor(options: ScheduleServiceOptions) {
    this.store = options.store ?? new ScheduleStore(options.userDataRoot);
    this.tickMs = options.tickMs ?? DEFAULT_TICK_MS;
    this.tokens = options.tokens ?? new Map<string, string>();
    const groupStore = options.groupStore ?? new GroupStore(options.userDataRoot);
    this.resolverDeps = {
      userDataRoot: options.userDataRoot,
      backendUrl: options.backendUrl ?? "",
      tokens: this.tokens,
      groupStore,
    };
    this.executeFn =
      options.executeRun ??
      ((input) => executeScheduledRun({ userDataRoot: options.userDataRoot }, input));
    this.executeScriptFn =
      options.executeScriptRun ?? ((input) => executeScheduledScriptRun(input));
  }

  bindAuth(userId: string, token: string): void {
    const trimmed = token.trim();
    if (!trimmed || trimmed === "guest") return;
    this.tokens.set(userId, trimmed);
  }

  /** 启动后台定时轮询（先执行一次恢复与漏跑 skip）。 */
  start(now: Date = new Date()): void {
    this.store.recoverStartup(now);
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickMs);
    this.timer.unref?.();
  }

  /** 停止后台轮询并中断仍在运行的定时任务。 */
  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    for (const slot of this.activeRuns.values()) {
      slot.abortController.abort();
    }
    await this.waitForIdle();
  }

  async waitForIdle(): Promise<void> {
    while (this.activeRuns.size > 0) {
      const promises = [...this.activeRuns.values()].map((s) => s.promise);
      await Promise.allSettled(promises);
    }
  }

  create(
    input: CreateScheduleInput & {
      workspaceFiles?: readonly ScheduleWorkspaceFileSpec[];
      uploadFiles?: readonly ScheduleUploadFileInput[];
    },
  ): ScheduleRecord {
    const locale = input.locale ?? "zh";
    this.assertGroupScopeValid(input.userId, input.scope, locale);
    const created = this.store.create(input);
    try {
      if (input.workspaceFiles && input.workspaceFiles.length > 0) {
        this.importWorkspaceFiles(input.userId, created.id, input.workspaceFiles, locale);
      }
      if (input.uploadFiles && input.uploadFiles.length > 0) {
        this.addUploadFiles(input.userId, created.id, input.uploadFiles, locale);
      }
      return created;
    } catch (err) {
      try {
        this.store.delete(input.userId, created.id, locale);
      } catch {
        // ignore rollback cleanup error
      }
      throw err;
    }
  }

  update(
    userId: string,
    scheduleId: string,
    patch: UpdateScheduleInput & {
      workspaceFiles?: readonly ScheduleWorkspaceFileSpec[];
      removeFiles?: readonly string[];
    },
    locale: UiLocale = "zh",
  ): ScheduleRecord {
    if (patch.scope) {
      this.assertGroupScopeValid(userId, patch.scope, locale);
    }
    const updated = this.store.update(userId, scheduleId, patch, locale);
    if (patch.removeFiles && patch.removeFiles.length > 0) {
      for (const rel of patch.removeFiles) {
        if (typeof rel === "string" && rel.trim()) {
          this.removeFile(userId, scheduleId, rel.trim(), locale);
        }
      }
    }
    if (patch.workspaceFiles && patch.workspaceFiles.length > 0) {
      this.importWorkspaceFiles(userId, scheduleId, patch.workspaceFiles, locale);
    }
    if (!updated.enabled) {
      const running = this.activeRuns.get(this.slotKey(userId, scheduleId));
      running?.abortController.abort();
    }
    return updated;
  }

  delete(userId: string, scheduleId: string, locale: UiLocale = "zh"): void {
    const running = this.activeRuns.get(this.slotKey(userId, scheduleId));
    running?.abortController.abort();
    this.store.delete(userId, scheduleId, locale);
  }

  get(userId: string, scheduleId: string, locale: UiLocale = "zh"): ScheduleRecord {
    return this.store.get(userId, scheduleId, locale);
  }

  list(userId: string, filter?: { agentId?: string; groupId?: string }): ScheduleRecord[] {
    return this.store.list(userId, filter);
  }

  listRuns(userId: string, scheduleId: string, limit = 50, locale: UiLocale = "zh"): ScheduleRunMeta[] {
    this.store.get(userId, scheduleId, locale);
    return this.store.listRuns(userId, scheduleId, limit);
  }

  countRuns(userId: string, scheduleId: string): number {
    return this.store.countRuns(userId, scheduleId);
  }

  listFiles(userId: string, scheduleId: string): ScheduleFileEntry[] {
    return this.store.listFiles(userId, scheduleId);
  }

  /** 将本机上传文件（base64 或同机 sourcePath）写入任务配置文件夹 `files/`。 */
  addUploadFiles(
    userId: string,
    scheduleId: string,
    uploads: readonly ScheduleUploadFileInput[],
    locale: UiLocale = "zh",
  ): ScheduleFileEntry[] {
    this.store.get(userId, scheduleId, locale);
    for (const item of uploads) {
      const name = typeof item.name === "string" ? item.name.trim() : "";
      const sourcePath = typeof item.sourcePath === "string" ? item.sourcePath.trim() : "";
      if (sourcePath) {
        const rel = name || path.basename(sourcePath);
        this.store.copyIntoBundle(userId, scheduleId, sourcePath, rel, locale);
        continue;
      }
      const rawB64 = typeof item.contentBase64 === "string" ? stripDataUrl(item.contentBase64) : "";
      if (!name || !rawB64 || !/^[A-Za-z0-9+/=]+$/.test(rawB64)) {
        throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
      }
      const bytes = Buffer.from(rawB64, "base64");
      this.store.writeBundleFile(userId, scheduleId, name, bytes, locale);
    }
    return this.store.listFiles(userId, scheduleId);
  }

  /**
   * 从任务所属会话的受管工作区（及已授权 `project_roots`）快照导入依赖文件或子目录到 `files/`。
   * 严格拒绝越界路径与符号链接。
   */
  importWorkspaceFiles(
    userId: string,
    scheduleId: string,
    specs: readonly ScheduleWorkspaceFileSpec[],
    locale: UiLocale = "zh",
  ): ScheduleFileEntry[] {
    const schedule = this.store.get(userId, scheduleId, locale);
    const { primaryCwd, allowedRoots } = this.resolveScopeWorkspaceRoots(userId, schedule.scope, locale);

    for (const spec of specs) {
      const sourceRaw = typeof spec === "string" ? spec : spec.sourcePath;
      const targetRaw = typeof spec === "string" ? undefined : spec.targetPath;
      if (typeof sourceRaw !== "string" || !sourceRaw.trim()) {
        throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
      }
      const trimmedSource = sourceRaw.trim();
      const candidateAbs = path.resolve(primaryCwd, trimmedSource);

      let lstat: fs.Stats;
      try {
        lstat = fs.lstatSync(candidateAbs);
      } catch {
        throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
      }
      if (lstat.isSymbolicLink()) {
        throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
      }

      let realCandidate: string;
      try {
        realCandidate = fs.realpathSync(candidateAbs);
      } catch {
        throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
      }

      const permitted = allowedRoots.some((root) => {
        let realRoot: string;
        try {
          realRoot = fs.realpathSync(root);
        } catch {
          realRoot = path.resolve(root);
        }
        return isInside(realRoot, realCandidate);
      });
      if (!permitted) {
        throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
      }

      const targetRel =
        targetRaw && targetRaw.trim() ? targetRaw.trim() : path.basename(candidateAbs);
      this.store.copyIntoBundle(userId, scheduleId, realCandidate, targetRel, locale);
    }

    return this.store.listFiles(userId, scheduleId);
  }

  removeFile(
    userId: string,
    scheduleId: string,
    relPath: string,
    locale: UiLocale = "zh",
  ): ScheduleFileEntry[] {
    this.store.deleteFile(userId, scheduleId, relPath, locale);
    return this.store.listFiles(userId, scheduleId);
  }

  getRun(
    userId: string,
    scheduleId: string,
    runId: string,
    locale: UiLocale = "zh",
  ): ScheduleRunMeta {
    this.store.get(userId, scheduleId, locale);
    return this.store.getRun(userId, scheduleId, runId, locale);
  }

  isRunning(userId: string, scheduleId: string): boolean {
    return this.activeRuns.has(this.slotKey(userId, scheduleId));
  }

  runningScheduleIds(userId: string): string[] {
    const ids: string[] = [];
    for (const [key, slot] of this.activeRuns.entries()) {
      if (slot.userId === userId) {
        const parts = key.split(":");
        if (parts[1]) ids.push(parts[1]);
      }
    }
    return ids;
  }

  consumePulse(userId: string): {
    runningIds: string[];
    recentFinished: ReturnType<ScheduleStore["consumeFinishedRunNotices"]>;
  } {
    return {
      runningIds: this.runningScheduleIds(userId),
      recentFinished: this.store.consumeFinishedRunNotices(userId),
    };
  }

  /** 手动立即执行一次独立 run（不影响已有 cron 周期，除非原本过期）。 */
  runNow(
    userId: string,
    scheduleId: string,
    options?: { now?: Date; locale?: UiLocale },
  ): ScheduleRunMeta {
    const locale = options?.locale ?? "zh";
    const now = options?.now ?? new Date();
    const schedule = this.store.get(userId, scheduleId, locale);
    if (!schedule.unattendedAckAt) {
      throw new ScheduleError(t("schedule.unattendedAckRequired", locale), 400);
    }
    if (this.isRunning(userId, scheduleId)) {
      throw new ScheduleError(t("schedule.alreadyRunning", locale), 409);
    }
    return this.launchRun(schedule, "manual", now, locale);
  }

  /**
   * 扫描所有已启用且到达 `nextRunAt` 的任务：
   * - 若该任务上一轮仍在执行中，记录一条 `skipped_busy` 并推进 `nextRunAt`
   * - 否则推进 `nextRunAt` 并异步拉起新 run
   */
  async tick(now: Date = new Date()): Promise<void> {
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    for (const userId of this.store.listUserIds()) {
      for (const schedule of this.store.list(userId)) {
        if (!schedule.enabled || !schedule.nextRunAt) continue;
        if (!schedule.unattendedAckAt) continue;
        const dueMs = Date.parse(schedule.nextRunAt);
        if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;

        let nextRunAt: string | null = null;
        try {
          nextRunAt = computeNextRunAt(schedule.trigger, now);
        } catch {
          nextRunAt = null;
        }

        if (this.isRunning(userId, schedule.id)) {
          const runId = this.store.allocateRunId(userId, schedule.id);
          const skipped: ScheduleRunMeta = {
            id: runId,
            scheduleId: schedule.id,
            userId,
            status: "skipped_busy",
            triggerSource: "timer",
            summary: null,
            error: t("schedule.skippedBusy", "zh"),
            modelRef: null,
            artifacts: [],
            notified: true,
            startedAt: nowIso,
            finishedAt: nowIso,
          };
          this.store.saveRun(skipped);
          this.store.save({
            ...schedule,
            nextRunAt,
            updatedAt: nowIso,
          });
          continue;
        }

        const advanced: ScheduleRecord = {
          ...schedule,
          nextRunAt,
          lastRunAt: nowIso,
          lastRunStatus: "running",
          updatedAt: nowIso,
        };
        this.store.save(advanced);
        this.launchRun(advanced, "timer", now, "zh");
      }
    }
  }

  private launchRun(
    schedule: ScheduleRecord,
    triggerSource: "timer" | "manual",
    now: Date,
    locale: UiLocale,
  ): ScheduleRunMeta {
    const meta = this.store.createRun({
      userId: schedule.userId,
      scheduleId: schedule.id,
      triggerSource,
      startedAt: now.toISOString(),
    });
    const runId = meta.id;

    if (triggerSource === "manual") {
      this.store.save({
        ...schedule,
        lastRunAt: meta.startedAt,
        lastRunStatus: "running",
        updatedAt: meta.startedAt,
      });
    }

    const key = this.slotKey(schedule.userId, schedule.id);
    const abortController = new AbortController();
    const workspaceDir = this.store.runWorkspaceDir(schedule.userId, schedule.id, runId);
    const sessionDir = this.store.runSessionsDir(schedule.userId, schedule.id, runId);

    const promise = (async () => {
      let resolvedRef = meta.modelRef;
      try {
        const isScript = (schedule.executionMode ?? "agent") === "script";
        let result: ScheduleRunExecutionResult;
        if (isScript) {
          // 纯脚本直跑：仅校验归属群/Agent 合法性并准备隔离工作区，零模型解析、零 LLM 调用
          if (schedule.scope.type === "group") {
            this.assertGroupScopeValid(schedule.userId, schedule.scope, locale);
          }
          const bundledFiles = this.store.stageFilesIntoRunWorkspace(
            schedule.userId,
            schedule.id,
            runId,
          );
          result = await this.executeScriptFn({
            schedule,
            runId,
            workspaceDir,
            bundledFiles,
            signal: abortController.signal,
            locale,
          });
          resolvedRef = null;
        } else {
          const visit = await resolveScheduleExecutorVisit(this.resolverDeps, schedule, locale);
          const { ref, config: model } = resolveScheduleModel(
            this.resolverDeps,
            schedule,
            visit,
            locale,
          );
          resolvedRef = ref;
          const bundledFiles = this.store.stageFilesIntoRunWorkspace(
            schedule.userId,
            schedule.id,
            runId,
          );
          result = await this.executeFn({
            schedule,
            visit,
            model,
            modelRef: ref,
            runId,
            workspaceDir,
            sessionDir,
            bundledFiles,
            signal: abortController.signal,
            locale,
          });
        }
        const finishedAt = new Date().toISOString();
        const artifacts = this.store.collectRunArtifacts(schedule.userId, schedule.id, runId);
        const status = result.error ? "failed" : "completed";
        const finalMeta: ScheduleRunMeta = {
          ...meta,
          status,
          summary: result.summary || null,
          error: result.error ?? null,
          modelRef: result.modelRef === undefined ? resolvedRef : result.modelRef,
          artifacts,
          finishedAt,
        };
        this.finalizeRunSafe(schedule.userId, schedule.id, finalMeta);
      } catch (err) {
        const finishedAt = new Date().toISOString();
        const artifacts = this.store.collectRunArtifacts(schedule.userId, schedule.id, runId);
        const message = err instanceof Error && err.message ? err.message : "定时任务执行异常";
        const finalMeta: ScheduleRunMeta = {
          ...meta,
          status: "failed",
          summary: null,
          error: message,
          modelRef: resolvedRef,
          artifacts,
          finishedAt,
        };
        this.finalizeRunSafe(schedule.userId, schedule.id, finalMeta);
      } finally {
        this.activeRuns.delete(key);
      }
    })();

    this.activeRuns.set(key, {
      runId,
      userId: schedule.userId,
      abortController,
      promise,
    });
    return meta;
  }

  private finalizeRunSafe(userId: string, scheduleId: string, finalMeta: ScheduleRunMeta): void {
    try {
      const current = this.store.get(userId, scheduleId);
      this.store.saveRun(finalMeta);
      this.store.save({
        ...current,
        lastRunStatus: finalMeta.status,
        updatedAt: finalMeta.finishedAt ?? new Date().toISOString(),
      });
    } catch {
      // 任务运行中已被删除，不复活目录
    }
  }

  private assertGroupScopeValid(
    userId: string,
    scope: CreateScheduleInput["scope"],
    locale: UiLocale = "zh",
  ): void {
    if (scope.type !== "group") return;
    let room;
    try {
      room = this.resolverDeps.groupStore.get(userId, scope.groupId, "current");
    } catch {
      throw new ScheduleError(t("schedule.groupUnavailable", locale), 400);
    }
    if (!room.members.some((m) => m.agentId === scope.executorAgentId)) {
      throw new ScheduleError(t("schedule.groupUnavailable", locale), 400);
    }
  }

  private resolveScopeWorkspaceRoots(
    userId: string,
    scope: ScheduleScope,
    locale: UiLocale,
  ): { primaryCwd: string; allowedRoots: string[] } {
    const userDataRoot = this.resolverDeps.userDataRoot;
    if (scope.type === "group") {
      try {
        const wsRoot = groupWorkspaceRoot(userDataRoot, userId, scope.groupId);
        const gDir = groupDirPath(userDataRoot, userId, scope.groupId);
        const projectRoots = readProjectRoots(gDir, "group");
        return {
          primaryCwd: wsRoot,
          allowedRoots: [wsRoot, ...projectRoots],
        };
      } catch {
        throw new ScheduleError(t("schedule.groupUnavailable", locale), 400);
      }
    }
    const visitRoot =
      scope.agentId === PERSONAL_ASSISTANT_ID
        ? path.join(userDataRoot, "users", userId, "personal-assistant")
        : path.join(userDataRoot, "users", userId, "agents", scope.agentId);
    const primaryCwd = path.join(visitRoot, "cwd");
    const projectRoots = readProjectRoots(
      visitRoot,
      scope.agentId === PERSONAL_ASSISTANT_ID ? "personal" : "agent",
    );
    return {
      primaryCwd,
      allowedRoots: [primaryCwd, ...projectRoots],
    };
  }

  private slotKey(userId: string, scheduleId: string): string {
    return `${userId}:${scheduleId}`;
  }
}

function stripDataUrl(value: string): string {
  const trimmed = value.trim();
  const match = /^data:[^;]+;base64,(.+)$/s.exec(trimmed);
  return (match?.[1] ?? trimmed).replace(/\s+/g, "");
}
