export type AgentRecord = {
  agent_id: string;
  name: string;
  role: string;
  background: string;
  /** 工作规则；名片更新升版时与 backend 对齐。 */
  rules?: string;
  latest_version: number;
  latest_digest: string;
  local_version: number;
  recruited: boolean;
  has_avatar: boolean;
  avatar_url: string | null;
  remark: string;
  recruit_count: number;
  created_at: string;
  updated_at: string;
};

export type InstallRuntimeOptions = {
  loginError?: string;
  prompt?:
    | "stream"
    | "slow-stream"
    | "interruptible"
    | "interruptible-fallback"
    | "missing-model"
    | "approval"
    | "ask-user"
    | "ask-user-multi"
    | "delegation"
    | "delegation-running"
    /** 外部 SDK 过程卡：解包后的 mcp__agentup__* 专用卡 + 旁白 */
    | "sdk-process"
    /** 第一轮挂起（保持 busy），后续 prompt 一律 202 入队 */
    | "follow-up"
    /** 同上，但第一轮约 2.5s 就收：用来测队列被消费那一轮的顺序 */
    | "follow-up-drain";
  inspectError?: {
    error: string;
    details: Array<{ path: string; message: string }>;
  };
  publishError?: string;
  recruited?: string[];
  localVersions?: Record<string, number>;
  unread?: Record<string, number>;
  previews?: Record<string, string>;
  lastActiveAt?: Record<string, number>;
  /** 冷启动主区记忆（与 state.json openSurface 对齐）。 */
  openSurface?: { kind: "agent" | "group"; id: string } | null;
  remarks?: Record<string, string>;
  history?: Record<string, unknown[]>;
  /** 委托旁路过程 history：taskId → UIMessage[] */
  delegationHistories?: Record<string, unknown[]>;
  modelConfigured?: boolean;
  /** 群聊房间 mock（id / title / members 必填，其余字段有默认）。 */
  groups?: Array<Record<string, unknown>>;
  /** 追加市场 Agent（群设置加人等场景）。 */
  extraAgents?: Array<{
    agent_id: string;
    name: string;
    role?: string;
    background?: string;
  }>;
  /** 预置本机 local Agent（侧栏 / 顶栏解雇测）。 */
  locals?: Array<{
    agent_id: string;
    name: string;
    role?: string;
    background?: string;
  }>;
  /** 预置定时任务列表。 */
  schedules?: Array<Record<string, unknown>>;
  /** 预置待通过 /desktop-pulse 一次性下发的定时任务完成通知。 */
  scheduleFinishedNotices?: Array<Record<string, unknown>>;
  /** 本机已允许远程（模拟 remote.json allow_remote；登录后应 restore）。 */
  remoteAllow?: boolean;
};

export type LocalAgentRecord = {
  agent_id: string;
  name: string;
  role: string;
  background: string;
  rules: string;
  skills: string[];
  mcp_servers: Record<string, unknown>;
  published_agent_id: string | null;
  latest_version: number;
  latest_digest: string;
  created_at: string;
  updated_at: string;
  avatar_url: string | null;
};

export type AgentSdkRow = {
  template_id: string;
  vendor_label: string;
  option_label: string;
  label: string;
  hint: string | null;
  package: string;
  size_hint_mb: number;
  login_guide: { command: string; doc_url: string | null } | null;
  state: string;
  installed_version: string | null;
  last_error: string | null;
  account_label: string | null;
  models: Array<{ id: string; name: string; credits: number | null }>;
  auth_environments: Array<"internal" | "external"> | null;
  auth_environment: "internal" | "external" | null;
  api_key_paste?: "opencode" | "github-pat" | "deepseek" | "anthropic" | null;
};
