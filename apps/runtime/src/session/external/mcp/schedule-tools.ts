import {
  LIST_SCHEDULES_TOOL,
  PROPOSE_SCHEDULE_TOOL,
  buildProposedSchedule,
  listScopedSchedules,
  type ProposeScheduleBuildOptions,
  type ScheduleConversationScope,
} from "../../tools/propose-schedule.js";
import type { McpTool } from "./server.js";

/**
 * 外部 SDK 父会话：查询当前会话已有定时任务 + 提议创建 / 编辑 / 启停 / 删除定时任务。
 * 与 Pi builtin `list_schedules` / `propose_schedule` 同语义；
 * 模型侧全名 `mcp__agentup__list_schedules` / `mcp__agentup__propose_schedule`。
 */
export function expectedScheduleMcpToolNames(): string[] {
  return [LIST_SCHEDULES_TOOL, PROPOSE_SCHEDULE_TOOL];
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
  return [listSchedulesTool(input), proposeScheduleTool(input)];
}

function listSchedulesTool(input: ScheduleMcpToolsInput): McpTool {
  return {
    name: LIST_SCHEDULES_TOOL,
    description:
      "List scheduled tasks already created in the current conversation, including their `schedule_id`, title, enabled/paused status, trigger, bundled `ATTACHMENTS/` files, and prompt.",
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

function proposeScheduleTool(input: ScheduleMcpToolsInput): McpTool {
  return {
    name: PROPOSE_SCHEDULE_TOOL,
    description:
      "Prepare a scheduled task confirmation card in chat: create a new task (`action='create'`), update/pause/resume an existing task (`action='update'` + `schedule_id`), or delete an existing task (`action='delete'` + `schedule_id`). " +
      "Prefer `execution_mode='script'` + `command` (zero LLM cost per run) when a deterministic script's stdout or `ARTIFACT/` files already fulfill the goal; use `execution_mode='agent'` + `prompt` when each run needs LLM reasoning or MCP tools.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["create", "update", "delete"],
          description:
            "Proposal action: 'create' (default for new tasks), 'update' (modify or pause/resume an existing task), or 'delete' (propose deleting an existing task).",
        },
        schedule_id: {
          type: "string",
          description:
            "Target schedule ID from `mcp__agentup__list_schedules` when `action` is 'update' or 'delete'.",
        },
        id: {
          type: "string",
          description: "Optional stable proposal slug id.",
        },
        title: {
          type: "string",
          description: "Short scheduled task title (max 120 chars). Required for 'create'; optional for 'update'.",
        },
        execution_mode: {
          type: "string",
          enum: ["agent", "script"],
          description:
            "Execution mode: 'script' to execute `command` directly via host shell with zero LLM cost (stdout becomes the run result summary); 'agent' (default) when each run needs LLM reasoning, summarization, or MCP tools.",
        },
        command: {
          type: "string",
          description:
            "Shell command run inside the isolated run workspace when `execution_mode='script'` (e.g. 'python3 ATTACHMENTS/report.py').",
        },
        prompt: {
          type: "string",
          description:
            "Instructions for 'agent' mode (required when `execution_mode='agent'`), or an optional human note when `execution_mode='script'`. Reference bundled files as `ATTACHMENTS/<filename>`.",
        },
        preset: {
          type: "string",
          enum: ["daily", "weekly", "interval"],
          description: "Schedule frequency mode: 'daily', 'weekly', or 'interval'. Required for 'create'; optional for 'update'.",
        },
        time: {
          type: "string",
          description: "24h clock time 'HH:mm' for 'daily' or 'weekly' (e.g. '09:00').",
        },
        weekday: {
          type: "number",
          description: "Day of week for 'weekly': 0=Sun, 1=Mon, ..., 6=Sat. Default: 1.",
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
        timezone: {
          type: "string",
          description: "IANA timezone (e.g. 'Asia/Shanghai'). Defaults to local timezone.",
        },
        enabled: {
          type: "boolean",
          description: "Optional for 'update': false to pause the scheduled task, true to resume.",
        },
        executor_agent_id: {
          type: "string",
          description: "In group chats only: optional member agent_id to execute the scheduled task.",
        },
        files: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional workspace-relative paths (e.g. ['WORK/pipeline.mjs']) to snapshot/overwrite into the task configuration folder.",
        },
        remove_files: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional for 'update': bundled filenames to remove from the task configuration folder.",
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
