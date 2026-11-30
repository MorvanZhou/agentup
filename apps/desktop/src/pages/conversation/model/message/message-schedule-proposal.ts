import type {
  ScheduleExecutionModeDto,
  ScheduleScopeDto,
  ScheduleTriggerDto,
} from "../../../../shared/api/runtime/schedules";
import {
  isInterruptedToolOutput,
  isToolFailureOutput,
  unwrapAgentUpMcpShell,
  unwrapSdkToolResultText,
} from "../../components/chat-main/shared/thread/assistant-ui/tools/shared/tool-args";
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
  trigger: ScheduleTriggerDto;
  /** 是否在本次提议中显式指定了新的触发规则（update 未传 preset 时由原任务补齐）。 */
  hasExplicitTrigger?: boolean;
  enabled?: boolean;
  scope?: ScheduleScopeDto;
  executorAgentId?: string;
  files: ProposedScheduleFile[];
  removeFiles?: string[];
};

export type AgentUpScheduleProposal = {
  proposals: ProposedScheduleItem[];
};

export function isProposeScheduleToolName(name: unknown): boolean {
  return name === "propose_schedule" || name === "mcp__agentup__propose_schedule";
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

/** 气泡脚定时任务确认卡：优先 metadata 投影，回落本条 propose_schedule / mcp__agentup__propose_schedule 工具入参。 */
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
    typeof rec.scheduleId === "string"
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

  const triggerRaw = rec.trigger && typeof rec.trigger === "object"
    ? (rec.trigger as Record<string, unknown>)
    : null;
  if (
    !triggerRaw ||
    (triggerRaw.kind !== "cron" && triggerRaw.kind !== "interval") ||
    typeof triggerRaw.expr !== "string" ||
    !triggerRaw.expr.trim()
  ) {
    return null;
  }
  const trigger: ScheduleTriggerDto = {
    kind: triggerRaw.kind,
    expr: triggerRaw.expr.trim(),
    timezone:
      typeof triggerRaw.timezone === "string" && triggerRaw.timezone.trim()
        ? triggerRaw.timezone.trim()
        : localTimezone(),
  };

  let scope: ScheduleScopeDto | undefined;
  if (rec.scope && typeof rec.scope === "object") {
    const sc = rec.scope as Record<string, unknown>;
    if (
      sc.type === "group" &&
      typeof sc.groupId === "string" &&
      sc.groupId.trim()
    ) {
      scope = {
        type: "group",
        groupId: sc.groupId.trim(),
        executorAgentId:
          typeof sc.executorAgentId === "string" ? sc.executorAgentId.trim() : "",
      };
    } else if (
      sc.type === "agent" &&
      typeof sc.agentId === "string" &&
      sc.agentId.trim()
    ) {
      scope = { type: "agent", agentId: sc.agentId.trim() };
    }
  }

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
      : slugifyId(`${action}-${scheduleId || title}-${trigger.expr}`);
  const executorAgentId =
    typeof rec.executorAgentId === "string" && rec.executorAgentId.trim()
      ? rec.executorAgentId.trim()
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
    hasExplicitTrigger: true,
    ...(typeof rec.enabled === "boolean" ? { enabled: rec.enabled } : {}),
    ...(scope ? { scope } : {}),
    ...(executorAgentId ? { executorAgentId } : {}),
    files,
    ...(removeFiles.length > 0 ? { removeFiles } : {}),
  };
}

function parseTriggerLine(outText: string): ScheduleTriggerDto | null {
  const match = outText.match(/^trigger:\s*(cron|interval)\s+(.+?)\s+\(([^)]+)\)$/m);
  if (!match) return null;
  return {
    kind: match[1] as "cron" | "interval",
    expr: match[2]!.trim(),
    timezone: match[3]!.trim() || localTimezone(),
  };
}

/**
 * SDK MCP 回合或群旧行未带 custom 投影时，从已完成的 propose_schedule 工具 part 回落：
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
      record.type === "dynamic-tool" || record.type === "tool-propose_schedule";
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
    const headerMatch = outText.match(
      /^Scheduled task(?: (update|delete))? proposal prepared \(([^)]+)\)(?: \[schedule_id=([^\]]+)\])?:\s*(.+)$/m,
    );
    const scheduleId =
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
      typeof input.time === "string" ||
      typeof input.interval_value === "number";

    let trigger = parseTriggerLine(outText);
    if (!trigger) {
      if (
        presetRaw === "daily" ||
        presetRaw === "weekly" ||
        presetRaw === "interval"
      ) {
        const timezone =
          typeof input.timezone === "string" && input.timezone.trim()
            ? input.timezone.trim()
            : localTimezone();
        const rawAmount = Number(input.interval_value ?? input.intervalAmount ?? 1);
        const rawUnit = input.interval_unit ?? input.intervalUnit;
        // 旧工具仍可能只给单个 weekday；新字段 weekdays 优先
        const weekdaysRaw = Array.isArray(input.weekdays)
          ? input.weekdays.map((d) => String(d))
          : typeof input.weekday === "number" || typeof input.weekday === "string"
            ? [String(input.weekday)]
            : ["1"];
        const weekdays = sortWeekdays(weekdaysRaw);
        trigger = buildTriggerFromPreset({
          preset: presetRaw,
          time:
            typeof input.time === "string" && input.time.trim()
              ? input.time.trim()
              : "09:00",
          weekdays: weekdays.length > 0 ? weekdays : ["1"],
          intervalAmount: Number.isFinite(rawAmount) ? Math.max(1, Math.floor(rawAmount)) : 1,
          intervalUnit:
            rawUnit === "m" || rawUnit === "h" || rawUnit === "d" ? rawUnit : "h",
          cronExpr: "0 9 * * *",
          timezone,
        });
      } else if (action === "create") {
        continue;
      } else {
        trigger = { kind: "cron", expr: "0 9 * * *", timezone: localTimezone() };
      }
    }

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
          .map((x) => x.trim().replace(/^ATTACHMENTS\//i, ""))
      : [];

    const id =
      (typeof input.id === "string" && input.id.trim()) ||
      headerMatch?.[2]?.trim() ||
      slugifyId(`${action}-${scheduleId || title}-${trigger.expr}`);
    if (seen.has(id)) continue;
    seen.add(id);
    const executorRaw = input.executor_agent_id ?? input.executorAgentId;
    const executorAgentId =
      typeof executorRaw === "string" && executorRaw.trim()
        ? executorRaw.trim()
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
      hasExplicitTrigger: hasExplicitTrigger || Boolean(parseTriggerLine(outText)),
      ...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
      ...(executorAgentId ? { executorAgentId } : {}),
      files,
      ...(removeFiles.length > 0 ? { removeFiles } : {}),
    });
  }
  return proposals.length > 0 ? { proposals } : null;
}

function slugifyId(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "schedule-proposal";
}
