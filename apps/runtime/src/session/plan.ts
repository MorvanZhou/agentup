import fs from "node:fs";
import path from "node:path";

import type { ModelConfig } from "../config/load.js";
import type { ProviderTemplateKind } from "../config/provider-templates.js";
import type { Visit } from "../package/sync.js";
import {
  detectHostEnvironment,
  type DetectHostEnvironmentOptions,
  type HostEnvironment,
} from "./environment.js";

/** Pi `tools` 白名单中与平台无关的固定工具（shell 工具由环境探测插入）。 */
const BUILTIN_TOOLS_BEFORE_SHELL = [
  "read",
  "grep",
  "find",
  "ls",
  "write",
  "edit",
] as const;

const BUILTIN_TOOLS_AFTER_SHELL = [
  "get_local_time",
  "web_search",
  "web_fetch",
  "ask_user",
  "todo",
  "bg_run",
  "bg_status",
  "bg_kill",
  "shell_hang_decide",
] as const;

/** Pi 内置名；MCP deferred 工具经此发现后再声明（与 agent_search 对称）。 */
export const TOOL_SEARCH_TOOL = "tool_search";

/** 列出已招募专家并委托子任务（私人助理与第三方 Agent 共用）。 */
const DELEGATION_TOOLS = [
  "agent_search",
  "delegate_to_agent",
  "check_delegation",
  "cancel_delegation",
  "steer_delegation",
  "resolve_delegation_update",
];

export interface SessionProviderBinding {
  templateId: string;
  providerId: string;
  modelId: string;
  apiKey: string;
  baseUrl?: string;
  kind: ProviderTemplateKind;
  contextWindow?: number;
  maxTokens?: number;
}

export interface SessionPlan {
  cwd: string;
  sessionDir: string;
  agentDir: string;
  tools: string[];
  mcp: boolean;
  provider: SessionProviderBinding;
  /** 本机会话环境（shell / 平台）；与 tools 白名单一致 */
  environment: HostEnvironment;
}

export class SessionRefused extends Error {}

export type BuildSessionPlanOptions = {
  /** 测试或显式覆盖本机探测 */
  environment?: HostEnvironment;
  detect?: DetectHostEnvironmentOptions;
  /** 覆盖会话主 cwd（群成员沙箱 cwd 或定时任务 run workspace）。 */
  cwd?: string;
  /**
   * 覆盖 Pi 会话目录。群执掌者用 `groups/…/holders/…/sessions`，
   * 定时任务用 `schedules/…/runs/…/sessions`。
   */
  sessionDir?: string;
  /** 覆盖 Pi agentDir；默认 `visit.root/.runtime`。 */
  agentDir?: string;
};

export function buildSessionPlan(
  visit: Visit,
  model: ModelConfig,
  options: BuildSessionPlanOptions = {},
): SessionPlan {
  if (visit.projectTrust !== "granted") {
    throw new SessionRefused("运行包尚未通过校验");
  }
  const environment = options.environment ?? detectHostEnvironment(options.detect);
  const mcp = fs.existsSync(path.join(visit.root, "cwd", ".pi", "mcp.json"));
  return {
    cwd: options.cwd?.trim() || path.join(visit.root, "cwd"),
    sessionDir: options.sessionDir?.trim() || path.join(visit.root, "sessions"),
    agentDir: options.agentDir?.trim() || path.join(visit.root, ".runtime"),
    tools: [
      ...BUILTIN_TOOLS_BEFORE_SHELL,
      ...environment.shellTools,
      ...BUILTIN_TOOLS_AFTER_SHELL,
      ...(mcp ? [TOOL_SEARCH_TOOL] : []),
      ...DELEGATION_TOOLS,
    ],
    mcp,
    provider: {
      templateId: model.templateId,
      providerId: model.providerId,
      modelId: model.modelId,
      apiKey: model.apiKey,
      baseUrl: model.baseUrl,
      kind: model.kind,
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
    },
    environment,
  };
}
