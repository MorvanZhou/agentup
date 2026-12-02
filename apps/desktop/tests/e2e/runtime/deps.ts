import type { Route } from "@playwright/test";

import type { AgentRecord, AgentSdkRow, InstallRuntimeOptions, LocalAgentRecord } from "./types";
import type { WorkspaceNode } from "./workspace";

/** installRuntime 闭包态：各域 handler 共享的可变 mock。 */
export type RuntimeDeps = {
  options?: InstallRuntimeOptions;
  scheduleRecords: Array<Record<string, unknown>>;
  scheduleRuns: Map<string, Array<Record<string, unknown>>>;
  pendingScheduleNotices: Array<Record<string, unknown>>;
  histories: Record<string, unknown[]>;
  delegationHistories: Record<string, unknown[]>;
  agents: AgentRecord[];
  localAgents: LocalAgentRecord[];
  localSeq: number;
  FAKE_AVATAR: string;
  upsertPublishedWriter: (body: {
    name: string;
    role?: string;
    background: string;
    agent_id?: string;
  }) => {
    agent_id: string;
    name: string;
    role: string;
    background: string;
    version: number;
    digest: string;
  };
  localCard: (agent: LocalAgentRecord) => Record<string, unknown>;
  ollamaTemplate: Record<string, unknown>;
  defaultSdkModels: AgentSdkRow["models"];
  sdkInstallPolls: number;
  sdkInstallJobId: string | null;
  /** 与 install 里 providerSettings 同形；handler 会整包替换。 */
  providerSettings: {
    connections: any[];
    enabled_models: Array<{ template_id: string; model_id: string }>;
    active_model: { template_id: string; model_id: string } | null;
    available_models: any[];
    configured: boolean;
    model_mode: "unified" | "per_agent";
    overridden_by_environment: boolean;
    vendors: any[];
    templates: any[];
    agent_sdks: AgentSdkRow[];
    [key: string]: unknown;
  };
  sdkRow: () => AgentSdkRow;
  clearSdkModelsFromSelection: () => void;
  rebuildAvailableModels: () => void;
  themeMode: string;
  skipEditResendConfirm: boolean;
  uiLocale: string;
  chatFontSize: string;
  groupRooms: Array<Record<string, unknown>>;
  uiUnread: Record<string, number>;
  uiPreviews: Record<string, string>;
  uiLastActiveAt: Record<string, number>;
  uiOpenSurface: { kind: "agent" | "group"; id: string } | null;
  userSkills: Array<{ name: string; description: string; enabled: boolean }>;
  userAgentsMd: string;
  userMcpServers: Record<string, unknown>;
  remoteAllowE2e: boolean;
  personalProfile: { name: string; role: string; background: string; avatar_url: string | null };
  accountAvatarUrl: string | null;
  workspaces: Map<string, WorkspaceNode>;
  interruptiblePrompts: number;
  releaseFirstInterrupt: (() => void) | null;
  followUpPrompts: number;
  followUpQueue: Array<{ id: string; text: string; created_at: number }>;
  firstDrainTurnServed: boolean;
  drainWake: boolean;
  drainedEcho: string | null;
  drainReplayCount: number;
  followUpDrainSse: (agentId: string) => string;
  holdTurnStream: (route: Route) => Promise<void>;
  fulfillDrain: (
    route: {
      fulfill: (r: {
        status: number;
        headers: Record<string, string>;
        body: string;
      }) => Promise<unknown>;
    },
    agentId: string,
  ) => Promise<unknown>;
};
