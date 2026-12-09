import type { Visit } from "../../../../package/sync.js";
import type { WorkspaceBinding } from "../../../workspace/binding.js";
import type { McpTool } from "../../mcp/server.js";
import type { AskUserAnswer, AskUserQuestion } from "../../../tools/ask-user.js";
import type { ExternalTodoProjector } from "../contract.js";

/** 审批通道（ApprovalBroker 的最小面）；SDK 信任模式下通常不再 request。 */
export interface AgentSdkApprovalSink {
  request(
    request: {
      userId: string;
      agentId: string;
      toolCallId: string;
      toolName: string;
      args: Record<string, unknown>;
      allowKey?: string;
    },
    signal?: AbortSignal,
  ): Promise<boolean | undefined>;
  allowsTool?(toolName: string): boolean;
}

/** SDK 的 AskUser 不是权限审批：宿主必须收集答案并回填。 */
export interface AgentSdkAskUserSink {
  request(
    request: {
      userId: string;
      agentId: string;
      toolCallId: string;
      questions: AskUserQuestion[];
    },
    signal?: AbortSignal,
  ): Promise<AskUserAnswer>;
}

/** 会话侧组装外部回合所需的上下文（Host 持有，再映射成 ExternalTurnRequest）。 */
export type AgentSdkStreamContext = {
  userDataRoot: string;
  templateId: string;
  providerId: string;
  modelId: string;
  cwd: string;
  approvals?: AgentSdkApprovalSink;
  askUser?: AgentSdkAskUserSink;
  userId?: string;
  agentId?: string;
  turnTimeoutMs?: number;
  visit?: Visit;
  workspaceBinding?: WorkspaceBinding;
  groupId?: string;
  groupWorkspaceRoot?: string;
  agentName?: string;
  groupRosterPrompt?: string;
  mcpTools?: McpTool[];
};

/** 路 2：交给 runExternalTurn 的流句柄。 */
export type ExternalAgentQuery = {
  iterable: AsyncIterable<unknown>;
  controller: AbortController;
  timeoutMs: number;
  /** 首条 SDK 消息前的等待上限；缺省见 AGENT_SDK_FIRST_EVENT_TIMEOUT_MS */
  firstEventTimeoutMs?: number;
  /** 立刻打断厂商侧（如 OpenCode session.abort）；仅 abort controller 不够停住 SSE */
  abort?: () => void;
  close?: () => Promise<void>;
  /** 本轮 driver 的 todo 投影；透传给 createExternalTranslator */
  todoProjector?: ExternalTodoProjector;
  /**
   * 本轮 driver 的结果归一（含 context_overflow stamp）。
   * runExternalTurn 用它代替默认 resultFromSdkMessage。
   */
  normalizeResult?: (message: unknown) => import("../contract.js").WorkerResult | null;
};

/**
 * 外部 Agent 流空闲超时：两次 SDK 消息之间的最长等待。
 * Host 每收到一条消息就续命，整轮可长跑；挂死无产出仍会掐断。
 */
export const AGENT_SDK_TURN_TIMEOUT_MS = 10 * 60_000;

/**
 * 首条 SDK 消息前的等待上限。
 * 代理未透传时常整轮无事件；比空闲 10 分钟更早给出 network 提示。
 */
export const AGENT_SDK_FIRST_EVENT_TIMEOUT_MS = 2 * 60_000;

/**
 * Client/CLI/serve 闲置保活：refcount 归零后超过此时长则 destroy。
 * 详见 docs/ARCHITECTURE/agent-sdk-runtime-pool.md。
 */
export const AGENT_SDK_RUNTIME_IDLE_MS = 10 * 60_000;

/** Pi 自定义 api 名；与模板 models[].api 一致。 */
export const AGENT_SDK_API = "agentup-agent-sdk";
