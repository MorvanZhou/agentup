import {
  LIST_SCHEDULES_TOOL,
  LIST_TASKS_TOOL,
  PROPOSE_SCHEDULE_TOOL,
  PROPOSE_TASK_TOOL,
  buildProposedSchedule,
  listScopedSchedules,
  type ProposeScheduleBuildOptions,
  type ScheduleConversationScope,
} from "../../tools/propose-schedule.js";
import type { McpTool } from "./server.js";

/**
 * 外部 SDK 父会话：查询当前会话已有任务 + 提议创建 / 编辑 / 启停 / 删除。
 * 权威：`list_tasks` / `propose_task`；一期 alias：`list_schedules` / `propose_schedule`。
 * 模型侧全名 `mcp__agentup__list_tasks` / `mcp__agentup__propose_task`（及旧名）。
 */
export function expectedScheduleMcpToolNames(): string[] {
  return [LIST_TASKS_TOOL, PROPOSE_TASK_TOOL, LIST_SCHEDULES_TOOL, PROPOSE_SCHEDULE_TOOL];
}

export type ScheduleMcpToolsInput = {
  workspaceRoot: string;
  getAllowedRoots?: () => string[];
  groupMemberIds?: readonly string[];
  userDataRoot?: string;
  userId?: string;
  conversationScope?: ScheduleConversationScope;
};

export function proposeScheduleTools(input: ScheduleMcpToolsInput): McpTool[] {
  return [
    listTasksTool(input, LIST_TASKS_TOOL, false),
    proposeTaskTool(input, PROPOSE_TASK_TOOL, false),
    listTasksTool(input, LIST_SCHEDULES_TOOL, true),
    proposeTaskTool(input, PROPOSE_SCHEDULE_TOOL, true),
  ];
}

function listTasksTool(input: ScheduleMcpToolsInput, name: string, alias: boolean): McpTool {
  const base =
    "List tasks already created in the current conversation, including their `task_id`, title, enabled/paused status, trigger(s) (OR), execution mode, home/ dependency files, and prompt.";
  return {
    name,
    description: alias ? `${base} Alias of \`list_tasks\`.` : base,
    inputSchema: {
      type: "object",
      properties: {},
    },
    async handler() {
      const res = listScopedSchedules({
        userDataRoot: input.userDataRoot,
        userId: input.userId,
        conversationScope: input.conversationScope,
      });
      return { text: res.text };
    },
  };
}

function proposeTaskTool(input: ScheduleMcpToolsInput, name: string, alias: boolean): McpTool {
  const base =
    "Prepare a task confirmation card in chat: create (`action='create'`), update/pause/resume (`action='update'` + `task_id`), or delete (`action='delete'` + `task_id`). " +
    "Triggers: single shortcut via `preset` ('daily'|'weekly'|'interval'|'cron'|'condition'), or multiple OR triggers via `triggers[]`. " +
    "Executor: prefer `execution_mode='script'` + `command` (zero LLM) when script stdout/`ARTIFACT/` is enough; use `execution_mode='agent'` + `prompt` when each run needs LLM/MCP, or must reuse the user's logged-in Browser Use (`mcp__browser__*` — script has no that login).";
  return {
    name,
    description: alias ? `${base} Alias of \`propose_task\`.` : base,
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["create", "update", "delete"],
          description:
            "Proposal action: 'create' (default for new tasks), 'update' (modify or pause/resume an existing task), or 'delete' (propose deleting an existing task).",
        },
        task_id: {
          type: "string",
          description:
            "Target task ID from `mcp__agentup__list_tasks` when `action` is 'update' or 'delete'.",
        },
        schedule_id: {
          type: "string",
          description:
            "Alias of `task_id` (legacy). Prefer `task_id`.",
        },
        id: {
          type: "string",
          description: "Optional stable proposal slug id.",
        },
        title: {
          type: "string",
          description: "Short task title (max 120 chars). Required for 'create'; optional for 'update'.",
        },
        execution_mode: {
          type: "string",
          enum: ["agent", "script"],
          description:
            "Execution mode: 'script' to execute `command` directly via host shell with zero LLM cost (stdout becomes the run result summary); 'agent' (default) when each run needs LLM reasoning, summarization, MCP tools, or the user's logged-in Browser Use session (`mcp__browser__*` — script mode has no browser login / MCP).",
        },
        command: {
          type: "string",
          description:
            "Shell command run from the task's permanent home directory when `execution_mode='script'` (e.g. 'python3 report.py'). Not the condition probe.",
        },
        prompt: {
          type: "string",
          description:
            "Instructions for 'agent' mode (required when `execution_mode='agent'`), or an optional human note when `execution_mode='script'`. Reference home files with relative paths (e.g. `job.py`), never `ATTACHMENTS/`.",
        },
        preset: {
          type: "string",
          enum: ["daily", "weekly", "interval", "cron", "condition"],
          description:
            "Single-trigger shortcut. Use `triggers` for multiple OR triggers. 'cron' needs `cron_expr`; 'condition' needs `condition_command`.",
        },
        time: {
          type: "string",
          description: "24h clock time 'HH:mm' for 'daily' or 'weekly' (e.g. '09:00').",
        },
        weekday: {
          type: "number",
          description: "Legacy single day for 'weekly': 0=Sun … 6=Sat. Prefer `weekdays`.",
        },
        weekdays: {
          type: "array",
          items: { type: "number" },
          description: "Days of week for 'weekly' (0=Sun … 6=Sat), e.g. [1,3,5].",
        },
        interval_value: {
          type: "number",
          description: "Positive integer interval amount for 'interval' preset (e.g. 2).",
        },
        interval_unit: {
          type: "string",
          enum: ["m", "h", "d"],
          description: "Interval unit for 'interval' preset: 'm', 'h', or 'd'.",
        },
        cron_expr: {
          type: "string",
          description:
            "Bare 5-field cron when `preset='cron'` (e.g. 0 9 * * 1-5). Do not wrap in quotes; prefer preset='daily' + time='HH:mm' for everyday clock times.",
        },
        condition_command: {
          type: "string",
          description:
            "Local probe command for condition triggers (exit 0 fires executor). Use with `preset='condition'`, or alone (inferred), or inside `triggers[]` with `kind:'condition'` / `preset:'condition'`. Distinct from script `command`.",
        },
        condition_interval: {
          type: "string",
          description: "Probe poll interval for condition triggers (e.g. '1m', '5m'). Default '1m'.",
        },
        triggers: {
          type: "array",
          items: { type: "object", additionalProperties: true },
          description:
            "OR trigger list. Prefer flat `{preset:'condition', condition_command, condition_interval?}` or raw `{kind:'condition', command, interval?}`. Mixed `{kind:'condition', condition_command}` is also accepted. When set, top-level `preset` is ignored.",
        },
        timezone: {
          type: "string",
          description: "IANA timezone (e.g. 'Asia/Shanghai'). Defaults to local timezone.",
        },
        enabled: {
          type: "boolean",
          description: "Optional for 'update': false to pause the task, true to resume.",
        },
        executor_agent_id: {
          type: "string",
          description: "In group chats only: optional member agent_id to execute the task.",
        },
        staging_dir: {
          type: "string",
          description:
            "Optional existing directory inside this conversation workspace, e.g. 'WORK/daily-report'. On confirmation its whole tree replaces the task home.",
        },
        files: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional workspace-relative paths (e.g. ['WORK/pipeline.mjs']) to snapshot/overwrite into the task home/ (prefer staging_dir for a whole tree).",
        },
        remove_files: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional for 'update': home-relative filenames to remove from the task home/.",
        },
      },
    },
    async handler(args) {
      const opts: ProposeScheduleBuildOptions = {
        workspaceRoot: input.workspaceRoot,
        allowedRoots: input.getAllowedRoots?.() ?? [],
        groupMemberIds: input.groupMemberIds,
        userDataRoot: input.userDataRoot,
        userId: input.userId,
        conversationScope: input.conversationScope,
      };
      const result = buildProposedSchedule(opts, args);
      return result.ok ? { text: result.text } : { text: result.text, isError: true };
    },
  };
}
