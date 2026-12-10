import fs from "node:fs";
import path from "node:path";

import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionFactory } from "@earendil-works/pi-coding-agent";

import {
  defaultLocalTimezone,
  stripWrappingQuotes,
  validateScheduleTrigger,
} from "../schedule/cron.js";
import { ScheduleStore, normalizeScheduleBundlePath } from "../schedule/store.js";
import {
  MAX_SCHEDULE_FILES,
  MAX_SCHEDULE_SINGLE_FILE_BYTES,
  MAX_SCHEDULE_TOTAL_FILES_BYTES,
  formatTriggerBrief,
  isTimeTrigger,
  type ScheduleExecutionMode,
  type ScheduleRecord,
  type ScheduleTrigger,
} from "../schedule/types.js";
import { isBlockedPath, isInside } from "../workspace/project-roots.js";

/** 会话 custom entry：本回合提议的定时任务草稿（气泡脚确认卡）。 */
export const AGENTUP_SCHEDULE_PROPOSAL_CUSTOM_TYPE = "agentup-schedule-proposal";

/** 权威工具名（S7）：Tasks；旧 schedules 名一期作 alias。 */
export const LIST_TASKS_TOOL = "list_tasks";
export const LIST_TASKS_MCP_TOOL = `mcp__agentup__${LIST_TASKS_TOOL}`;
export const PROPOSE_TASK_TOOL = "propose_task";
export const PROPOSE_TASK_MCP_TOOL = `mcp__agentup__${PROPOSE_TASK_TOOL}`;

/** @deprecated 一期 alias → list_tasks */
export const LIST_SCHEDULES_TOOL = "list_schedules";
export const LIST_SCHEDULES_MCP_TOOL = `mcp__agentup__${LIST_SCHEDULES_TOOL}`;

/** @deprecated 一期 alias → propose_task */
export const PROPOSE_SCHEDULE_TOOL = "propose_schedule";
/** SDK 侧模型全名（AgentUp MCP 前缀）。 */
export const PROPOSE_SCHEDULE_MCP_TOOL = `mcp__agentup__${PROPOSE_SCHEDULE_TOOL}`;

export type ScheduleProposalAction = "create" | "update" | "delete";

export type ScheduleConversationScope =
  | { type: "agent"; agentId: string }
  | { type: "group"; groupId: string };

export type ProposedScheduleFile = {
  /** 当前会话工作区相对路径，如 "WORK/pipeline.mjs"。 */
  sourcePath: string;
  /** 确认后写入任务 `home/<bundlePath>` 的相对名（与导出包 home/ 一致）。 */
  bundlePath: string;
  size: number;
};

export type ProposedSchedule = {
  id: string;
  action?: ScheduleProposalAction;
  scheduleId?: string;
  title: string;
  executionMode?: ScheduleExecutionMode;
  command?: string;
  prompt: string;
  /** 兼容视图：首个触发器（与 triggers[0] 对齐）。 */
  trigger: ScheduleTrigger;
  /** 全部触发器（OR）；缺省视为 `[trigger]`。 */
  triggers?: ScheduleTrigger[];
  enabled?: boolean;
  /** 会话工作区内、确认后整树提交到任务 home/ 的暂存目录。 */
  stagingDir?: string;
  files: ProposedScheduleFile[];
  removeFiles?: string[];
};

export type AgentUpScheduleProposalData = {
  proposals: ProposedSchedule[];
};

type ProposeScheduleDetails = {
  proposal?: ProposedSchedule;
  error?: string;
};

const ListSchedulesParams = Type.Object({});

const ProposeScheduleParams = Type.Object({
  action: Type.Optional(
    Type.Union(
      [Type.Literal("create"), Type.Literal("update"), Type.Literal("delete")],
      {
        description:
          "Proposal action: 'create' (default for new tasks), 'update' (modify or pause/resume an existing task by schedule_id), or 'delete' (propose deleting an existing task by schedule_id).",
      },
    ),
  ),
  schedule_id: Type.Optional(
    Type.String({
      description:
        "Target task ID from `list_tasks` (alias: `list_schedules`) when `action` is 'update' or 'delete'. Prefer `task_id`.",
    }),
  ),
  task_id: Type.Optional(
    Type.String({
      description:
        "Target task ID from `list_tasks` when `action` is 'update' or 'delete'. Alias of `schedule_id`.",
    }),
  ),
  id: Type.Optional(
    Type.String({
      description: "Optional stable proposal slug id.",
    }),
  ),
  title: Type.Optional(
    Type.String({
      description: "Short scheduled task title (max 120 chars). Required for 'create'; optional for 'update'.",
    }),
  ),
  execution_mode: Type.Optional(
    Type.Union([Type.Literal("agent"), Type.Literal("script")], {
      description:
        "Execution mode: choose 'script' when executing a deterministic script (`command`, e.g. 'python3 job.py') and capturing its stdout / `ARTIFACT/` files already fulfills the goal with zero LLM cost; choose 'agent' (default) when each run requires LLM reasoning, summarization, web search, MCP tools, or the user's logged-in Browser Use session (`mcp__browser__*` — script mode has no browser login / MCP).",
    }),
  ),
  command: Type.Optional(
    Type.String({
      description:
        "Shell command run from the task's permanent home directory when `execution_mode='script'` (e.g. 'python3 report.py' or 'node check.mjs'). Stdout is displayed directly as the run result summary.",
    }),
  ),
  prompt: Type.Optional(
    Type.String({
      description:
        "Instructions for 'agent' mode (required when `execution_mode='agent'`), or an optional human note when `execution_mode='script'`. " +
        "If you bundle files via `files` or `staging_dir`, reference them with home-relative paths (e.g. `job.py`), never `ATTACHMENTS/`.",
    }),
  ),
  preset: Type.Optional(
    Type.Union(
      [
        Type.Literal("daily"),
        Type.Literal("weekly"),
        Type.Literal("interval"),
        Type.Literal("cron"),
        Type.Literal("condition"),
      ],
      {
        description:
          "Single-trigger shortcut: 'daily' / 'weekly' / 'interval' / 'cron' (custom 5-field expr) / 'condition' (local probe). For multiple OR triggers use `triggers` instead. Required for 'create' unless `triggers` is set.",
      },
    ),
  ),
  time: Type.Optional(
    Type.String({
      description: "24h clock time 'HH:mm' for 'daily' or 'weekly' (e.g. '09:00').",
    }),
  ),
  weekday: Type.Optional(
    Type.Number({
      description:
        "Legacy single day for 'weekly': 0=Sun … 6=Sat. Prefer `weekdays` for multi-day OR schedules.",
    }),
  ),
  weekdays: Type.Optional(
    Type.Array(Type.Number(), {
      description:
        "Days of week for 'weekly' (0=Sun … 6=Sat). Example: [1,3,5] = Mon/Wed/Fri. Overrides `weekday` when both set.",
    }),
  ),
  interval_value: Type.Optional(
    Type.Number({
      description: "Positive integer interval amount for 'interval' preset (e.g. 2).",
    }),
  ),
  interval_unit: Type.Optional(
    Type.Union([Type.Literal("m"), Type.Literal("h"), Type.Literal("d")], {
      description: "Interval unit for 'interval' preset: 'm' (minutes), 'h' (hours), or 'd' (days).",
    }),
  ),
  cron_expr: Type.Optional(
    Type.String({
      description:
        "Bare 5-field cron when `preset='cron'` (minute hour day-of-month month day-of-week), e.g. 0 9 * * 1-5. Do not wrap in quotes. Prefer preset='daily' + time='HH:mm' for everyday clock times.",
    }),
  ),
  condition_command: Type.Optional(
    Type.String({
      description:
        "Local shell probe when `preset='condition'` (or a condition entry in `triggers`). Exit 0 fires the executor; non-zero / timeout skips. Distinct from script `command`.",
    }),
  ),
  condition_interval: Type.Optional(
    Type.String({
      description:
        "Probe poll interval for condition triggers (same syntax as interval expr: '1m', '5m', '1h'). Default '1m'.",
    }),
  ),
  triggers: Type.Optional(
    Type.Array(
      Type.Object(
        {},
        {
          additionalProperties: true,
          description:
            "One OR trigger: either raw `{kind:'cron'|'interval'|'condition', …}` or flat fields (`preset`/`time`/`weekdays`/`cron_expr`/`condition_command`/…).",
        },
      ),
      {
        description:
          "Optional list of triggers combined with OR (any one fires the task). When set, top-level `preset` is ignored.",
      },
    ),
  ),
  timezone: Type.Optional(
    Type.String({
      description: "IANA timezone (e.g. 'Asia/Shanghai'). Defaults to the user's local timezone.",
    }),
  ),
  enabled: Type.Optional(
    Type.Boolean({
      description: "Optional for 'update': set false to pause the task or true to resume it.",
    }),
  ),
  staging_dir: Type.Optional(
    Type.String({
      description:
        "Optional conversation-workspace-relative directory to commit into the task home on confirmation, e.g. 'WORK/daily-report'. It must be an existing directory inside this conversation workspace.",
    }),
  ),
  files: Type.Optional(
    Type.Array(
      Type.String({
        description:
          "Optional workspace-relative paths (e.g. 'WORK/pipeline.mjs') to snapshot/overwrite into the task home/ (prefer `staging_dir` for a whole tree).",
      }),
    ),
  ),
  remove_files: Type.Optional(
    Type.Array(
      Type.String({
        description:
          "Optional for 'update': home-relative filenames to remove from the task home/ (e.g. ['old_script.py']).",
      }),
    ),
  ),
});

export type ScheduleToolScopeContext = {
  userDataRoot?: string;
  userId?: string;
  conversationScope?: ScheduleConversationScope;
};

export type ProposeScheduleBuildOptions = ScheduleToolScopeContext & {
  workspaceRoot: string;
  allowedRoots?: readonly string[];
  getAllowedRoots?: () => string[];
  groupMemberIds?: readonly string[];
};

export type ProposeScheduleResult =
  | { ok: true; proposal: ProposedSchedule; text: string }
  | { ok: false; error: string; text: string };

export function isProposeScheduleToolName(name: unknown): boolean {
  return (
    name === PROPOSE_TASK_TOOL ||
    name === PROPOSE_TASK_MCP_TOOL ||
    name === PROPOSE_SCHEDULE_TOOL ||
    name === PROPOSE_SCHEDULE_MCP_TOOL
  );
}

export function isListSchedulesToolName(name: unknown): boolean {
  return (
    name === LIST_TASKS_TOOL ||
    name === LIST_TASKS_MCP_TOOL ||
    name === LIST_SCHEDULES_TOOL ||
    name === LIST_SCHEDULES_MCP_TOOL
  );
}

/** 从工具入参解析任务 id：task_id 优先，兼容 schedule_id。 */
export function resolveTaskIdParam(params: Record<string, unknown>): string {
  for (const key of ["task_id", "taskId", "schedule_id", "scheduleId"] as const) {
    const raw = params[key];
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  return "";
}

export function slugifyProposalId(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "schedule";
}

function matchesConversationScope(
  record: ScheduleRecord,
  conv?: ScheduleConversationScope,
): boolean {
  if (!conv) return true;
  const surfaces = record.linkedSurfaces ?? [];
  if (conv.type === "agent") {
    return surfaces.some((surface) => surface.type === "agent" && surface.agentId === conv.agentId);
  }
  return surfaces.some((surface) => surface.type === "group" && surface.groupId === conv.groupId);
}

/** 列出当前会话（单聊 Agent 或群聊）下已创建的定时任务，绝不跨会话返回其它任务。 */
export function listScopedSchedules(ctx: ScheduleToolScopeContext): {
  items: Array<{
    id: string;
    title: string;
    enabled: boolean;
    executionMode: ScheduleExecutionMode;
    command?: string;
    trigger: ScheduleTrigger;
    triggers: ScheduleTrigger[];
    prompt: string;
    files: Array<{ path: string; size: number }>;
  }>;
  text: string;
} {
  if (!ctx.userDataRoot || !ctx.userId || !ctx.conversationScope) {
    return {
      items: [],
      text: "No scheduled tasks exist in this conversation yet.",
    };
  }
  const store = new ScheduleStore(ctx.userDataRoot);
  const filter =
    ctx.conversationScope.type === "agent"
      ? { agentId: ctx.conversationScope.agentId }
      : { groupId: ctx.conversationScope.groupId };
  const rawList = store.list(ctx.userId, filter);
  if (rawList.length === 0) {
    return {
      items: [],
      text: "No scheduled tasks exist in this conversation yet.",
    };
  }

  const items = rawList.map((rec) => {
    const files = store
      .listFiles(ctx.userId!, rec.id)
      .map((f) => ({ path: f.path, size: f.size }));
    const executionMode: ScheduleExecutionMode =
      rec.executionMode === "script" ? "script" : "agent";
    const triggers =
      Array.isArray(rec.triggers) && rec.triggers.length > 0
        ? rec.triggers
        : [rec.trigger];
    return {
      id: rec.id,
      title: rec.title,
      enabled: rec.enabled,
      executionMode,
      ...(rec.command ? { command: rec.command } : {}),
      trigger: triggers[0]!,
      triggers,
      prompt: rec.prompt,
      files,
    };
  });

  const blocks = items.map((item, idx) => {
    const triggerLine =
      item.triggers.length > 1
        ? `   - triggers (OR): ${item.triggers.map((tr) => formatTriggerBrief(tr)).join(" | ")}`
        : `   - trigger: ${formatTriggerBrief(item.trigger)}`;
    const lines = [
      `${idx + 1}. [task_id=${item.id}] ${item.title}`,
      `   - status: ${item.enabled ? "enabled" : "paused"}`,
      `   - mode: ${item.executionMode}`,
      triggerLine,
      ...(item.command ? [`   - command: ${JSON.stringify(item.command)}`] : []),
      `   - home_files: ${
        item.files.length > 0
          ? item.files.map((f) => `home/${f.path} (${f.size}B)`).join(", ")
          : "none"
      }`,
      `   - prompt: ${JSON.stringify(item.prompt)}`,
    ];
    return lines.join("\n");
  });

  return {
    items,
    text: `Tasks in this conversation (${items.length}):\n\n${blocks.join("\n\n")}`,
  };
}

function parseClockTime(raw: unknown): { hour: number; minute: number } {
  const str = typeof raw === "string" && raw.trim() ? raw.trim() : "09:00";
  const match = /^(\d{1,2}):(\d{2})$/.exec(str);
  if (!match) {
    throw new Error("time must be in HH:mm format (e.g. '09:00')");
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error("time hour must be 0..23 and minute 0..59");
  }
  return { hour, minute };
}

function resolveProposalTimezone(
  params: Record<string, unknown>,
  fallbackTimezone?: string,
): string {
  return typeof params.timezone === "string" && params.timezone.trim()
    ? params.timezone.trim()
    : fallbackTimezone || defaultLocalTimezone();
}

/** weekly：`weekdays` 多选优先，兼容单个 `weekday`。 */
function resolveProposalWeekdays(params: Record<string, unknown>): number[] {
  const fromList: number[] = [];
  if (Array.isArray(params.weekdays)) {
    for (const raw of params.weekdays) {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > 6) {
        throw new Error("weekdays entries must be integers 0..6 (0=Sun … 6=Sat)");
      }
      if (!fromList.includes(n)) fromList.push(n);
    }
  }
  if (fromList.length > 0) return fromList.sort((a, b) => a - b);
  const dowRaw = params.weekday === undefined ? 1 : Number(params.weekday);
  if (!Number.isInteger(dowRaw) || dowRaw < 0 || dowRaw > 6) {
    throw new Error("weekday must be an integer 0..6 (0=Sun, 1=Mon, ..., 6=Sat)");
  }
  return [dowRaw];
}

/**
 * 条件探针命令字段。
 * - raw `{kind:'condition'}`：优先 `command`，再回落 `condition_command`（模型混搭）
 * - flat / 顶层：优先 `condition_command`——顶层 `command` 是脚本执行命令，不是探针
 */
function resolveConditionCommand(
  rec: Record<string, unknown>,
  mode: "raw" | "flat",
): string {
  const keys =
    mode === "flat"
      ? (["condition_command", "conditionCommand", "command"] as const)
      : (["command", "condition_command", "conditionCommand"] as const);
  for (const key of keys) {
    const v = rec[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

/** 条件探针间隔：兼容 `interval` / `condition_interval`。 */
function resolveConditionInterval(
  rec: Record<string, unknown>,
  mode: "raw" | "flat",
): string {
  const keys =
    mode === "flat"
      ? (["condition_interval", "conditionInterval", "interval"] as const)
      : (["interval", "condition_interval", "conditionInterval"] as const);
  for (const key of keys) {
    const v = rec[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "1m";
}

function hasFlatConditionCommand(rec: Record<string, unknown>): boolean {
  for (const key of ["condition_command", "conditionCommand"] as const) {
    const v = rec[key];
    if (typeof v === "string" && v.trim()) return true;
  }
  return false;
}

export function triggerFromProposalParams(
  params: Record<string, unknown>,
  fallbackTimezone?: string,
): ScheduleTrigger {
  if (params.trigger && typeof params.trigger === "object") {
    const tr = params.trigger as Record<string, unknown>;
    if (tr.kind === "manual" || tr.type === "manual") {
      return validateScheduleTrigger({ kind: "manual" });
    }
    if (tr.kind === "condition") {
      // 模型常发 {kind:'condition', condition_command}（无 command）；勿当空命令拒绝
      return validateScheduleTrigger({
        kind: "condition",
        command: resolveConditionCommand(tr, "raw"),
        interval: resolveConditionInterval(tr, "raw"),
      });
    }
    if (
      (tr.kind === "cron" || tr.kind === "interval") &&
      typeof tr.expr === "string"
    ) {
      return validateScheduleTrigger({
        kind: tr.kind,
        expr: tr.expr,
        timezone:
          typeof tr.timezone === "string" && tr.timezone.trim()
            ? tr.timezone.trim()
            : fallbackTimezone || defaultLocalTimezone(),
      });
    }
  }

  // 仅有 condition_command、未写 preset 时推断为条件探针（勿默成 daily）
  const preset = String(
    params.preset ??
      params.frequency ??
      (hasFlatConditionCommand(params) ? "condition" : "daily"),
  ).trim();
  const timezone = resolveProposalTimezone(params, fallbackTimezone);

  if (preset === "manual") {
    return validateScheduleTrigger({ kind: "manual" });
  }
  if (preset === "daily") {
    const { hour, minute } = parseClockTime(params.time);
    return validateScheduleTrigger({
      kind: "cron",
      expr: `${minute} ${hour} * * *`,
      timezone,
    });
  }
  if (preset === "weekly") {
    const { hour, minute } = parseClockTime(params.time);
    const days = resolveProposalWeekdays(params);
    return validateScheduleTrigger({
      kind: "cron",
      expr: `${minute} ${hour} * * ${days.join(",")}`,
      timezone,
    });
  }
  if (preset === "interval") {
    const val = Number(params.interval_value ?? params.intervalAmount ?? 1);
    const unit = String(params.interval_unit ?? params.intervalUnit ?? "h").trim().toLowerCase();
    if (!Number.isInteger(val) || val < 1 || val > 365) {
      throw new Error("interval_value must be an integer between 1 and 365");
    }
    if (unit !== "m" && unit !== "h" && unit !== "d") {
      throw new Error("interval_unit must be 'm', 'h', or 'd'");
    }
    return validateScheduleTrigger({
      kind: "interval",
      expr: `${val}${unit}`,
      timezone,
    });
  }
  if (preset === "cron") {
    const expr = String(params.cron_expr ?? params.cronExpr ?? "").trim();
    if (!expr) throw new Error("cron_expr is required when preset is 'cron'");
    return validateScheduleTrigger({
      kind: "cron",
      expr,
      timezone,
    });
  }
  if (preset === "condition") {
    const command = resolveConditionCommand(params, "flat");
    if (!command) {
      throw new Error("condition_command is required when preset is 'condition'");
    }
    return validateScheduleTrigger({
      kind: "condition",
      command,
      interval: resolveConditionInterval(params, "flat"),
    });
  }
  throw new Error(
    "preset must be 'daily', 'weekly', 'interval', 'cron', 'condition', or 'manual'",
  );
}

/** 解析 OR 触发器列表；无 `triggers` 时回落顶层单触发字段。 */
export function triggersFromProposalParams(
  params: Record<string, unknown>,
  fallbackTimezone?: string,
): ScheduleTrigger[] {
  if (Array.isArray(params.triggers) && params.triggers.length > 0) {
    return params.triggers.map((item, index) => {
      if (!item || typeof item !== "object") {
        throw new Error(`triggers[${index}] must be an object`);
      }
      const rec = item as Record<string, unknown>;
      if (
        rec.kind === "condition" ||
        rec.kind === "cron" ||
        rec.kind === "interval"
      ) {
        return triggerFromProposalParams({ trigger: rec }, fallbackTimezone);
      }
      return triggerFromProposalParams(rec, fallbackTimezone);
    });
  }
  return [triggerFromProposalParams(params, fallbackTimezone)];
}

function hasExplicitTriggerParams(params: Record<string, unknown>): boolean {
  return (
    params.preset !== undefined ||
    params.frequency !== undefined ||
    params.trigger !== undefined ||
    params.triggers !== undefined ||
    params.time !== undefined ||
    params.weekday !== undefined ||
    params.weekdays !== undefined ||
    params.interval_value !== undefined ||
    params.interval_unit !== undefined ||
    params.cron_expr !== undefined ||
    params.cronExpr !== undefined ||
    params.condition_command !== undefined ||
    params.conditionCommand !== undefined ||
    params.condition_interval !== undefined
  );
}

function inspectWorkspaceBundleFiles(
  workspaceRoot: string,
  allowedRoots: readonly string[],
  rawFiles: unknown,
): ProposedScheduleFile[] {
  if (rawFiles === undefined || rawFiles === null) return [];
  if (!Array.isArray(rawFiles)) {
    throw new Error("files must be an array of workspace-relative paths");
  }
  if (rawFiles.length > MAX_SCHEDULE_FILES) {
    throw new Error(`files cannot exceed ${MAX_SCHEDULE_FILES} entries`);
  }

  const roots = [workspaceRoot, ...allowedRoots];
  const out: ProposedScheduleFile[] = [];
  const seenBundleNames = new Set<string>();
  let totalBytes = 0;

  for (const item of rawFiles) {
    if (typeof item !== "string" || !item.trim()) {
      throw new Error("each entry in files must be a non-empty relative path string");
    }
    const cleanRel = item.trim().replace(/^@/, "").replace(/\\/g, "/").replace(/\/+$/, "");
    if (!cleanRel || cleanRel.startsWith("/") || cleanRel.includes("..")) {
      throw new Error(`invalid workspace relative path: ${item}`);
    }
    const candidateAbs = path.resolve(workspaceRoot, cleanRel);
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(candidateAbs);
    } catch {
      throw new Error(`file does not exist in workspace: ${cleanRel}`);
    }
    if (lstat.isSymbolicLink()) {
      throw new Error(`symbolic links cannot be bundled: ${cleanRel}`);
    }

    let realCandidate: string;
    try {
      realCandidate = fs.realpathSync(candidateAbs);
    } catch {
      throw new Error(`cannot resolve path: ${cleanRel}`);
    }
    if (isBlockedPath(realCandidate)) {
      throw new Error(`path is blocked: ${cleanRel}`);
    }

    const insideAllowed = roots.some((r) => {
      let realRoot: string;
      try {
        realRoot = fs.realpathSync(r);
      } catch {
        realRoot = path.resolve(r);
      }
      return isInside(realRoot, realCandidate);
    });
    if (!insideAllowed) {
      throw new Error(`file is outside the conversation workspace: ${cleanRel}`);
    }

    const size = measureNodeBytes(realCandidate);
    if (size > MAX_SCHEDULE_SINGLE_FILE_BYTES) {
      throw new Error(`file exceeds 10MB limit: ${cleanRel}`);
    }
    totalBytes += size;
    if (totalBytes > MAX_SCHEDULE_TOTAL_FILES_BYTES) {
      throw new Error("bundled files exceed 20MB total limit");
    }

    const bundlePath = normalizeScheduleBundlePath(path.basename(candidateAbs), "en");
    if (seenBundleNames.has(bundlePath)) {
      throw new Error(`duplicate bundled file basename: ${bundlePath}`);
    }
    seenBundleNames.add(bundlePath);
    out.push({
      sourcePath: cleanRel,
      bundlePath,
      size,
    });
  }

  return out;
}

function inspectStagingDir(workspaceRoot: string, raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string") throw new Error("staging_dir must be a workspace-relative directory");
  const clean = raw.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (
    !clean ||
    clean.startsWith("/") ||
    clean.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error("staging_dir must stay inside the conversation workspace");
  }
  const candidate = path.resolve(workspaceRoot, clean);
  let stat: fs.Stats;
  let realWorkspace: string;
  let realCandidate: string;
  try {
    stat = fs.lstatSync(candidate);
    realWorkspace = fs.realpathSync(workspaceRoot);
    realCandidate = fs.realpathSync(candidate);
  } catch {
    throw new Error(`staging_dir does not exist in the conversation workspace: ${clean}`);
  }
  if (!stat.isDirectory() || stat.isSymbolicLink() || !isInside(realWorkspace, realCandidate)) {
    throw new Error("staging_dir must be a directory inside the conversation workspace");
  }
  return clean;
}

function rewriteScriptCommandForHome(command: string, stagingDir?: string): string {
  let rewritten = command.replace(/(^|[^A-Za-z0-9_-])(?:\.\/)?ATTACHMENTS\//g, "$1");
  if (stagingDir) {
    const escaped = stagingDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    rewritten = rewritten.replace(new RegExp(`(^|[^A-Za-z0-9_-])(?:\\./)?${escaped}/`, "g"), "$1");
  }
  if (rewritten.includes("/Users/") || rewritten.includes("/WORK/")) {
    throw new Error("command cannot reference an absolute user or session WORK path");
  }
  if (/(^|[\s"'`])(?:\.\/)?WORK\//.test(rewritten)) {
    throw new Error("command must use paths relative to task home, not WORK/");
  }
  // 脚本任务 cwd=home/，不会物化 Agent 的 .pi；引用包内 skill 必挂
  if (/(^|[\s"'`])(?:\.\/)?\.pi\//.test(rewritten) || rewritten.includes("/.pi/")) {
    throw new Error(
      "script command cannot reference `.pi/skills/...` (agent package skills are not available in task home). Copy the script into WORK/<task-slug>/ and pass staging_dir, then use a home-relative command like `node check-weather.mjs`.",
    );
  }
  return rewritten;
}

function parseRemoveFiles(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new Error("remove_files must be an array of bundled filenames");
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item.trim()) continue;
    const clean = normalizeScheduleBundlePath(
      item.trim().replace(/^(?:ATTACHMENTS\/|home\/)/i, ""),
      "en",
    );
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
}

function measureNodeBytes(absPath: string): number {
  const st = fs.lstatSync(absPath);
  if (st.isSymbolicLink()) {
    throw new Error("symbolic links are not allowed inside bundled directories");
  }
  if (st.isFile()) return st.size;
  if (st.isDirectory()) {
    let sum = 0;
    for (const child of fs.readdirSync(absPath)) {
      if (child.startsWith(".")) continue;
      sum += measureNodeBytes(path.join(absPath, child));
    }
    return sum;
  }
  throw new Error("unsupported file type");
}

function resolveAction(params: Record<string, unknown>, scheduleId: string): ScheduleProposalAction {
  const raw = typeof params.action === "string" ? params.action.trim().toLowerCase() : "";
  if (raw === "delete") return "delete";
  if (raw === "update") return "update";
  if (raw === "create") return "create";
  return scheduleId ? "update" : "create";
}

function lookupScopedExistingSchedule(
  options: ProposeScheduleBuildOptions,
  scheduleId: string,
): ScheduleRecord | null {
  if (!options.userDataRoot || !options.userId) return null;
  const store = new ScheduleStore(options.userDataRoot);
  let record: ScheduleRecord;
  try {
    record = store.get(options.userId, scheduleId, "en");
  } catch {
    throw new Error(
      `task '${scheduleId}' does not exist. Call list_tasks first to verify active IDs.`,
    );
  }
  if (!matchesConversationScope(record, options.conversationScope)) {
    throw new Error(`scheduled task '${scheduleId}' does not belong to this conversation`);
  }
  return record;
}

export function buildProposedSchedule(
  options: ProposeScheduleBuildOptions,
  params: Record<string, unknown>,
): ProposeScheduleResult {
  try {
    const scheduleId = resolveTaskIdParam(params);
    const action = resolveAction(params, scheduleId);

    if ((action === "update" || action === "delete") && !scheduleId) {
      throw new Error(`task_id (or schedule_id) is required when action is '${action}'`);
    }

    const existing =
      action === "update" || action === "delete"
        ? lookupScopedExistingSchedule(options, scheduleId)
        : null;

    if (action === "delete") {
      const title =
        (typeof params.title === "string" && params.title.trim()) ||
        existing?.title ||
        scheduleId;
      const prompt =
        (typeof params.prompt === "string" && params.prompt.trim()) ||
        existing?.prompt ||
        "";
      const trigger: ScheduleTrigger = existing?.trigger ?? {
        kind: "cron",
        expr: "0 9 * * *",
        timezone: defaultLocalTimezone(),
      };
      const id =
        (typeof params.id === "string" && params.id.trim()) ||
        slugifyProposalId(`delete-${scheduleId}-${title}`);
      const proposal: ProposedSchedule = {
        id,
        action: "delete",
        scheduleId,
        title,
        prompt,
        trigger,
        files: [],
      };
      const lines = [
        `Task delete proposal prepared (${proposal.id}) [task_id=${scheduleId}]: ${proposal.title}`,
        `trigger: ${formatTriggerBrief(proposal.trigger)}`,
        "A confirmation card has been displayed in chat. The task will be deleted once the user clicks confirm.",
      ];
      return { ok: true, proposal, text: lines.join("\n") };
    }

    const rawTitle = typeof params.title === "string" ? params.title.trim() : "";
    const rawPrompt = typeof params.prompt === "string" ? params.prompt.trim() : "";
    const rawCommand = typeof params.command === "string" ? params.command.trim() : "";
    const rawExecMode = params.execution_mode ?? params.executionMode;

    let executionMode: ScheduleExecutionMode;
    if (rawExecMode === "script") {
      executionMode = "script";
    } else if (rawExecMode === "agent") {
      executionMode = "agent";
    } else if (action === "update" && existing?.executionMode === "script") {
      executionMode = "script";
    } else if (rawCommand && !rawPrompt && (!existing || !existing.prompt)) {
      executionMode = "script";
    } else {
      executionMode = "agent";
    }

    const title = rawTitle || existing?.title || "";
    const prompt = rawPrompt || (params.prompt === "" ? "" : existing?.prompt ?? "");
    const stagingDir = inspectStagingDir(
      options.workspaceRoot,
      params.staging_dir ?? params.stagingDir,
    );
    if (stagingDir && Array.isArray(params.files) && params.files.length > 0) {
      throw new Error("use staging_dir instead of files when committing a WORK directory");
    }
    const command = rewriteScriptCommandForHome(rawCommand || existing?.command || "", stagingDir);

    if (!title) throw new Error("title is required");
    if (title.length > 120) throw new Error("title cannot exceed 120 characters");
    if (executionMode === "script") {
      if (!command) {
        throw new Error("command is required when execution_mode is 'script'");
      }
      if (command.length > 8_000) {
        throw new Error("command cannot exceed 8000 characters");
      }
      if (prompt.length > 20_000) {
        throw new Error("prompt cannot exceed 20000 characters");
      }
    } else {
      if (!prompt) throw new Error("prompt is required");
      if (prompt.length > 20_000) throw new Error("prompt cannot exceed 20000 characters");
    }

    const hasExplicitTrigger = hasExplicitTriggerParams(params);

    let triggers: ScheduleTrigger[];
    if (action === "update" && existing && !hasExplicitTrigger) {
      const existingTriggers =
        Array.isArray(existing.triggers) && existing.triggers.length > 0
          ? existing.triggers
          : [existing.trigger];
      if (
        typeof params.timezone === "string" &&
        params.timezone.trim()
      ) {
        const tz = params.timezone.trim();
        triggers = existingTriggers.map((item) =>
          isTimeTrigger(item)
            ? validateScheduleTrigger({ ...item, timezone: tz })
            : validateScheduleTrigger(item),
        );
      } else {
        triggers = existingTriggers.map((item) => validateScheduleTrigger(item));
      }
    } else {
      const fallbackTz =
        existing?.trigger && isTimeTrigger(existing.trigger)
          ? existing.trigger.timezone
          : undefined;
      triggers = triggersFromProposalParams(params, fallbackTz);
    }
    const trigger = triggers[0]!;

    const files = inspectWorkspaceBundleFiles(
      options.workspaceRoot,
      options.allowedRoots ?? [],
      params.files,
    );
    const removeFiles = action === "update" ? parseRemoveFiles(params.remove_files ?? params.removeFiles) : [];
    const enabled =
      typeof params.enabled === "boolean" ? params.enabled : undefined;

    const id =
      (typeof params.id === "string" && params.id.trim()) ||
      slugifyProposalId(action === "update" ? `update-${scheduleId}-${title}` : title);

    const proposal: ProposedSchedule = {
      id,
      ...(action !== "create" ? { action } : {}),
      ...(scheduleId ? { scheduleId } : {}),
      title,
      ...(executionMode === "script" ? { executionMode: "script" as const, command } : {}),
      ...(action === "update" && rawExecMode === "agent"
        ? { executionMode: "agent" as const }
        : {}),
      prompt,
      trigger,
      ...(triggers.length > 1 ? { triggers } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
      ...(stagingDir ? { stagingDir } : {}),
      files,
      ...(removeFiles.length > 0 ? { removeFiles } : {}),
    };

    const header =
      action === "update"
        ? `Task update proposal prepared (${proposal.id}) [task_id=${scheduleId}]: ${proposal.title}`
        : `Task proposal prepared (${proposal.id}): ${proposal.title}`;
    const lines = [
      header,
      `mode: ${executionMode}`,
      triggers.length > 1
        ? `triggers (${triggers.length}, OR): ${triggers.map((item) => formatTriggerBrief(item)).join(" | ")}`
        : `trigger: ${formatTriggerBrief(proposal.trigger)}`,
    ];
    if (executionMode === "script" && command) {
      lines.push(`command: ${command}`);
    }
    if (stagingDir) lines.push(`staging_dir: ${stagingDir}`);
    if (enabled !== undefined) {
      lines.push(`enabled: ${enabled}`);
    }
    if (proposal.files.length > 0) {
      lines.push(
        `home files: ${proposal.files.map((f) => `${f.sourcePath} -> home/${f.bundlePath}`).join(", ")}`,
      );
    }
    if (removeFiles.length > 0) {
      lines.push(`remove home files: ${removeFiles.map((name) => `home/${name}`).join(", ")}`);
    }
    lines.push(
      action === "update"
        ? "A confirmation card has been displayed in chat. Changes will apply once the user clicks confirm."
        : "A confirmation card has been displayed in chat. The scheduled task will be created once the user confirms unattended execution.",
    );
    return {
      ok: true,
      proposal,
      text: lines.join("\n"),
    };
  } catch (err) {
    const message = err instanceof Error && err.message ? err.message : "invalid schedule proposal";
    return {
      ok: false,
      error: message,
      text: formatProposeScheduleToolError(message),
    };
  }
}

/** 失败结果留给模型改参重调：须以 Error: 开头，并带可操作提示。 */
function formatProposeScheduleToolError(message: string): string {
  const base = message.trim() || "invalid schedule proposal";
  let text = `Error: ${base}`;
  if (!/[.!?。！？]$/.test(text)) text += ".";
  text += " Fix the propose_task arguments and call again.";
  if (/cron|数值越界|字段无效|须为标准|timezone|时区/i.test(base)) {
    text +=
      " For everyday times prefer preset='daily' with time='HH:mm'; cron_expr must be a bare 5-field value like 0 7 * * * with no surrounding quotes.";
  }
  return text;
}

export function parseScheduleProposalEntryData(
  data: unknown,
): AgentUpScheduleProposalData | undefined {
  if (!data || typeof data !== "object") return undefined;
  const list = (data as { proposals?: unknown }).proposals;
  if (!Array.isArray(list) || list.length === 0) return undefined;
  const proposals: ProposedSchedule[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const title = typeof rec.title === "string" ? rec.title.trim() : "";
    const action: ScheduleProposalAction =
      rec.action === "update" || rec.action === "delete" ? rec.action : "create";
    const scheduleId = typeof rec.scheduleId === "string" ? rec.scheduleId.trim() : "";
    const executionMode: ScheduleExecutionMode | undefined =
      rec.executionMode === "script"
        ? "script"
        : rec.executionMode === "agent"
          ? "agent"
          : undefined;
    const command = typeof rec.command === "string" ? rec.command.trim() : "";
    const prompt = typeof rec.prompt === "string" ? rec.prompt.trim() : "";
    if (!id || !title) continue;
    if (action !== "delete") {
      if (executionMode === "script") {
        if (!command) continue;
      } else if (!prompt) {
        continue;
      }
    }
    if ((action === "update" || action === "delete") && !scheduleId) continue;

    let triggers: ScheduleTrigger[];
    try {
      if (Array.isArray(rec.triggers) && rec.triggers.length > 0) {
        triggers = triggersFromProposalParams({ triggers: rec.triggers });
      } else {
        triggers = [triggerFromProposalParams({ trigger: rec.trigger })];
      }
    } catch {
      continue;
    }
    const trigger = triggers[0]!;
    const files: ProposedScheduleFile[] = [];
    if (Array.isArray(rec.files)) {
      for (const f of rec.files) {
        if (!f || typeof f !== "object") continue;
        const fo = f as Record<string, unknown>;
        const sourcePath = typeof fo.sourcePath === "string" ? fo.sourcePath.trim() : "";
        const bundlePath = typeof fo.bundlePath === "string" ? fo.bundlePath.trim() : "";
        const size = typeof fo.size === "number" && Number.isFinite(fo.size) ? fo.size : 0;
        if (sourcePath && bundlePath) {
          files.push({ sourcePath, bundlePath, size });
        }
      }
    }
    const stagingDir =
      typeof rec.stagingDir === "string"
        ? rec.stagingDir.trim()
        : typeof rec.staging_dir === "string"
          ? rec.staging_dir.trim()
          : "";
    const removeFiles = Array.isArray(rec.removeFiles)
      ? rec.removeFiles.filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
      : [];
    proposals.push({
      id,
      ...(action !== "create" ? { action } : {}),
      ...(scheduleId ? { scheduleId } : {}),
      title,
      ...(executionMode ? { executionMode } : {}),
      ...(command ? { command } : {}),
      prompt,
      trigger,
      ...(triggers.length > 1 ? { triggers } : {}),
      ...(typeof rec.enabled === "boolean" ? { enabled: rec.enabled } : {}),
      ...(stagingDir ? { stagingDir } : {}),
      files,
      ...(removeFiles.length > 0 ? { removeFiles } : {}),
    });
  }
  return proposals.length > 0 ? { proposals } : undefined;
}

function parseTriggerLineFromOutput(outText: string): ScheduleTrigger | null {
  const conditionMatch = outText.match(
    /^trigger:\s*condition\s+"(.+?)"\s+every\s+(\S+)\s*$/m,
  );
  if (conditionMatch) {
    try {
      return validateScheduleTrigger({
        kind: "condition",
        command: conditionMatch[1]!.trim(),
        interval: conditionMatch[2]!.trim(),
      });
    } catch {
      return null;
    }
  }
  const match = outText.match(/^trigger:\s*(cron|interval)\s+(.+?)\s+\(([^)]+)\)$/m);
  if (!match) return null;
  try {
    return validateScheduleTrigger({
      kind: match[1] as "cron" | "interval",
      // 兼容旧摘要 cron "0 7 * * *"；校验侧也会再剥一层
      expr: stripWrappingQuotes(match[2] ?? ""),
      timezone: match[3]!.trim(),
    });
  } catch {
    return null;
  }
}

/** 从本条消息工具 parts 回落解析提议卡（用于群聊旧行或外部 SDK MCP 回合）。 */
export function scheduleProposalsFromParts(
  parts: unknown,
): AgentUpScheduleProposalData | undefined {
  if (!Array.isArray(parts) || parts.length === 0) return undefined;
  const proposals: ProposedSchedule[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    const record = part as {
      type?: unknown;
      toolName?: unknown;
      input?: unknown;
      output?: unknown;
      state?: unknown;
    };
    if (!isProposeScheduleToolName(record.toolName)) continue;
    if (
      record.type !== "dynamic-tool" &&
      record.type !== "tool-propose_schedule" &&
      record.type !== "tool-propose_task"
    ) {
      continue;
    }
    const outText =
      typeof record.output === "string"
        ? record.output
        : record.output && typeof record.output === "object" && "text" in (record.output as object)
          ? String((record.output as { text?: unknown }).text ?? "")
          : "";
    if (outText.startsWith("Error:")) continue;
    const input =
      record.input && typeof record.input === "object"
        ? (record.input as Record<string, unknown>)
        : null;
    if (!input) continue;

    // 兼容新旧头：Task / Scheduled task；task_id / schedule_id
    const headerMatch = outText.match(
      /^(?:Task|Scheduled task)(?: (update|delete))? proposal prepared \(([^)]+)\)(?: \[(?:task_id|schedule_id)=([^\]]+)\])?:\s*(.+)$/m,
    );
    const scheduleId = resolveTaskIdParam(input) || headerMatch?.[3]?.trim() || "";
    const action = resolveAction(
      {
        ...input,
        ...(headerMatch?.[1] ? { action: headerMatch[1] } : {}),
      },
      scheduleId,
    );
    if ((action === "update" || action === "delete") && !scheduleId) continue;

    const title =
      (typeof input.title === "string" && input.title.trim()) ||
      headerMatch?.[4]?.trim() ||
      scheduleId;
    const modeMatch = outText.match(/^mode:\s*(script|agent)\s*$/m);
    const cmdMatch = outText.match(/^command:\s*(.+)$/m);
    const rawMode = input.execution_mode ?? input.executionMode ?? modeMatch?.[1];
    const command =
      (typeof input.command === "string" && input.command.trim()) ||
      cmdMatch?.[1]?.trim() ||
      "";
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    const executionMode: ScheduleExecutionMode | undefined =
      rawMode === "script" || (command && !prompt)
        ? "script"
        : rawMode === "agent"
          ? "agent"
          : undefined;
    if (!title) continue;
    if (action === "create") {
      if (executionMode === "script") {
        if (!command) continue;
      } else if (!prompt) {
        continue;
      }
    }

    let trigger: ScheduleTrigger | null = parseTriggerLineFromOutput(outText);
    if (!trigger) {
      try {
        trigger = triggerFromProposalParams(input);
      } catch {
        if (action === "create") continue;
        trigger = { kind: "cron", expr: "0 9 * * *", timezone: defaultLocalTimezone() };
      }
    }

    const id =
      (typeof input.id === "string" && input.id.trim()) ||
      headerMatch?.[2]?.trim() ||
      slugifyProposalId(`${action}-${scheduleId || title}`);
    if (seen.has(id)) continue;
    seen.add(id);

    const files: ProposedScheduleFile[] = [];
    if (Array.isArray(input.files)) {
      for (const rawPath of input.files) {
        if (typeof rawPath !== "string" || !rawPath.trim()) continue;
        const clean = rawPath.trim().replace(/^@/, "").replace(/\\/g, "/").replace(/\/+$/, "");
        const base = path.posix.basename(clean);
        if (clean && base) {
          files.push({ sourcePath: clean, bundlePath: base, size: 0 });
        }
      }
    }
    const stagingDir =
      typeof input.staging_dir === "string"
        ? input.staging_dir.trim()
        : typeof input.stagingDir === "string"
          ? input.stagingDir.trim()
          : "";
    const removeFiles = Array.isArray(input.remove_files)
      ? input.remove_files.filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
      : [];
    proposals.push({
      id,
      ...(action !== "create" ? { action } : {}),
      ...(scheduleId ? { scheduleId } : {}),
      title,
      ...(executionMode === "script" ? { executionMode: "script" as const } : {}),
      ...(action === "update" && executionMode === "agent"
        ? { executionMode: "agent" as const }
        : {}),
      ...(command ? { command } : {}),
      prompt,
      trigger,
      ...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
      ...(stagingDir ? { stagingDir } : {}),
      files,
      ...(removeFiles.length > 0 ? { removeFiles } : {}),
    });
  }
  return proposals.length > 0 ? { proposals } : undefined;
}

/**
 * 在父会话（单聊 / 群执掌）注册任务工具：
 * 权威 `list_tasks` / `propose_task`，一期 alias `list_schedules` / `propose_schedule`。
 */
export function createProposeScheduleExtension(
  options: ProposeScheduleBuildOptions,
): ExtensionFactory {
  return (pi) => {
    let started = false;
    const proposed = new Map<string, ProposedSchedule>();

    const listDesc =
      "List tasks already created in the current conversation (single-chat agent or group room), including their `task_id`, frequency, enabled status, home/ dependency files, and prompt.";
    const proposeDesc =
      "Prepare a task confirmation card in chat to create a new recurring task (`action='create'`), update/pause/resume an existing task (`action='update'` + `task_id`), or delete an existing task (`action='delete'` + `task_id`).";
    const proposeGuidelines = [
      "When creating/updating a script task: vendor ALL runtime dependencies into `WORK/<task-slug>/` (scripts, helper modules, small data files, vendored third-party code). Do NOT rely on agent `.pi/skills`, global npm packages outside the tree, or absolute host paths—those will not travel with export/import.",
      "Then call `propose_task` with `staging_dir='WORK/<task-slug>'` so the whole tree is copied into task home. Command and prompt file refs must be home-relative (e.g. `node check-weather.mjs \"深圳\"`). Never use `ATTACHMENTS/`, `/Users/...`, `WORK/...` in the final command/prompt, or `node .pi/skills/...`.",
      "Task export packs the home/ tree into a zip (manifest + home/); if dependencies are missing from home, export/import will fail for others. Prefer short human-readable stdout for script runs.",
      "Default triggers to human presets: daily time (`preset=daily` + `time`), every N hours, or manual-only; use raw cron / condition only when the user asks for advanced scheduling.",
      "If the user says script / zero token / no model, choose `execution_mode='script'` immediately (do not first propose agent mode)—unless the job needs the user's logged-in browser session.",
      "Choose `execution_mode='agent'` + `prompt` when each run needs LLM reasoning, MCP tools, or the user's logged-in Browser Use (`mcp__browser__*`). Script mode cannot reuse that login (no MCP / no shared browser profile); do not scrape cookies into a script or invent a headless Playwright harness for logged-in sites. Model binding should prefer an explicit provider/model, not inherit-from-agent.",
      "When the user wants condition / 'notify when new content', update triggers to `condition` in one propose rather than asking repeatedly.",
      "When the user wants to edit, reschedule, update scripts for, pause/resume, or delete an existing task, call `list_tasks` first to find its `task_id`, then call `propose_task` with `action='update'` (or `action='delete'`) and `task_id` (aliases: `list_schedules` / `propose_schedule` / `schedule_id`).",
      "Never claim a task change is already live before the user clicks confirm on the card.",
    ];

    async function executeList() {
      const res = listScopedSchedules(options);
      return {
        content: [{ type: "text" as const, text: res.text }],
        details: { count: res.items.length },
      };
    }

    async function executePropose(_toolCallId: string, params: unknown) {
      const result = buildProposedSchedule(
        {
          ...options,
          allowedRoots: options.getAllowedRoots?.() ?? [],
        } as ProposeScheduleBuildOptions,
        params as Record<string, unknown>,
      );
      if (result.ok) {
        proposed.set(result.proposal.id, result.proposal);
        return {
          content: [{ type: "text" as const, text: result.text }],
          details: { proposal: result.proposal },
        };
      }
      // isError: true 才能让模型把校验失败当工具错误并自行改参；勿只写 Error: 文案
      return {
        content: [{ type: "text" as const, text: result.text }],
        details: { error: result.error },
        isError: true,
      };
    }

    // 权威名
    pi.registerTool(
      defineTool<typeof ListSchedulesParams, { count: number }>({
        name: LIST_TASKS_TOOL,
        label: "List tasks",
        description: listDesc,
        promptSnippet: "List existing tasks in this conversation before updating or deleting them",
        parameters: ListSchedulesParams,
        executionMode: "sequential",
        execute: executeList,
      }),
    );
    pi.registerTool(
      defineTool<typeof ProposeScheduleParams, ProposeScheduleDetails>({
        name: PROPOSE_TASK_TOOL,
        label: "Propose task",
        description: proposeDesc,
        promptSnippet: "Create, update, pause/resume, or delete a task via a user confirmation card",
        promptGuidelines: proposeGuidelines,
        parameters: ProposeScheduleParams,
        executionMode: "sequential",
        execute: executePropose,
      }),
    );

    // 一期 alias（旧名）
    pi.registerTool(
      defineTool<typeof ListSchedulesParams, { count: number }>({
        name: LIST_SCHEDULES_TOOL,
        label: "List schedules",
        description: `${listDesc} Alias of \`list_tasks\`.`,
        promptSnippet: "Alias of list_tasks",
        parameters: ListSchedulesParams,
        executionMode: "sequential",
        execute: executeList,
      }),
    );
    pi.registerTool(
      defineTool<typeof ProposeScheduleParams, ProposeScheduleDetails>({
        name: PROPOSE_SCHEDULE_TOOL,
        label: "Propose schedule",
        description: `${proposeDesc} Alias of \`propose_task\`.`,
        promptSnippet: "Alias of propose_task",
        promptGuidelines: proposeGuidelines,
        parameters: ProposeScheduleParams,
        executionMode: "sequential",
        execute: executePropose,
      }),
    );

    pi.on("agent_start", () => {
      if (started) return;
      started = true;
      proposed.clear();
    });

    pi.on("agent_settled", () => {
      const proposals = [...proposed.values()];
      if (proposals.length === 0) {
        started = false;
        return;
      }
      const payload: AgentUpScheduleProposalData = { proposals };
      pi.appendEntry<AgentUpScheduleProposalData>(AGENTUP_SCHEDULE_PROPOSAL_CUSTOM_TYPE, payload);
      started = false;
    });
  };
}
