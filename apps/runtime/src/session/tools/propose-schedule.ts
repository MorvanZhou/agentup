import fs from "node:fs";
import path from "node:path";

import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionFactory } from "@earendil-works/pi-coding-agent";

import { defaultLocalTimezone, validateScheduleTrigger } from "../schedule/cron.js";
import { ScheduleStore, normalizeScheduleBundlePath } from "../schedule/store.js";
import {
  MAX_SCHEDULE_FILES,
  MAX_SCHEDULE_SINGLE_FILE_BYTES,
  MAX_SCHEDULE_TOTAL_FILES_BYTES,
  type ScheduleExecutionMode,
  type ScheduleRecord,
  type ScheduleTrigger,
} from "../schedule/types.js";
import { isBlockedPath, isInside } from "../workspace/project-roots.js";

/** 会话 custom entry：本回合提议的定时任务草稿（气泡脚确认卡）。 */
export const AGENTUP_SCHEDULE_PROPOSAL_CUSTOM_TYPE = "agentup-schedule-proposal";

export const LIST_SCHEDULES_TOOL = "list_schedules";
export const LIST_SCHEDULES_MCP_TOOL = `mcp__agentup__${LIST_SCHEDULES_TOOL}`;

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
  /** 打包进任务配置文件夹后的相对名，运行时位于 `ATTACHMENTS/<bundlePath>`。 */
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
  trigger: ScheduleTrigger;
  enabled?: boolean;
  executorAgentId?: string;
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
        "Target schedule ID from `list_schedules` when `action` is 'update' or 'delete'.",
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
        "Execution mode: choose 'script' when executing a deterministic script (`command`, e.g. 'python3 ATTACHMENTS/job.py') and capturing its stdout / `ARTIFACT/` files already fulfills the goal with zero LLM cost; choose 'agent' (default) when each run requires LLM reasoning, summarization, web search, or MCP tools.",
    }),
  ),
  command: Type.Optional(
    Type.String({
      description:
        "Shell command run inside the isolated run workspace when `execution_mode='script'` (e.g. 'python3 ATTACHMENTS/report.py' or 'node ATTACHMENTS/check.mjs'). Stdout is displayed directly as the run result summary.",
    }),
  ),
  prompt: Type.Optional(
    Type.String({
      description:
        "Instructions for 'agent' mode (required when `execution_mode='agent'`), or an optional human note when `execution_mode='script'`. " +
        "If you bundle files via `files`, reference them at `ATTACHMENTS/<filename>`.",
    }),
  ),
  preset: Type.Optional(
    Type.Union(
      [Type.Literal("daily"), Type.Literal("weekly"), Type.Literal("interval")],
      {
        description:
          "Schedule frequency mode: 'daily', 'weekly', or 'interval'. Required for 'create'; optional for 'update'.",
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
      description: "Day of week for 'weekly': 0=Sun, 1=Mon, ..., 6=Sat. Default: 1.",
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
  executor_agent_id: Type.Optional(
    Type.String({
      description: "In group chats only: optional member agent_id to execute the scheduled task.",
    }),
  ),
  files: Type.Optional(
    Type.Array(
      Type.String({
        description:
          "Optional workspace-relative paths (e.g. 'WORK/pipeline.mjs') to snapshot/overwrite into the task configuration folder (`ATTACHMENTS/` on every run).",
      }),
    ),
  ),
  remove_files: Type.Optional(
    Type.Array(
      Type.String({
        description:
          "Optional for 'update': bundled filenames to remove from the task configuration folder (e.g. ['old_script.py']).",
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
  return name === PROPOSE_SCHEDULE_TOOL || name === PROPOSE_SCHEDULE_MCP_TOOL;
}

export function isListSchedulesToolName(name: unknown): boolean {
  return name === LIST_SCHEDULES_TOOL || name === LIST_SCHEDULES_MCP_TOOL;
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
  if (conv.type === "agent") {
    return record.scope.type === "agent" && record.scope.agentId === conv.agentId;
  }
  return record.scope.type === "group" && record.scope.groupId === conv.groupId;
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
    prompt: string;
    executorAgentId?: string;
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
    return {
      id: rec.id,
      title: rec.title,
      enabled: rec.enabled,
      executionMode,
      ...(rec.command ? { command: rec.command } : {}),
      trigger: rec.trigger,
      prompt: rec.prompt,
      ...(rec.scope.type === "group" ? { executorAgentId: rec.scope.executorAgentId } : {}),
      files,
    };
  });

  const blocks = items.map((item, idx) => {
    const lines = [
      `${idx + 1}. [${item.id}] ${item.title}`,
      `   - status: ${item.enabled ? "enabled" : "paused"}`,
      `   - mode: ${item.executionMode}`,
      `   - trigger: ${item.trigger.kind} "${item.trigger.expr}" (${item.trigger.timezone})`,
      ...(item.executorAgentId ? [`   - executor_agent_id: ${item.executorAgentId}`] : []),
      ...(item.command ? [`   - command: ${JSON.stringify(item.command)}`] : []),
      `   - bundled_files: ${
        item.files.length > 0
          ? item.files.map((f) => `ATTACHMENTS/${f.path} (${f.size}B)`).join(", ")
          : "none"
      }`,
      `   - prompt: ${JSON.stringify(item.prompt)}`,
    ];
    return lines.join("\n");
  });

  return {
    items,
    text: `Scheduled tasks in this conversation (${items.length}):\n\n${blocks.join("\n\n")}`,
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

export function triggerFromProposalParams(
  params: Record<string, unknown>,
  fallbackTimezone?: string,
): ScheduleTrigger {
  if (params.trigger && typeof params.trigger === "object") {
    const tr = params.trigger as Record<string, unknown>;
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

  const preset = String(params.preset ?? params.frequency ?? "daily").trim();
  const timezone =
    typeof params.timezone === "string" && params.timezone.trim()
      ? params.timezone.trim()
      : fallbackTimezone || defaultLocalTimezone();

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
    const dowRaw = params.weekday === undefined ? 1 : Number(params.weekday);
    if (!Number.isInteger(dowRaw) || dowRaw < 0 || dowRaw > 6) {
      throw new Error("weekday must be an integer 0..6 (0=Sun, 1=Mon, ..., 6=Sat)");
    }
    return validateScheduleTrigger({
      kind: "cron",
      expr: `${minute} ${hour} * * ${dowRaw}`,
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
  throw new Error("preset must be 'daily', 'weekly', or 'interval'");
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

function parseRemoveFiles(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new Error("remove_files must be an array of bundled filenames");
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item.trim()) continue;
    const clean = normalizeScheduleBundlePath(item.trim().replace(/^ATTACHMENTS\//i, ""), "en");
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
      `scheduled task '${scheduleId}' does not exist. Call list_schedules first to verify active IDs.`,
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
    const scheduleId =
      typeof params.schedule_id === "string"
        ? params.schedule_id.trim()
        : typeof params.scheduleId === "string"
          ? params.scheduleId.trim()
          : "";
    const action = resolveAction(params, scheduleId);

    if ((action === "update" || action === "delete") && !scheduleId) {
      throw new Error(`schedule_id is required when action is '${action}'`);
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
        `Scheduled task delete proposal prepared (${proposal.id}) [schedule_id=${scheduleId}]: ${proposal.title}`,
        `trigger: ${proposal.trigger.kind} ${proposal.trigger.expr} (${proposal.trigger.timezone})`,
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
    const command = rawCommand || existing?.command || "";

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

    const hasExplicitTrigger =
      params.preset !== undefined ||
      params.frequency !== undefined ||
      params.trigger !== undefined ||
      params.time !== undefined ||
      params.weekday !== undefined ||
      params.interval_value !== undefined ||
      params.interval_unit !== undefined;

    let trigger: ScheduleTrigger;
    if (action === "update" && existing && !hasExplicitTrigger) {
      trigger =
        typeof params.timezone === "string" && params.timezone.trim()
          ? validateScheduleTrigger({
              ...existing.trigger,
              timezone: params.timezone.trim(),
            })
          : existing.trigger;
    } else {
      trigger = triggerFromProposalParams(params, existing?.trigger.timezone);
    }

    const executorRaw =
      typeof params.executor_agent_id === "string"
        ? params.executor_agent_id.trim()
        : typeof params.executorAgentId === "string"
          ? params.executorAgentId.trim()
          : "";

    if (executorRaw && options.groupMemberIds && options.groupMemberIds.length > 0) {
      if (!options.groupMemberIds.includes(executorRaw)) {
        throw new Error(
          `executor_agent_id '${executorRaw}' is not in this group (${options.groupMemberIds.join(", ")})`,
        );
      }
    }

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
      ...(enabled !== undefined ? { enabled } : {}),
      ...(executorRaw ? { executorAgentId: executorRaw } : {}),
      files,
      ...(removeFiles.length > 0 ? { removeFiles } : {}),
    };

    const header =
      action === "update"
        ? `Scheduled task update proposal prepared (${proposal.id}) [schedule_id=${scheduleId}]: ${proposal.title}`
        : `Scheduled task proposal prepared (${proposal.id}): ${proposal.title}`;
    const lines = [
      header,
      `mode: ${executionMode}`,
      `trigger: ${proposal.trigger.kind} ${proposal.trigger.expr} (${proposal.trigger.timezone})`,
    ];
    if (executionMode === "script" && command) {
      lines.push(`command: ${command}`);
    }
    if (enabled !== undefined) {
      lines.push(`enabled: ${enabled}`);
    }
    if (proposal.files.length > 0) {
      lines.push(
        `bundled files (-> ATTACHMENTS/): ${proposal.files.map((f) => `${f.sourcePath} as ATTACHMENTS/${f.bundlePath}`).join(", ")}`,
      );
    }
    if (removeFiles.length > 0) {
      lines.push(`remove bundled files: ${removeFiles.join(", ")}`);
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
      text: `Error: ${message}`,
    };
  }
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

    let trigger: ScheduleTrigger;
    try {
      trigger = triggerFromProposalParams({ trigger: rec.trigger });
    } catch {
      continue;
    }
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
    const removeFiles = Array.isArray(rec.removeFiles)
      ? rec.removeFiles.filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
      : [];
    const executorAgentId =
      typeof rec.executorAgentId === "string" && rec.executorAgentId.trim()
        ? rec.executorAgentId.trim()
        : undefined;
    proposals.push({
      id,
      ...(action !== "create" ? { action } : {}),
      ...(scheduleId ? { scheduleId } : {}),
      title,
      ...(executionMode ? { executionMode } : {}),
      ...(command ? { command } : {}),
      prompt,
      trigger,
      ...(typeof rec.enabled === "boolean" ? { enabled: rec.enabled } : {}),
      ...(executorAgentId ? { executorAgentId } : {}),
      files,
      ...(removeFiles.length > 0 ? { removeFiles } : {}),
    });
  }
  return proposals.length > 0 ? { proposals } : undefined;
}

function parseTriggerLineFromOutput(outText: string): ScheduleTrigger | null {
  const match = outText.match(/^trigger:\s*(cron|interval)\s+(.+?)\s+\(([^)]+)\)$/m);
  if (!match) return null;
  try {
    return validateScheduleTrigger({
      kind: match[1] as "cron" | "interval",
      expr: match[2]!.trim(),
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
    if (record.type !== "dynamic-tool" && record.type !== "tool-propose_schedule") continue;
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

    const headerMatch = outText.match(
      /^Scheduled task(?: (update|delete))? proposal prepared \(([^)]+)\)(?: \[schedule_id=([^\]]+)\])?:\s*(.+)$/m,
    );
    const scheduleId =
      (typeof input.schedule_id === "string" && input.schedule_id.trim()) ||
      (typeof input.scheduleId === "string" && input.scheduleId.trim()) ||
      headerMatch?.[3]?.trim() ||
      "";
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
    const removeFiles = Array.isArray(input.remove_files)
      ? input.remove_files.filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
      : [];
    const executorAgentId =
      typeof input.executor_agent_id === "string" && input.executor_agent_id.trim()
        ? input.executor_agent_id.trim()
        : undefined;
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
      ...(executorAgentId ? { executorAgentId } : {}),
      files,
      ...(removeFiles.length > 0 ? { removeFiles } : {}),
    });
  }
  return proposals.length > 0 ? { proposals } : undefined;
}

/**
 * 在父会话（单聊 / 群执掌）注册 `list_schedules` 与 `propose_schedule` 工具：
 * 支持查询本会话已创建的定时任务，并在对话流渲染新建 / 编辑 / 启停 / 删除确认卡片。
 */
export function createProposeScheduleExtension(
  options: ProposeScheduleBuildOptions,
): ExtensionFactory {
  return (pi) => {
    let started = false;
    const proposed = new Map<string, ProposedSchedule>();

    pi.registerTool(
      defineTool<typeof ListSchedulesParams, { count: number }>({
        name: LIST_SCHEDULES_TOOL,
        label: "List schedules",
        description:
          "List scheduled tasks already created in the current conversation (single-chat agent or group room), including their `schedule_id`, frequency, enabled status, bundled `ATTACHMENTS/` files, and prompt.",
        promptSnippet: "List existing scheduled tasks in this conversation before updating or deleting them",
        parameters: ListSchedulesParams,
        executionMode: "sequential",
        async execute() {
          const res = listScopedSchedules(options);
          return {
            content: [{ type: "text" as const, text: res.text }],
            details: { count: res.items.length },
          };
        },
      }),
    );

    pi.registerTool(
      defineTool<typeof ProposeScheduleParams, ProposeScheduleDetails>({
        name: PROPOSE_SCHEDULE_TOOL,
        label: "Propose schedule",
        description:
          "Prepare a scheduled task confirmation card in chat to create a new recurring task (`action='create'`), update/pause/resume an existing task (`action='update'` + `schedule_id`), or delete an existing task (`action='delete'` + `schedule_id`).",
        promptSnippet: "Create, update, pause/resume, or delete a scheduled task via a user confirmation card",
        promptGuidelines: [
          "When the user wants to create a recurring task, call `propose_schedule` with `action='create'`, `preset`, and optional workspace `files`.",
          "Choose `execution_mode='script'` + `command` (e.g. `python3 ATTACHMENTS/job.py`, zero LLM cost per run) when running a deterministic script and displaying its clean stdout / `ARTIFACT/` output already satisfies the goal; choose `execution_mode='agent'` + `prompt` when each run needs LLM reasoning, summarization, web search, or MCP tools.",
          "When the user wants to edit, reschedule, update scripts for, pause/resume, or delete an existing scheduled task, call `list_schedules` first to find its `schedule_id`, then call `propose_schedule` with `action='update'` (or `action='delete'`) and `schedule_id`.",
          "Never claim a schedule change is already live before the user clicks confirm on the card.",
        ],
        parameters: ProposeScheduleParams,
        executionMode: "sequential",
        async execute(_toolCallId, params) {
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
          return {
            content: [{ type: "text" as const, text: result.text }],
            details: { error: result.error },
          };
        },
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
