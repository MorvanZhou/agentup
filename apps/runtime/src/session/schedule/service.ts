import fs from "node:fs";
import path from "node:path";

import { t, type UiLocale } from "../../i18n/index.js";
import { PERSONAL_ASSISTANT_ID } from "../../local/assistant/personal-assistant.js";
import { GroupStore } from "../group/store.js";
import { groupDirPath, groupWorkspaceRoot } from "../group/workspace.js";
import { isInside, readProjectRoots } from "../workspace/project-roots.js";
import { runConditionProbe } from "./condition-probe.js";
import {
  computeEarliestConditionNextAt,
  computeEarliestNextRunAt,
  conditionTriggersOf,
} from "./cron.js";
import {
  executeScheduledRun,
  executeScheduledScriptRun,
  platformTaskHostVisit,
  resolveScheduleFixedModel,
  type ScheduleRunExecutionInput,
  type ScheduleRunExecutionResult,
  type ScheduleScriptExecutionInput,
  type ScheduleVisitResolverDeps,
} from "./runner.js";
import { ScheduleStore, type CreateScheduleInput, type UpdateScheduleInput } from "./store.js";
import type { ImportTaskTemplateOptions } from "./task-template.js";
import {
  executeScheduledThreadRun,
  type ScheduleThreadExecutionInput,
  type ScheduleThreadRunDeps,
} from "./thread-run.js";
import {
  ScheduleError,
  normalizeScheduleProbeLog,
  type ScheduleFileEntry,
  type ScheduleLaunchTarget,
  type ScheduleProbeLog,
  type ScheduleProbeSkipReason,
  type ScheduleLinkedSurface,
  type ScheduleRecord,
  type ScheduleRunMeta,
  deriveScheduleRunOutcome,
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
  /**
   * 手动 launch_target=thread 的投递实现。
   * 生产由 LocalServer 注入 VisitChats/GroupTurns；单测可替身。
   */
  executeThreadRun?: (input: ScheduleThreadExecutionInput) => Promise<ScheduleRunExecutionResult>;
  /** 未注入 executeThreadRun 时，用 chats/groupTurns 装配默认 thread 执行器。 */
  threadRunDeps?: ScheduleThreadRunDeps;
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
  private readonly executeThreadFn: (
    input: ScheduleThreadExecutionInput,
  ) => Promise<ScheduleRunExecutionResult>;
  /** 进行中的条件探针（与 activeRuns 分开，避免和 executor 日志混在一起）。 */
  private readonly activeProbes = new Map<string, Promise<void>>();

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
    if (options.executeThreadRun) {
      this.executeThreadFn = options.executeThreadRun;
    } else if (options.threadRunDeps) {
      const deps = options.threadRunDeps;
      this.executeThreadFn = (input) => executeScheduledThreadRun(deps, input);
    } else {
      this.executeThreadFn = async () => {
        throw new ScheduleError("thread launch is not configured", 500);
      };
    }
  }

  /** 解析/校验 launch_target；非法值抛 400。 */
  static parseLaunchTarget(raw: unknown, locale: UiLocale = "zh"): ScheduleLaunchTarget | undefined {
    if (raw === undefined || raw === null || raw === "") return undefined;
    if (raw === "isolated" || raw === "thread") return raw;
    throw new ScheduleError(t("schedule.invalidLaunchTarget", locale), 400);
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

  /** 停止后台轮询并中断仍在运行的定时任务（探针会自然收尾）。 */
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
    while (this.activeRuns.size > 0 || this.activeProbes.size > 0) {
      const runPromises = [...this.activeRuns.values()].map((s) => s.promise);
      const probePromises = [...this.activeProbes.values()];
      await Promise.allSettled([...runPromises, ...probePromises]);
    }
  }

  listProbes(
    userId: string,
    scheduleId: string,
    limit = 50,
    locale: UiLocale = "zh",
  ): ScheduleProbeLog[] {
    this.store.get(userId, scheduleId, locale);
    return this.store.listProbes(userId, scheduleId, limit);
  }

  create(
    input: CreateScheduleInput & {
      stagingDir?: string;
      workspaceFiles?: readonly ScheduleWorkspaceFileSpec[];
      uploadFiles?: readonly ScheduleUploadFileInput[];
    },
  ): ScheduleRecord {
    const locale = input.locale ?? "zh";
    const created = this.store.create(input);
    try {
      if (input.stagingDir && input.workspaceFiles && input.workspaceFiles.length > 0) {
        throw new ScheduleError("暂存目录不能和旧版文件列表同时使用", 400);
      }
      if (input.stagingDir) {
        this.syncStagingDirToHome(input.userId, created.id, input.stagingDir, locale);
      } else if (input.workspaceFiles && input.workspaceFiles.length > 0) {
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
      stagingDir?: string;
      workspaceFiles?: readonly ScheduleWorkspaceFileSpec[];
      removeFiles?: readonly string[];
    },
    locale: UiLocale = "zh",
  ): ScheduleRecord {
    if (patch.stagingDir && patch.workspaceFiles && patch.workspaceFiles.length > 0) {
      throw new ScheduleError("暂存目录不能和旧版文件列表同时使用", 400);
    }
    const updated = this.store.update(userId, scheduleId, patch, locale);
    if (patch.removeFiles && patch.removeFiles.length > 0) {
      for (const rel of patch.removeFiles) {
        if (typeof rel === "string" && rel.trim()) {
          this.removeFile(userId, scheduleId, rel.trim(), locale);
        }
      }
    }
    if (patch.stagingDir) {
      this.syncStagingDirToHome(userId, scheduleId, patch.stagingDir, locale);
    } else if (patch.workspaceFiles && patch.workspaceFiles.length > 0) {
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

  exportTaskTemplateZip(
    userId: string,
    scheduleId: string,
    locale: UiLocale = "zh",
  ): { bytes: Buffer; title: string; fileCount: number } {
    return this.store.exportTaskTemplateZip(userId, scheduleId, locale);
  }

  /** 旧 JSON 模板一次性兼容。 */
  importTaskTemplate(
    userId: string,
    template: unknown,
    options: ImportTaskTemplateOptions,
  ): ScheduleRecord {
    return this.store.importTaskTemplate(userId, template, options);
  }

  importTaskTemplateZip(
    userId: string,
    bytes: Buffer,
    options: ImportTaskTemplateOptions,
  ): Promise<ScheduleRecord> {
    return this.store.importTaskTemplateZip(userId, bytes, options);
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

  /** 用会话工作区指定文件的快照整树替换任务 home/（旧 workspaceFiles 兼容）。 */
  importWorkspaceFiles(
    userId: string,
    scheduleId: string,
    specs: readonly ScheduleWorkspaceFileSpec[],
    locale: UiLocale = "zh",
  ): ScheduleFileEntry[] {
    const schedule = this.store.get(userId, scheduleId, locale);
    const { primaryCwd, allowedRoots } = this.resolveSurfaceWorkspaceRoots(
      userId,
      schedule.linkedSurfaces,
      locale,
    );

    const snapshots: Array<{ sourceAbsPath: string; targetRelPath: string }> = [];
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
      snapshots.push({ sourceAbsPath: realCandidate, targetRelPath: targetRel });
    }
    return this.store.replaceHomeFromFiles(userId, scheduleId, snapshots, locale);
  }

  /** 将受管会话的 `WORK/<slug>/` 暂存目录整树提交到任务 home/。 */
  syncStagingDirToHome(
    userId: string,
    scheduleId: string,
    stagingDir: string,
    locale: UiLocale = "zh",
  ): ScheduleFileEntry[] {
    const schedule = this.store.get(userId, scheduleId, locale);
    const { primaryCwd } = this.resolveSurfaceWorkspaceRoots(
      userId,
      schedule.linkedSurfaces,
      locale,
    );
    const raw = stagingDir.trim().replace(/\\/g, "/").replace(/\/+$/, "");
    if (!raw || raw.startsWith("/") || raw.split("/").some((part) => part === ".." || !part)) {
      throw new ScheduleError("暂存目录必须位于当前对话工作区内", 400);
    }
    const candidate = path.resolve(primaryCwd, raw);
    let stat: fs.Stats;
    let realCandidate: string;
    let realWorkspace: string;
    try {
      stat = fs.lstatSync(candidate);
      realCandidate = fs.realpathSync(candidate);
      realWorkspace = fs.realpathSync(primaryCwd);
    } catch {
      throw new ScheduleError("暂存目录不存在或无法读取", 400);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink() || !isInside(realWorkspace, realCandidate)) {
      throw new ScheduleError("暂存目录必须位于当前对话工作区内", 400);
    }
    return this.store.replaceHomeFromDirectory(userId, scheduleId, realCandidate, locale);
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

  /** 手动立即执行一次（默认独立 workspace；可选 thread 投递所属会话）。 */
  runNow(
    userId: string,
    scheduleId: string,
    options?: { now?: Date; locale?: UiLocale; launchTarget?: ScheduleLaunchTarget },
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
    const launchTarget = options?.launchTarget ?? "isolated";
    // 代码型禁止进会话线程
    if (launchTarget === "thread" && (schedule.executionMode ?? "agent") === "script") {
      throw new ScheduleError(t("schedule.threadNotForScript", locale), 400);
    }
    return this.launchRun(schedule, "manual", now, locale, launchTarget);
  }

  /**
   * 扫描已启用任务：
   * - 定时到点 → 拉起 isolated executor（忙则 skipped_busy）
   * - 条件探针到点 → 跑廉价探针；fire 才拉起 executor；日志进 probes/
   */
  async tick(now: Date = new Date()): Promise<void> {
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    for (const userId of this.store.listUserIds()) {
      for (const schedule of this.store.list(userId)) {
        if (!schedule.enabled || !schedule.unattendedAckAt) continue;
        const list =
          Array.isArray(schedule.triggers) && schedule.triggers.length > 0
            ? schedule.triggers
            : [schedule.trigger];

        let working = schedule;

        // —— 定时触发 ——
        if (working.nextRunAt) {
          const dueMs = Date.parse(working.nextRunAt);
          if (Number.isFinite(dueMs) && dueMs <= nowMs) {
            let nextRunAt: string | null = null;
            try {
              nextRunAt = computeEarliestNextRunAt(list, now);
            } catch {
              nextRunAt = null;
            }

            if (this.isRunning(userId, working.id)) {
              const runId = this.store.allocateRunId(userId, working.id);
              const skipped: ScheduleRunMeta = {
                id: runId,
                scheduleId: working.id,
                userId,
                status: "skipped_busy",
                outcome: "skipped",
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
              working = {
                ...working,
                nextRunAt,
                updatedAt: nowIso,
              };
              this.store.save(working);
            } else {
              working = {
                ...working,
                nextRunAt,
                lastRunAt: nowIso,
                lastRunStatus: "running",
                updatedAt: nowIso,
              };
              this.store.save(working);
              // 自动触发固定独立 workspace
              this.launchRun(working, "timer", now, "zh", "isolated");
            }
          }
        }

        // —— 条件探针 ——
        const conditionNextAt = working.conditionNextAt ?? null;
        if (!conditionNextAt) continue;
        const probeDueMs = Date.parse(conditionNextAt);
        if (!Number.isFinite(probeDueMs) || probeDueMs > nowMs) continue;

        const conditions = conditionTriggersOf(list);
        if (conditions.length === 0) continue;

        // executor 运行中或探针已在飞：只推进下次探针，不叠跑
        let nextConditionAt: string | null = null;
        try {
          nextConditionAt = computeEarliestConditionNextAt(list, now);
        } catch {
          nextConditionAt = null;
        }

        // executor 运行中或探针已在飞：推进下次探针并落 skipped_busy，不叠跑
        const busySkipReason: ScheduleProbeSkipReason | null = this.isRunning(userId, working.id)
          ? "executor_running"
          : this.activeProbes.has(this.slotKey(userId, working.id))
            ? "probe_in_flight"
            : null;
        if (busySkipReason) {
          working = {
            ...working,
            conditionNextAt: nextConditionAt,
            updatedAt: nowIso,
          };
          this.store.save(working);
          for (const trigger of conditions) {
            const probeId = this.store.allocateProbeId(userId, working.id);
            this.store.saveProbe(
              normalizeScheduleProbeLog({
                id: probeId,
                scheduleId: working.id,
                userId,
                command: trigger.command,
                interval: trigger.interval,
                fired: false,
                outcome: "skipped_busy",
                skipReason: busySkipReason,
                exitCode: null,
                stdout: "",
                stderr: "",
                error: null,
                startedAt: nowIso,
                finishedAt: nowIso,
              }),
            );
          }
          continue;
        }

        working = {
          ...working,
          conditionNextAt: nextConditionAt,
          updatedAt: nowIso,
        };
        this.store.save(working);

        // OR：任一条件探针 fire 即跑；本轮顺序跑完所有到期条件（通常一个）
        const key = this.slotKey(userId, working.id);
        const probePromise = (async () => {
          let fired = false;
          for (const trigger of conditions) {
            const probeId = this.store.allocateProbeId(userId, working.id);
            try {
              const result = await runConditionProbe(trigger);
              const log: ScheduleProbeLog = normalizeScheduleProbeLog({
                id: probeId,
                scheduleId: working.id,
                userId,
                command: trigger.command,
                interval: trigger.interval,
                fired: result.fired,
                outcome: result.error ? "error" : result.fired ? "fired" : "not_fired",
                exitCode: result.exitCode,
                stdout: result.stdout,
                stderr: result.stderr,
                error: result.error,
                startedAt: result.startedAt,
                finishedAt: result.finishedAt,
              });
              this.store.saveProbe(log);
              if (result.fired) fired = true;
            } catch (err) {
              const finishedAt = new Date().toISOString();
              this.store.saveProbe(
                normalizeScheduleProbeLog({
                  id: probeId,
                  scheduleId: working.id,
                  userId,
                  command: trigger.command,
                  interval: trigger.interval,
                  fired: false,
                  outcome: "error",
                  exitCode: null,
                  stdout: "",
                  stderr: "",
                  error: err instanceof Error ? err.message : "probe failed",
                  startedAt: nowIso,
                  finishedAt,
                }),
              );
            }
          }
          if (fired && !this.isRunning(userId, working.id)) {
            const latest = this.store.get(userId, working.id, "zh");
            const advanced: ScheduleRecord = {
              ...latest,
              lastRunAt: new Date().toISOString(),
              lastRunStatus: "running",
              updatedAt: new Date().toISOString(),
            };
            this.store.save(advanced);
            this.launchRun(advanced, "timer", new Date(), "zh", "isolated");
          }
        })().finally(() => {
          this.activeProbes.delete(key);
        });
        this.activeProbes.set(key, probePromise);
      }
    }
  }

  private launchRun(
    schedule: ScheduleRecord,
    triggerSource: "timer" | "manual",
    now: Date,
    locale: UiLocale,
    launchTarget: ScheduleLaunchTarget = "isolated",
  ): ScheduleRunMeta {
    // 定时路径兜底：永不进 thread
    const effectiveTarget: ScheduleLaunchTarget =
      triggerSource === "timer" ? "isolated" : launchTarget;
    const meta = this.store.createRun({
      userId: schedule.userId,
      scheduleId: schedule.id,
      triggerSource,
      startedAt: now.toISOString(),
      launchTarget: effectiveTarget,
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

    // 先占槽再启动。异步函数若在第一次 await 前就失败，finally 会删槽；
    // 若先创建 promise 再 set，已结束的 promise 会被塞回槽里，waitForIdle 会空转。
    const slot: ActiveRunSlot = {
      runId,
      userId: schedule.userId,
      abortController,
      promise: Promise.resolve(),
    };
    this.activeRuns.set(key, slot);
    slot.promise = (async () => {
      let resolvedRef = meta.modelRef;
      try {
        const isScript = (schedule.executionMode ?? "agent") === "script";
        let result: ScheduleRunExecutionResult;
        if (effectiveTarget === "thread") {
          // 会话投递：不建隔离 workspace；代码型已在 runNow 拦截
          result = await this.executeThreadFn({
            schedule,
            runId,
            signal: abortController.signal,
            locale,
          });
          if (result.modelRef !== undefined) resolvedRef = result.modelRef;
        } else if (isScript) {
          // 纯脚本直跑：cwd 是任务常驻 home/，run workspace 仅保留运行元数据与产物协议。
          // code executor 的 cwd 是 task home；展示挂靠（含群）不参与执行校验。
          const bundledFiles = this.store.listFiles(schedule.userId, schedule.id);
          result = await this.executeScriptFn({
            schedule,
            runId,
            workspaceDir,
            homeDir: this.store.homeRoot(schedule.userId, schedule.id),
            bundledFiles,
            signal: abortController.signal,
            locale,
          });
          resolvedRef = null;
        } else {
          // 真·无 Visit 包：空 task-host，不解析挂靠 Agent / 私人助理，不物化 .pi。
          // 固定 Provider 才能跑；inherit 在 resolveScheduleFixedModel 里直接失败。
          const visit = platformTaskHostVisit(this.resolverDeps.userDataRoot, schedule.userId);
          const { ref, config: model } = resolveScheduleFixedModel(
            this.resolverDeps,
            schedule,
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
        const outcome = deriveScheduleRunOutcome({
          status,
          needsAttention: result.needsAttention,
        });
        const finalMeta: ScheduleRunMeta = {
          ...meta,
          status,
          ...(outcome ? { outcome } : {}),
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
          outcome: "failed",
          summary: null,
          error: message,
          modelRef: resolvedRef,
          artifacts,
          finishedAt,
        };
        this.finalizeRunSafe(schedule.userId, schedule.id, finalMeta);
      } finally {
        if (this.activeRuns.get(key)?.runId === runId) this.activeRuns.delete(key);
      }
    })();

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

  /**
   * 把会话文件收进任务 home 时，工作区跟展示挂靠走：
   * 群挂靠用群工作区，Agent 挂靠用该 Agent 的 cwd，都没有则用私人助理。
   * 挂靠不决定谁来执行。
   */
  private resolveSurfaceWorkspaceRoots(
    userId: string,
    surfaces: readonly ScheduleLinkedSurface[],
    locale: UiLocale,
  ): { primaryCwd: string; allowedRoots: string[] } {
    const userDataRoot = this.resolverDeps.userDataRoot;
    const group = surfaces.find((surface) => surface.type === "group");
    if (group?.type === "group") {
      try {
        const wsRoot = groupWorkspaceRoot(userDataRoot, userId, group.groupId);
        const gDir = groupDirPath(userDataRoot, userId, group.groupId);
        const projectRoots = readProjectRoots(gDir, "group");
        return {
          primaryCwd: wsRoot,
          allowedRoots: [wsRoot, ...projectRoots],
        };
      } catch {
        throw new ScheduleError(t("schedule.groupUnavailable", locale), 400);
      }
    }
    const agent = surfaces.find((surface) => surface.type === "agent");
    const agentId = agent?.type === "agent" ? agent.agentId : PERSONAL_ASSISTANT_ID;
    const visitRoot =
      agentId === PERSONAL_ASSISTANT_ID
        ? path.join(userDataRoot, "users", userId, "personal-assistant")
        : path.join(userDataRoot, "users", userId, "agents", agentId);
    const primaryCwd = path.join(visitRoot, "cwd");
    const projectRoots = readProjectRoots(
      visitRoot,
      agentId === PERSONAL_ASSISTANT_ID ? "personal" : "agent",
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
