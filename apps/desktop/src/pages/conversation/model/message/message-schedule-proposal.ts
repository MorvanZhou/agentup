import type {
  ScheduleExecutionModeDto,
  ScheduleLinkedSurfaceDto,
  ScheduleTriggerDto,
} from "../../../../shared/api/runtime/schedules";
import {
  isInterruptedToolOutput,
  isToolFailureOutput,
  unwrapAgentUpMcpShell,
  unwrapSdkToolResultText,
} from "../../components/chat-main/chat/thread/assistant-ui/tools/shared/tool-args";
import {
  buildTriggerFromPreset,
  localTimezone,
  sortWeekdays,
} from "../../../schedules/model/schedule-view";

export type ScheduleProposalAction = "create" | "update" | "delete";

export type ProposedScheduleFile = {
  sourcePath: string;
  bundlePath: string;
  size?: number;
};

export type ProposedScheduleItem = {
  id: string;
  action: ScheduleProposalAction;
  scheduleId?: string;
  title: string;
  executionMode?: ScheduleExecutionModeDto;
  command?: string;
  prompt: string;
  /** 兼容视图：首个触发器（与 triggers[0] 对齐）。 */
  trigger: ScheduleTriggerDto;
  /** 全部触发器（OR）；缺省视为 `[trigger]`。 */
  triggers?: ScheduleTriggerDto[];
  /** 是否在本次提议中显式指定了新的触发规则（update 未传 preset 时由原任务补齐）。 */
  hasExplicitTrigger?: boolean;
  enabled?: boolean;
  /** 展示挂靠。旧气泡若只带 scope，解析时投影到这里。 */
  linkedSurfaces?: ScheduleLinkedSurfaceDto[];
  /** 确认后从当前会话工作区整树同步到任务 home/ 的目录。 */
  stagingDir?: string;
  files: ProposedScheduleFile[];
  removeFiles?: string[];
};

export type AgentUpScheduleProposal = {
  proposals: ProposedScheduleItem[];
};

/** 旧提议卡可能只带 scope；读入时投影成展示挂靠，丢掉执行者。 */
function readProposalSurfaces(rec: Record<string, unknown>): ScheduleLinkedSurfaceDto[] {
  const rawList = rec.linkedSurfaces ?? rec.linked_surfaces;
  if (Array.isArray(rawList)) {
    const surfaces: ScheduleLinkedSurfaceDto[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const surface = item as Record<string, unknown>;
      if (surface.type === "agent" && typeof surface.agentId === "string" && surface.agentId.trim()) {
        surfaces.push({ type: "agent", agentId: surface.agentId.trim() });
      } else if (
        surface.type === "group" &&
        typeof surface.groupId === "string" &&
        surface.groupId.trim()
      ) {
        surfaces.push({ type: "group", groupId: surface.groupId.trim() });
      }
    }
    return surfaces;
  }
  if (rec.scope && typeof rec.scope === "object") {
    const sc = rec.scope as Record<string, unknown>;
    if (sc.type === "group" && typeof sc.groupId === "string" && sc.groupId.trim()) {
      return [{ type: "group", groupId: sc.groupId.trim() }];
    }
    if (sc.type === "agent" && typeof sc.agentId === "string" && sc.agentId.trim()) {
      return [{ type: "agent", agentId: sc.agentId.trim() }];
    }
  }
  return [];
}

export function isProposeScheduleToolName(name: unknown): boolean {
  return (
    name === "propose_task" ||
    name === "mcp__agentup__propose_task" ||
    name === "propose_schedule" ||
    name === "mcp__agentup__propose_schedule"
  );
}

/** 从 UIMessage.metadata 读出本回合登记的定时任务提议。 */
export function readAgentUpScheduleProposals(
  metadata: unknown,
): AgentUpScheduleProposal | null {
  if (!metadata || typeof metadata !== "object") return null;
  const custom = (metadata as { custom?: unknown }).custom;
  const raw =
    custom && typeof custom === "object"
      ? (custom as { agentUpScheduleProposal?: unknown }).agentUpScheduleProposal
      : (metadata as { agentUpScheduleProposal?: unknown }).agentUpScheduleProposal;
  return parseAgentUpScheduleProposals(raw);
}

/** 气泡脚任务确认卡：优先 metadata 投影，回落本条 propose_task / propose_schedule 工具入参。 */
export function resolveMessageScheduleProposals(
  metadata: unknown,
  parts: unknown,
): AgentUpScheduleProposal | null {
  return readAgentUpScheduleProposals(metadata) ?? scheduleProposalsFromParts(parts);
}

export function parseAgentUpScheduleProposals(
  raw: unknown,
): AgentUpScheduleProposal | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const rawList = Array.isArray(record.proposals)
    ? record.proposals
    : typeof record.title === "string"
      ? [record]
      : [];
  if (rawList.length === 0) return null;

  const proposals: ProposedScheduleItem[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const parsed = parseSingleProposal(item);
    if (!parsed || seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    proposals.push(parsed);
  }
  return proposals.length > 0 ? { proposals } : null;
}

function resolveAction(
  rawAction: unknown,
  scheduleId: string,
): ScheduleProposalAction {
  if (rawAction === "delete") return "delete";
  if (rawAction === "update") return "update";
  if (rawAction === "create") return "create";
  return scheduleId ? "update" : "create";
}

function parseSingleProposal(raw: unknown): ProposedScheduleItem | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const scheduleId =
    typeof rec.taskId === "string"
      ? rec.taskId.trim()
      : typeof rec.task_id === "string"
        ? rec.task_id.trim()
        : typeof rec.scheduleId === "string"
          ? rec.scheduleId.trim()
          : typeof rec.schedule_id === "string"
            ? rec.schedule_id.trim()
            : "";
  const action = resolveAction(rec.action, scheduleId);
  if ((action === "update" || action === "delete") && !scheduleId) return null;

  const title = typeof rec.title === "string" ? rec.title.trim() : "";
  const rawMode = rec.executionMode ?? rec.execution_mode;
  const command = typeof rec.command === "string" ? rec.command.trim() : "";
  const prompt = typeof rec.prompt === "string" ? rec.prompt.trim() : "";
  const executionMode: ScheduleExecutionModeDto | undefined =
    rawMode === "script" || (command && !prompt)
      ? "script"
      : rawMode === "agent"
        ? "agent"
        : undefined;
  if (!title) return null;
  if (action !== "delete") {
    if (executionMode === "script") {
      if (!command) return null;
    } else if (!prompt) {
      return null;
    }
  }

  const triggersFromArray = Array.isArray(rec.triggers)
    ? rec.triggers
        .map((item) => parseTriggerDto(item))
        .filter((item): item is ScheduleTriggerDto => item !== null)
    : [];
  const singleTrigger = parseTriggerDto(rec.trigger);
  const triggers =
    triggersFromArray.length > 0
      ? triggersFromArray
      : singleTrigger
        ? [singleTrigger]
        : [];
  const trigger = triggers[0];
  if (!trigger) return null;

  const linkedSurfaces = readProposalSurfaces(rec);

  const files: ProposedScheduleFile[] = [];
  if (Array.isArray(rec.files)) {
    for (const f of rec.files) {
      if (typeof f === "string" && f.trim()) {
        const clean = f.trim().replace(/^@+/, "");
        const base = clean.split(/[\\/]/).pop() || clean;
        files.push({ sourcePath: clean, bundlePath: base });
      } else if (f && typeof f === "object") {
        const fo = f as Record<string, unknown>;
        const sourcePath = typeof fo.sourcePath === "string" ? fo.sourcePath.trim() : "";
        const bundlePath = typeof fo.bundlePath === "string" ? fo.bundlePath.trim() : "";
        if (!sourcePath || !bundlePath) continue;
        files.push({
          sourcePath,
          bundlePath,
          ...(typeof fo.size === "number" && Number.isFinite(fo.size)
            ? { size: fo.size }
            : {}),
        });
      }
    }
  }

  const removeFiles = Array.isArray(rec.removeFiles)
    ? rec.removeFiles.filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
    : [];

  const id =
    typeof rec.id === "string" && rec.id.trim()
      ? rec.id.trim()
      : slugifyId(
          `${action}-${scheduleId || title}-${
            trigger.kind === "condition"
              ? trigger.command
              : trigger.kind === "manual"
                ? "manual"
                : trigger.expr
          }`,
        );
  const stagingDir =
    typeof rec.stagingDir === "string" && rec.stagingDir.trim()
      ? rec.stagingDir.trim()
      : typeof rec.staging_dir === "string" && rec.staging_dir.trim()
        ? rec.staging_dir.trim()
        : undefined;

  return {
    id,
    action,
    ...(scheduleId ? { scheduleId } : {}),
    title,
    ...(executionMode ? { executionMode } : {}),
    ...(command ? { command } : {}),
    prompt,
    trigger,
    ...(triggers.length > 1 ? { triggers } : {}),
    hasExplicitTrigger: true,
    ...(typeof rec.enabled === "boolean" ? { enabled: rec.enabled } : {}),
    ...(linkedSurfaces.length > 0 ? { linkedSurfaces } : {}),
    ...(stagingDir ? { stagingDir } : {}),
    files,
    ...(removeFiles.length > 0 ? { removeFiles } : {}),
  };
}

/**
 * 条件探针命令。
 * - raw `{kind:'condition'}`：优先 `command`，再 `condition_command`
 * - flat / 顶层：优先 `condition_command`（顶层 `command` 是脚本执行命令）
 */
function resolveConditionCommandField(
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

function resolveConditionIntervalField(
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

function hasFlatConditionCommandField(rec: Record<string, unknown>): boolean {
  for (const key of ["condition_command", "conditionCommand"] as const) {
    const v = rec[key];
    if (typeof v === "string" && v.trim()) return true;
  }
  return false;
}

function parseTriggerDto(raw: unknown): ScheduleTriggerDto | null {
  if (!raw || typeof raw !== "object") return null;
  const triggerRaw = raw as Record<string, unknown>;
  if (triggerRaw.kind === "manual" || triggerRaw.type === "manual") {
    return { kind: "manual" };
  }
  if (triggerRaw.kind === "condition") {
    // 模型常发 {kind:'condition', condition_command}（无 command）
    const command = resolveConditionCommandField(triggerRaw, "raw");
    if (!command) return null;
    return {
      kind: "condition",
      command,
      interval: resolveConditionIntervalField(triggerRaw, "raw"),
    };
  }
  if (
    (triggerRaw.kind === "cron" || triggerRaw.kind === "interval") &&
    typeof triggerRaw.expr === "string" &&
    triggerRaw.expr.trim()
  ) {
    return {
      kind: triggerRaw.kind,
      expr: triggerRaw.expr.trim(),
      timezone:
        typeof triggerRaw.timezone === "string" && triggerRaw.timezone.trim()
          ? triggerRaw.timezone.trim()
          : localTimezone(),
    };
  }
  return null;
}

function parseTriggerLine(outText: string): ScheduleTriggerDto | null {
  if (/^trigger:\s*manual(?:\s+only)?\s*$/m.test(outText)) {
    return { kind: "manual" };
  }
  const conditionMatch = outText.match(
    /^trigger:\s*condition\s+"(.+?)"\s+every\s+(\S+)\s*$/m,
  );
  if (conditionMatch) {
    return {
      kind: "condition",
      command: conditionMatch[1]!.trim(),
      interval: conditionMatch[2]!.trim() || "1m",
    };
  }
  const match = outText.match(/^trigger:\s*(cron|interval)\s+(.+?)\s+\(([^)]+)\)$/m);
  if (!match) return null;
  // 旧工具摘要可能是 cron "0 7 * * *"；剥掉成对引号，避免确认时 Cron 数值越界："0
  return {
    kind: match[1] as "cron" | "interval",
    expr: stripWrappingQuotes(match[2] ?? ""),
    timezone: match[3]!.trim() || localTimezone(),
  };
}

/** 剥一层成对 " 或 '，与 runtime stripWrappingQuotes 对齐。 */
function stripWrappingQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 2) return trimmed;
  const start = trimmed[0];
  const end = trimmed[trimmed.length - 1];
  if ((start === '"' && end === '"') || (start === "'" && end === "'")) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * SDK MCP 回合或群旧行未带 custom 投影时，从已完成的 propose_task / propose_schedule 工具 part 回落：
 * 兼容 assistant-ui 转换后的 `tool-call`（`args` / `result`）与原始 AI SDK `dynamic-tool`（`input` / `output`）。
 */
export function scheduleProposalsFromParts(
  parts: unknown,
): AgentUpScheduleProposal | null {
  if (!Array.isArray(parts)) return null;
  const proposals: ProposedScheduleItem[] = [];
  const seen = new Set<string>();

  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    const record = part as {
      type?: unknown;
      toolName?: unknown;
      state?: unknown;
      isError?: unknown;
      args?: unknown;
      result?: unknown;
      input?: unknown;
      output?: unknown;
    };

    const isAuiToolCall = record.type === "tool-call";
    const isAiSdkTool =
      record.type === "dynamic-tool" ||
      record.type === "tool-propose_schedule" ||
      record.type === "tool-propose_task";
    if (!isAuiToolCall && !isAiSdkTool) continue;

    const rawArgs = isAuiToolCall ? record.args : record.input;
    const unwrapped = unwrapAgentUpMcpShell(
      typeof record.toolName === "string" ? record.toolName : "",
      rawArgs,
    );
    if (!isProposeScheduleToolName(unwrapped.toolName)) continue;

    if (isAuiToolCall) {
      if (record.result === undefined) continue;
      if (
        record.isError === true ||
        isToolFailureOutput(record.result) ||
        isInterruptedToolOutput(record.result)
      ) {
        continue;
      }
    } else {
      if (record.state && record.state !== "output-available") continue;
      if (
        isToolFailureOutput(record.output) ||
        isInterruptedToolOutput(record.output)
      ) {
        continue;
      }
    }

    const rawOut = isAuiToolCall ? record.result : record.output;
    const outText = unwrapSdkToolResultText(rawOut);
    if (outText.trim().startsWith("Error:")) continue;

    const input = unwrapped.args;
    // 兼容新旧头：Task / Scheduled task；task_id / schedule_id
    const headerMatch = outText.match(
      /^(?:Task|Scheduled task)(?: (update|delete))? proposal prepared \(([^)]+)\)(?: \[(?:task_id|schedule_id)=([^\]]+)\])?:\s*(.+)$/m,
    );
    const scheduleId =
      (typeof input.task_id === "string" && input.task_id.trim()) ||
      (typeof input.taskId === "string" && input.taskId.trim()) ||
      (typeof input.schedule_id === "string" && input.schedule_id.trim()) ||
      (typeof input.scheduleId === "string" && input.scheduleId.trim()) ||
      headerMatch?.[3]?.trim() ||
      "";
    const action = resolveAction(input.action ?? headerMatch?.[1], scheduleId);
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
    const executionMode: ScheduleExecutionModeDto | undefined =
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

    const presetRaw = input.preset ?? input.frequency;
    const hasExplicitTrigger =
      presetRaw === "daily" ||
      presetRaw === "weekly" ||
      presetRaw === "interval" ||
      presetRaw === "cron" ||
      presetRaw === "manual" ||
      presetRaw === "condition" ||
      Array.isArray(input.triggers) ||
      typeof input.time === "string" ||
      typeof input.interval_value === "number" ||
      typeof input.cron_expr === "string" ||
      typeof input.condition_command === "string";

    let triggers: ScheduleTriggerDto[] = [];
    if (Array.isArray(input.triggers)) {
      triggers = input.triggers
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const rec = item as Record<string, unknown>;
          const asDto = parseTriggerDto(rec);
          if (asDto) return asDto;
          return triggerFromFlatInput(rec);
        })
        .filter((item): item is ScheduleTriggerDto => item !== null);
    }

    let trigger: ScheduleTriggerDto | null =
      triggers[0] ?? parseTriggerLine(outText) ?? triggerFromFlatInput(input);
    if (!trigger) {
      if (action === "create") continue;
      trigger = { kind: "cron", expr: "0 9 * * *", timezone: localTimezone() };
    }
    if (triggers.length === 0) triggers = [trigger];

    const files: ProposedScheduleFile[] = [];
    if (Array.isArray(input.files)) {
      for (const rawFile of input.files) {
        if (typeof rawFile !== "string" || !rawFile.trim()) continue;
        const clean = rawFile.trim().replace(/^@+/, "");
        const base = clean.split(/[\\/]/).pop() || clean;
        files.push({ sourcePath: clean, bundlePath: base });
      }
    }
    const rawRemove = input.remove_files ?? input.removeFiles;
    const removeFiles = Array.isArray(rawRemove)
      ? rawRemove
          .filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
          .map((x) => x.trim().replace(/^(?:ATTACHMENTS\/|home\/)/i, ""))
      : [];

    const id =
      (typeof input.id === "string" && input.id.trim()) ||
      headerMatch?.[2]?.trim() ||
      slugifyId(
        `${action}-${scheduleId || title}-${
          trigger.kind === "condition"
            ? trigger.command
            : trigger.kind === "manual"
              ? "manual"
              : trigger.expr
        }`,
      );
    if (seen.has(id)) continue;
    seen.add(id);
    const linkedSurfaces = readProposalSurfaces(input);
    const stagingDirRaw = input.staging_dir ?? input.stagingDir;
    const stagingDir =
      typeof stagingDirRaw === "string" && stagingDirRaw.trim()
        ? stagingDirRaw.trim()
        : undefined;
    proposals.push({
      id,
      action,
      ...(scheduleId ? { scheduleId } : {}),
      title,
      ...(executionMode ? { executionMode } : {}),
      ...(command ? { command } : {}),
      prompt,
      trigger,
      ...(triggers.length > 1 ? { triggers } : {}),
      hasExplicitTrigger: hasExplicitTrigger || Boolean(parseTriggerLine(outText)),
      ...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
      ...(linkedSurfaces.length > 0 ? { linkedSurfaces } : {}),
      ...(stagingDir ? { stagingDir } : {}),
      files,
      ...(removeFiles.length > 0 ? { removeFiles } : {}),
    });
  }
  return proposals.length > 0 ? { proposals } : null;
}

/** 从扁平工具入参拼一个触发器（parts 回落；与 runtime propose_task 字段对齐）。 */
function triggerFromFlatInput(
  input: Record<string, unknown>,
): ScheduleTriggerDto | null {
  // 仅有 condition_command、未写 preset 时推断条件探针（勿默成 daily / null）
  const presetRaw =
    input.preset ??
    input.frequency ??
    (hasFlatConditionCommandField(input) ? "condition" : undefined);
  const timezone =
    typeof input.timezone === "string" && input.timezone.trim()
      ? input.timezone.trim()
      : localTimezone();

  if (presetRaw === "condition") {
    const conditionCommand = resolveConditionCommandField(input, "flat");
    if (!conditionCommand) return null;
    return {
      kind: "condition",
      command: conditionCommand,
      interval: resolveConditionIntervalField(input, "flat"),
    };
  }
  if (presetRaw === "manual") {
    return { kind: "manual" };
  }

  if (presetRaw === "cron") {
    const cronExpr = stripWrappingQuotes(
      (typeof input.cron_expr === "string" && input.cron_expr.trim()) ||
        (typeof input.cronExpr === "string" && input.cronExpr.trim()) ||
        "",
    );
    if (!cronExpr) return null;
    return { kind: "cron", expr: cronExpr, timezone };
  }

  if (
    presetRaw === "daily" ||
    presetRaw === "weekly" ||
    presetRaw === "interval"
  ) {
    const rawAmount = Number(input.interval_value ?? input.intervalAmount ?? 1);
    const rawUnit = input.interval_unit ?? input.intervalUnit;
    const weekdaysRaw = Array.isArray(input.weekdays)
      ? input.weekdays.map((d) => String(d))
      : typeof input.weekday === "number" || typeof input.weekday === "string"
        ? [String(input.weekday)]
        : ["1"];
    const weekdays = sortWeekdays(weekdaysRaw);
    return buildTriggerFromPreset({
      preset: presetRaw,
      time:
        typeof input.time === "string" && input.time.trim()
          ? input.time.trim()
          : "09:00",
      weekdays: weekdays.length > 0 ? weekdays : ["1"],
      intervalAmount: Number.isFinite(rawAmount) ? Math.max(1, Math.floor(rawAmount)) : 1,
      intervalUnit: rawUnit === "m" || rawUnit === "h" || rawUnit === "d" ? rawUnit : "h",
      cronExpr: "0 9 * * *",
      timezone,
    });
  }
  return null;
}

function slugifyId(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "schedule-proposal";
}
