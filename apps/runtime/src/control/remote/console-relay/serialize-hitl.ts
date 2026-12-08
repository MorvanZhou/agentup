import type { AskUserRequest } from "../../../session/tools/index.js";

export function serializeAsk(req: AskUserRequest): Record<string, unknown> {
  return {
    id: req.id,
    agent_id: req.agentId,
    tool_call_id: req.toolCallId,
    questions: req.questions,
    ...(req.groupId ? { group_id: req.groupId } : {}),
  };
}

export function serializeApproval(req: {
  id: string;
  agentId: string;
  toolName: string;
  toolCallId: string;
  args: unknown;
  groupId?: string;
}): Record<string, unknown> {
  return {
    id: req.id,
    agent_id: req.agentId,
    tool_name: req.toolName,
    tool_call_id: req.toolCallId,
    args: req.args,
    ...(req.groupId ? { group_id: req.groupId } : {}),
  };
}

export function serializeShellHang(req: {
  id: string;
  agentId: string;
  toolName: string;
  command: string;
  elapsedMs: number;
  groupId?: string;
}): Record<string, unknown> {
  return {
    id: req.id,
    agent_id: req.agentId,
    tool_name: req.toolName,
    command: req.command,
    elapsed_ms: req.elapsedMs,
    ...(req.groupId ? { group_id: req.groupId } : {}),
  };
}
