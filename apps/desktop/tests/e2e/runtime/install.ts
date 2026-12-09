import type { Page, Route } from "@playwright/test";

import type {
  MockPendingApproval,
  MockPendingAskUser,
  MockTurnHub,
  RuntimeDeps,
} from "./deps";
import { json, sse } from "./http";
import { tryAgents } from "./handlers/agents";
import { tryAuth } from "./handlers/auth";
import { tryChat } from "./handlers/chat";
import { tryGroups } from "./handlers/groups";
import { tryHistory } from "./handlers/history";
import { tryPersonal } from "./handlers/personal";
import { tryPreferences } from "./handlers/preferences";
import { tryProvider } from "./handlers/provider";
import { trySchedules } from "./handlers/schedules";
import { trySettings } from "./handlers/settings";
import { resetRemoteCounters } from "./remote-counters";
import type { AgentRecord, AgentSdkRow, InstallRuntimeOptions, LocalAgentRecord } from "./types";
import { handleWorkspace, matchWorkspace, type WorkspaceNode } from "./workspace";

export type { InstallRuntimeOptions } from "./types";

export async function installRuntime(
  page: Page,
  options?: InstallRuntimeOptions,
): Promise<void> {
  resetRemoteCounters();
  const scheduleRecords: Array<Record<string, unknown>> = (options?.schedules ?? []).map(
    (item, idx) => ({
      id: typeof item.id === "string" ? item.id : `sch-${idx + 1}`,
      userId: typeof item.userId === "string" ? item.userId : "patient-a",
      title: typeof item.title === "string" ? item.title : `任务 ${idx + 1}`,
      enabled: item.enabled !== false,
      running: false,
      runCount: typeof item.runCount === "number" ? item.runCount : 0,
      files: Array.isArray(item.files) ? item.files : [],
      linkedSurfaces: Array.isArray(item.linkedSurfaces)
        ? item.linkedSurfaces
        : item.scope && typeof item.scope === "object" && (item.scope as { type?: string }).type === "group"
          ? [{ type: "group", groupId: (item.scope as { groupId?: string }).groupId }]
          : [
              {
                type: "agent",
                agentId:
                  item.scope && typeof item.scope === "object"
                    ? (item.scope as { agentId?: string }).agentId || "personal-assistant"
                    : "personal-assistant",
              },
            ],
      prompt: typeof item.prompt === "string" ? item.prompt : "执行任务",
      trigger: item.trigger ?? { kind: "cron", expr: "0 9 * * *", timezone: "UTC" },
      ...(Array.isArray(item.triggers) ? { triggers: item.triggers } : {}),
      model: item.model ?? { mode: "inherit" },
      unattendedAckAt: "2026-11-30T00:00:00.000Z",
      appliedProposalKeys: Array.isArray(item.appliedProposalKeys) ? item.appliedProposalKeys : [],
      nextRunAt:
        item.nextRunAt !== undefined
          ? item.nextRunAt
          : item.enabled === false
            ? null
            : "2026-12-01T09:00:00.000Z",
      ...(typeof item.conditionNextAt === "string" || item.conditionNextAt === null
        ? { conditionNextAt: item.conditionNextAt }
        : {}),
      lastRunAt: item.lastRunAt ?? null,
      lastRunStatus: item.lastRunStatus ?? null,
      createdAt: "2026-11-30T00:00:00.000Z",
      updatedAt: "2026-11-30T00:00:00.000Z",
    }),
  );
  const scheduleRuns = new Map<string, Array<Record<string, unknown>>>();
  const scheduleProbes = new Map<string, Array<Record<string, unknown>>>();
  // 种子任务可带 probes[]，供详情页条件探针段 e2e
  for (const item of options?.schedules ?? []) {
    const sid = typeof item.id === "string" ? item.id : "";
    if (!sid || !Array.isArray(item.probes)) continue;
    scheduleProbes.set(
      sid,
      item.probes.filter((p): p is Record<string, unknown> => !!p && typeof p === "object"),
    );
  }
  const pendingScheduleNotices: Array<Record<string, unknown>> = [
    ...(options?.scheduleFinishedNotices ?? []),
  ];
  const histories: Record<string, unknown[]> = Object.fromEntries(
    Object.entries(options?.history ?? {}).map(([agentId, messages]) => [agentId, [...messages]]),
  );
  const delegationHistories: Record<string, unknown[]> = Object.fromEntries(
    Object.entries(options?.delegationHistories ?? {}).map(([taskId, messages]) => [
      taskId,
      [...messages],
    ]),
  );
  const agents: AgentRecord[] = [
    {
      agent_id: "respiratory-doctor",
      name: "呼吸科医生",
      role: "医生",
      background: "演示用呼吸科问诊。",
      latest_version: 1,
      latest_digest: "digest",
      local_version: 0,
      recruited: false,
      has_avatar: false,
      avatar_url: null,
      remark: "",
      recruit_count: 0,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-02T00:00:00Z",
    },
    {
      agent_id: "weather",
      name: "Weaty",
      role: "气象员",
      background: "演示用天气 Agent。按城市查询天气、预报和气候。",
      latest_version: 1,
      latest_digest: "weather-digest",
      local_version: 0,
      recruited: false,
      has_avatar: false,
      avatar_url: null,
      remark: "",
      recruit_count: 0,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-03T00:00:00Z",
    },
  ];
  for (const extra of options?.extraAgents ?? []) {
    if (agents.some((agent) => agent.agent_id === extra.agent_id)) continue;
    agents.push({
      agent_id: extra.agent_id,
      name: extra.name,
      role: extra.role ?? "",
      background: extra.background ?? "",
      latest_version: 1,
      latest_digest: `${extra.agent_id}-digest`,
      local_version: 0,
      recruited: false,
      has_avatar: false,
      avatar_url: null,
      remark: "",
      recruit_count: 0,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
  }
  // LocalAgentRecord：见 ./types
  const FAKE_AVATAR = "data:image/png;base64,iVBORw0KGgo=";
  const localAgents: LocalAgentRecord[] = (options?.locals ?? []).map((item, index) => ({
    agent_id: item.agent_id,
    name: item.name,
    role: item.role ?? "",
    background: item.background ?? "",
    rules: "",
    skills: [],
    mcp_servers: {},
    published_agent_id: null,
    latest_version: 1,
    latest_digest: `local-digest-seed-${index}`,
    created_at: "2026-02-01T00:00:00Z",
    updated_at: "2026-02-01T00:00:00Z",
    avatar_url: FAKE_AVATAR,
  }));
  let localSeq = 0;

  function upsertPublishedWriter(body: {
    name: string;
    role?: string;
    background: string;
    agent_id?: string;
  }) {
    const version = body.agent_id ? 2 : 1;
    if (!agents.some((agent) => agent.agent_id === "writer")) {
      agents.push({
        agent_id: "writer",
        name: body.name,
        role: body.role ?? "",
        background: body.background,
        latest_version: version,
        latest_digest: "writer-digest",
        local_version: 0,
        recruited: false,
        has_avatar: true,
        avatar_url: FAKE_AVATAR,
        remark: "",
        recruit_count: 0,
        created_at: "2026-02-01T00:00:00Z",
        updated_at: "2026-02-01T00:00:00Z",
      });
    } else {
      const agent = agents.find((item) => item.agent_id === "writer")!;
      agent.name = body.name;
      agent.role = body.role ?? "";
      agent.background = body.background;
      agent.latest_version = version;
      agent.has_avatar = true;
      agent.avatar_url = agent.avatar_url ?? FAKE_AVATAR;
      agent.updated_at = "2026-02-02T00:00:00Z";
    }
    return {
      agent_id: "writer",
      name: body.name,
      role: body.role ?? "",
      background: body.background,
      version,
      digest: "writer-digest",
    };
  }

  function localCard(agent: LocalAgentRecord) {
    return {
      kind: "local",
      agent_id: agent.agent_id,
      name: agent.name,
      role: agent.role,
      background: agent.background,
      latest_version: agent.latest_version,
      latest_digest: agent.latest_digest,
      local_version: agent.latest_version,
      recruited: true,
      has_avatar: Boolean(agent.avatar_url),
      avatar_url: agent.avatar_url,
      remark: "",
      recruit_count: 0,
      created_at: agent.created_at,
      updated_at: agent.updated_at,
      rules: agent.rules,
      skills: agent.skills,
      mcp_servers: agent.mcp_servers,
      published_agent_id: agent.published_agent_id,
    };
  }
  // 契约与 runtime serialize 对齐：模板带 access，顶层带 agent_sdks（缺了 reader 会拒收整份配置）
  const ollamaTemplate = {
    id: "ollama",
    access: "api",
    vendor_id: "ollama",
    vendor_label: "Ollama",
    option_label: "本机",
    label: "Ollama",
    kind: "ollama",
    pi_provider_id: "ollama",
    requires_api_key: false,
    default_base_url: "http://localhost:11434/v1/chat/completions",
    default_model_id: "qwen3:4b",
    hint: "模型名需与 ollama list 一致",
    api: "openai-completions",
    supports_model_discovery: true,
    models: [] as Array<{ id: string; name: string; api: string; reasoning: boolean }>,
  };
  const deepseekTemplate = {
    id: "deepseek",
    access: "api",
    vendor_id: "deepseek",
    vendor_label: "DeepSeek",
    option_label: "DeepSeek",
    label: "DeepSeek",
    kind: "pi-native",
    pi_provider_id: "deepseek",
    requires_api_key: true,
    default_model_id: "deepseek-flash",
    supports_model_discovery: false,
    models: [{ id: "deepseek-flash", name: "deepseek-flash", api: "openai-completions", reasoning: false }],
  };
  // 与生产目录对齐：本地 Agent App 始终出现在第二组（默认未安装）
  const claudeAgentSdkTemplate = {
    id: "claude-agent-sdk",
    access: "agent-sdk",
    vendor_id: "anthropic",
    vendor_label: "Claude Code",
    option_label: "本地 Agent App",
    label: "Claude Code",
    kind: "agent-sdk",
    pi_provider_id: "claude-agent-sdk",
    requires_api_key: false,
    default_model_id: null,
    supports_model_discovery: false,
    models: [] as Array<{ id: string; name: string; api: string; reasoning: boolean }>,
  };
  const codebuddySdkTemplate = {
    id: "codebuddy-sdk",
    access: "agent-sdk",
    vendor_id: "codebuddy",
    vendor_label: "Workbuddy / CodeBuddy",
    option_label: "本地 Agent App",
    label: "Workbuddy / CodeBuddy",
    kind: "agent-sdk",
    pi_provider_id: "codebuddy-sdk",
    requires_api_key: false,
    default_model_id: "claude-sonnet-5",
    supports_model_discovery: false,
    models: [] as Array<{ id: string; name: string; api: string; reasoning: boolean }>,
  };
  const codexSdkTemplate = {
    id: "codex-sdk",
    access: "agent-sdk",
    vendor_id: "codex",
    vendor_label: "Codex",
    option_label: "本地 Agent App",
    label: "Codex",
    kind: "agent-sdk",
    pi_provider_id: "codex-sdk",
    requires_api_key: false,
    default_model_id: "default",
    supports_model_discovery: false,
    models: [] as Array<{ id: string; name: string; api: string; reasoning: boolean }>,
  };
  const opencodeSdkTemplate = {
    id: "opencode-sdk",
    access: "agent-sdk",
    vendor_id: "opencode",
    vendor_label: "OpenCode",
    option_label: "本地 Agent App",
    label: "OpenCode",
    kind: "agent-sdk",
    pi_provider_id: "opencode-sdk",
    requires_api_key: false,
    default_model_id: "default",
    supports_model_discovery: false,
    models: [] as Array<{ id: string; name: string; api: string; reasoning: boolean }>,
  };
  const copilotSdkTemplate = {
    id: "copilot-sdk",
    access: "agent-sdk",
    vendor_id: "copilot",
    vendor_label: "GitHub Copilot",
    option_label: "本地 Agent App",
    label: "GitHub Copilot",
    kind: "agent-sdk",
    pi_provider_id: "copilot-sdk",
    requires_api_key: false,
    default_model_id: "auto",
    supports_model_discovery: false,
    models: [] as Array<{ id: string; name: string; api: string; reasoning: boolean }>,
  };
  const deepseekHarnessSdkTemplate = {
    id: "deepseek-harness-sdk",
    access: "agent-sdk",
    vendor_id: "deepseek-harness",
    vendor_label: "DeepSeek",
    option_label: "本地 Agent App",
    label: "DeepSeek Harness",
    kind: "agent-sdk",
    pi_provider_id: "deepseek-harness-sdk",
    requires_api_key: false,
    default_model_id: "deepseek-flash",
    supports_model_discovery: false,
    models: [] as Array<{ id: string; name: string; api: string; reasoning: boolean }>,
  };
  // AgentSdkRow：见 ./types
  const defaultSdkModels: AgentSdkRow["models"] = [
    { id: "claude-sonnet-5", name: "Claude-Sonnet-5", credits: 1.33 },
  ];
  /** 安装轮询：第 1 次 downloading，第 2 次起 done（对齐桌面 700ms 轮询） */
  let sdkInstallPolls = 0;
  let sdkInstallJobId: string | null = null;
  let providerSettings = {
    connections:
      options?.modelConfigured === false
        ? []
        : [
            {
              template_id: "ollama",
              base_url: "http://localhost:11434/v1",
              api_key_cipher: undefined as string | undefined,
              custom_model_ids: ["qwen3:4b"],
              discovered_model_ids: [] as string[],
              has_api_key: true,
              pi_provider_id: "ollama",
              requires_api_key: false,
              vendor_id: "ollama",
              vendor_label: "Ollama",
              option_label: "本机",
              label: "Ollama",
            },
          ],
    enabled_models:
      options?.modelConfigured === false ? [] : [{ template_id: "ollama", model_id: "qwen3:4b" }],
    active_model:
      options?.modelConfigured === false ? null : { template_id: "ollama", model_id: "qwen3:4b" },
    available_models:
      options?.modelConfigured === false
        ? []
        : ([
            {
              template_id: "ollama",
              model_id: "qwen3:4b",
              name: "qwen3:4b",
              vendor_id: "ollama",
              vendor_label: "Ollama",
              option_label: "本机",
              label: "Ollama · 本机",
              enabled: true,
              active: true,
              custom: true,
            },
          ] as Array<{
            template_id: string;
            model_id: string;
            name: string;
            vendor_id: string;
            vendor_label: string;
            option_label: string;
            label: string;
            enabled: boolean;
            active: boolean;
            custom: boolean;
            credits?: number;
          }>),
    configured: options?.modelConfigured !== false,
    model_mode: "unified" as "unified" | "per_agent",
    overridden_by_environment: false,
    vendors: [
      { id: "ollama", label: "Ollama", options: [ollamaTemplate] },
      {
        id: "deepseek",
        label: "DeepSeek",
        options: [deepseekTemplate, deepseekHarnessSdkTemplate],
      },
    ],
    templates: [
      ollamaTemplate,
      deepseekTemplate,
      deepseekHarnessSdkTemplate,
      claudeAgentSdkTemplate,
      codebuddySdkTemplate,
      codexSdkTemplate,
      opencodeSdkTemplate,
      copilotSdkTemplate,
    ],
    agent_sdks: [
      {
        template_id: "claude-agent-sdk",
        vendor_label: "Claude Code",
        option_label: "本地 Agent App",
        label: "Claude Code",
        hint: "用 Anthropic Console API Key 在本机跑 Claude Code",
        package: "@anthropic-ai/claude-agent-sdk",
        size_hint_mb: 300,
        login_guide: {
          command: "paste Anthropic API Key",
          doc_url: "https://console.anthropic.com/settings/keys",
        },
        state: "not_installed",
        installed_version: null,
        last_error: null,
        account_label: null,
        models: [],
        auth_environments: null,
        auth_environment: null,
        api_key_paste: "anthropic",
      },
      {
        template_id: "codebuddy-sdk",
        vendor_label: "Workbuddy / CodeBuddy",
        option_label: "本地 Agent App",
        label: "Workbuddy / CodeBuddy",
        hint: "用你本机的 Workbuddy / CodeBuddy 订阅执行任务",
        package: "@tencent-ai/agent-sdk",
        size_hint_mb: 180,
        login_guide: { command: "cbc login", doc_url: null },
        state: "not_installed",
        installed_version: null,
        last_error: null,
        account_label: null,
        models: [],
        auth_environments: ["internal", "external"],
        auth_environment: null,
      },
      {
        template_id: "codex-sdk",
        vendor_label: "Codex",
        option_label: "本地 Agent App",
        label: "Codex",
        hint: "用你的 ChatGPT 订阅在本机跑 Codex Agent",
        package: "@openai/codex-sdk",
        size_hint_mb: 360,
        login_guide: { command: "codex login", doc_url: "https://learn.chatgpt.com/docs/codex-sdk" },
        state: "not_installed",
        installed_version: null,
        last_error: null,
        account_label: null,
        models: [],
        auth_environments: null,
        auth_environment: null,
      },
      {
        template_id: "opencode-sdk",
        vendor_label: "OpenCode",
        option_label: "本地 Agent App",
        label: "OpenCode",
        hint: "用你的 OpenCode 官方账号在本机跑 Agent",
        package: "opencode-ai",
        size_hint_mb: 180,
        login_guide: { command: "opencode auth login opencode", doc_url: "https://opencode.ai/auth" },
        state: "not_installed",
        installed_version: null,
        last_error: null,
        account_label: null,
        models: [],
        auth_environments: null,
        auth_environment: null,
        api_key_paste: "opencode",
      },
      {
        template_id: "copilot-sdk",
        vendor_label: "GitHub Copilot",
        option_label: "本地 Agent App",
        label: "GitHub Copilot",
        hint: "用你的 GitHub Copilot 订阅在本机跑 Agent",
        package: "@github/copilot-sdk",
        size_hint_mb: 160,
        login_guide: {
          command: "paste GitHub token",
          doc_url: "https://github.com/settings/personal-access-tokens",
        },
        state: "not_installed",
        installed_version: null,
        last_error: null,
        account_label: null,
        models: [],
        auth_environments: null,
        auth_environment: null,
        api_key_paste: "github-pat",
      },
      {
        template_id: "deepseek-harness-sdk",
        vendor_label: "DeepSeek",
        option_label: "本地 Agent App",
        label: "DeepSeek Harness",
        hint: "用 DeepSeek 平台 API Key 在本机跑 Harness Agent",
        package: "@deepseek-ai/dsh-sdk-client",
        size_hint_mb: 100,
        login_guide: {
          command: "paste DeepSeek API Key",
          doc_url: "https://platform.deepseek.com/api_keys",
        },
        state: "not_installed",
        installed_version: null,
        last_error: null,
        account_label: null,
        models: [],
        auth_environments: null,
        auth_environment: null,
        api_key_paste: "deepseek",
      },
    ] as AgentSdkRow[],
  };

  /** 只 mock CodeBuddy 状态机；勿用 [0]——目录里 Claude 等可能排在前面 */
  function sdkRow(): AgentSdkRow {
    const row = providerSettings.agent_sdks.find((item) => item.template_id === "codebuddy-sdk");
    if (!row) throw new Error("e2e mock 缺少 codebuddy-sdk");
    return row;
  }

  function clearSdkModelsFromSelection(): void {
    const templateId = "codebuddy-sdk";
    let enabledModels = providerSettings.enabled_models.filter((item) => item.template_id !== templateId);
    let activeModel =
      providerSettings.active_model?.template_id === templateId ? null : providerSettings.active_model;
    if (!activeModel && enabledModels.length > 0) activeModel = enabledModels[0]!;
    providerSettings = {
      ...providerSettings,
      enabled_models: enabledModels,
      active_model: activeModel,
      configured: Boolean(activeModel),
    };
  }

  function rebuildAvailableModels(): void {
    const enabled = new Set(
      providerSettings.enabled_models.map((item) => `${item.template_id}::${item.model_id}`),
    );
    const activeKey = providerSettings.active_model
      ? `${providerSettings.active_model.template_id}::${providerSettings.active_model.model_id}`
      : "";
    const rows: typeof providerSettings.available_models = [];
    for (const connection of providerSettings.connections) {
      const template = providerSettings.templates.find((item) => item.id === connection.template_id);
      if (!template) continue;
      const catalogIds = new Set([
        ...template.models.map((model) => model.id),
        ...(connection.discovered_model_ids ?? []),
      ]);
      const customIds = new Set(connection.custom_model_ids);
      const ids = [
        ...template.models.map((model) => model.id),
        ...(connection.discovered_model_ids ?? []),
        ...connection.custom_model_ids,
      ];
      const seen = new Set<string>();
      for (const modelId of ids) {
        if (seen.has(modelId)) continue;
        seen.add(modelId);
        const key = `${connection.template_id}::${modelId}`;
        const catalog = template.models.find((model) => model.id === modelId);
        rows.push({
          template_id: connection.template_id,
          model_id: modelId,
          name: catalog?.name ?? modelId,
          vendor_id: template.vendor_id,
          vendor_label: template.vendor_label,
          option_label: template.option_label,
          label: template.label,
          enabled: enabled.has(key),
          active: key === activeKey,
          custom: customIds.has(modelId) && !catalogIds.has(modelId),
        });
      }
    }
    // 本地接入没有 connection：ready 后目录进「启用服务」
    for (const sdk of providerSettings.agent_sdks) {
      if (sdk.state !== "ready") continue;
      const template = providerSettings.templates.find((item) => item.id === sdk.template_id);
      if (!template) continue;
      for (const model of sdk.models) {
        const key = `${sdk.template_id}::${model.id}`;
        rows.push({
          template_id: sdk.template_id,
          model_id: model.id,
          name: model.name,
          vendor_id: template.vendor_id,
          vendor_label: template.vendor_label,
          option_label: template.option_label,
          label: template.label,
          enabled: enabled.has(key),
          active: key === activeKey,
          custom: false,
          ...(typeof model.credits === "number" ? { credits: model.credits } : {}),
        });
      }
    }
    providerSettings.available_models = rows;
  }
  let themeMode = "system";
  let skipEditResendConfirm = false;
  let uiLocale = "zh";
  let chatFontSize = "md";
  /** 群聊列表 mock：e2e 群聊（附件预览等）场景的最小房间数据。 */
  const groupRooms: Array<Record<string, unknown>> = (options?.groups ?? []).map((room) => {
    const members = Array.isArray(room.members) ? room.members : [];
    const firstId =
      members[0] && typeof members[0] === "object" && typeof (members[0] as { agentId?: unknown }).agentId === "string"
        ? (members[0] as { agentId: string }).agentId
        : "";
    return {
      lines: [],
      phase: "idle",
      holderId: null,
      defaultHolderId: firstId,
      holderSpeaking: false,
      taskIds: [],
      pendingDelegations: [],
      queue: [],
      updatedAt: 0,
      linesHasMore: false,
      ...room,
    };
  });
  let uiUnread: Record<string, number> = { ...(options?.unread ?? {}) };
  let uiPreviews: Record<string, string> = { ...(options?.previews ?? {}) };
  let uiLastActiveAt: Record<string, number> = { ...(options?.lastActiveAt ?? {}) };
  let uiOpenSurface: { kind: "agent" | "group"; id: string } | null =
    options?.openSurface === undefined ? null : options.openSurface;
  let userSkills: Array<{ name: string; description: string; enabled: boolean }> = [];
  let userAgentsMd = "";
  let userMcpServers: Record<string, unknown> = {};
  let networkSettings: RuntimeDeps["networkSettings"] = {
    version: 1,
    mode: "system",
    proxy_url: "",
  };
  // 本机远程开关；start/allow 写入，restore 读取（模拟 remote.json）
  let remoteAllowE2e = Boolean(options?.remoteAllow);
  let personalProfile = {
    name: "小A",
    role: "我的助理",
    background: "熟悉用户的工作习惯，擅长日常协作。",
    avatar_url: null as string | null,
  };
  let accountAvatarUrl: string | null = null;
  const workspaces = new Map<string, WorkspaceNode>();
  for (const agent of agents) {
    agent.recruited = options?.recruited?.includes(agent.agent_id) ?? false;
    agent.remark = agent.recruited ? (options?.remarks?.[agent.agent_id] ?? "") : "";
    if (options?.localVersions?.[agent.agent_id] !== undefined) {
      agent.local_version = options.localVersions[agent.agent_id]!;
    }
  }
  // 只拦截应用的 /runtime 控制面；不要误伤 Vite 的 /src/shared/api/runtime/*.ts 模块。
  let interruptiblePrompts = 0;
  let releaseFirstInterrupt: (() => void) | null = null;
  /** followUp 队列 mock：本地 Agent App 接入下，回合中的新消息落到这里。 */
  let followUpPrompts = 0;
  let followUpQueue: Array<{ id: string; text: string; created_at: number }> = [];
  /** 第一轮（挂着的那轮）是否已回完：/turn-stream 要等它结束才发消费轮。 */
  let firstDrainTurnServed = false;
  /** 消费轮已开始：wake busy 要保持到测试结束，直播区块才不会一闪而过。 */
  let drainWake = false;
  /**
   * 消费轮要发的那条用户消息：第一次消费时把队列拼好并清空，之后重连（runtime 的 hub 会回放缓冲）
   * 仍发同一条，保证晚连上的客户端也先看到用户那条。
   */
  let drainedEcho: string | null = null;
  /**
   * 首轮 SSE 常被 reload / wake 依赖抖动打断。
   * 多回放几次（带短延迟）给观察者抓到；次数用尽再挂住防风暴。
   * 只回放 1 次时，并发行下第二次重连会空挂，消费轮文案永远进不了 DOM。
   */
  let drainReplayCount = 0;
  // close≠abort 后 Desktop 会按 pulse busy/HITL 判幽灵 Dock；mock 必须对齐真实 attention。
  const busyAgentIds = new Set<string>();
  const pendingApprovals = new Map<string, MockPendingApproval>();
  const pendingAskUsers = new Map<string, MockPendingAskUser>();
  const turnHubs = new Map<string, MockTurnHub>();
  function clearVisitTurn(agentId: string): void {
    busyAgentIds.delete(agentId);
    pendingApprovals.delete(agentId);
    pendingAskUsers.delete(agentId);
    turnHubs.delete(agentId);
  }
  /** 队列被消费后发的那一轮：先 echo 用户那条，再出助手正文（顺序 = 用户 → 助手）。 */
  function followUpDrainSse(agentId: string): string {
    if (drainedEcho === null) {
      drainedEcho = followUpQueue.map((item) => item.text).join("\n");
      followUpQueue = [];
      // 消费轮已开闸：即使队列已空，后续 pulse 仍须标 wake（否则编排条闪没、composer 退回只停不发）。
      drainWake = true;
      // 写入 history：wake 流 onDone→reloadHistory 时不至于把线程刷空
      if (agentId && drainedEcho) {
        const list = histories[agentId] ?? (histories[agentId] = []);
        list.push(
          {
            id: "follow-up-drain-user",
            role: "user",
            parts: [{ type: "text", text: drainedEcho }],
          },
          {
            id: "follow-up-drain",
            role: "assistant",
            parts: [{ type: "text", text: "已收到，正在查" }],
          },
        );
      }
    }
    const joined = drainedEcho;
    return sse([
      { type: "data-agentup-follow-up-sent", data: { text: joined, ids: [] } },
      { type: "start", messageId: "follow-up-drain" },
      { type: "start-step" },
      { type: "text-start", id: "follow-up-drain-text" },
      { type: "text-delta", id: "follow-up-drain-text", delta: "已收到，正在查" },
      { type: "text-end", id: "follow-up-drain-text" },
      { type: "finish-step" },
      { type: "finish" },
    ]);
  }
  /** 旁路挂住：测例/页面一关就醒。超时须短——120s 会让整包 e2e 收尾挂死、失败报告刷不出来。 */
  async function holdTurnStream(route: Route): Promise<void> {
    const page = route.request().frame()?.page();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 5_000);
      const wake = () => {
        clearTimeout(timer);
        resolve();
      };
      page?.once("close", wake);
      page?.context().once("close", wake);
      route.request().frame()?.page()?.once("crash", wake);
    });
    try {
      await route.fulfill({ status: 204, body: "" });
    } catch {
      /* 页面关了 */
    }
  }
  function fulfillDrain(
    route: {
      fulfill: (r: {
        status: number;
        headers: Record<string, string>;
        body: string;
      }) => Promise<unknown>;
    },
    agentId: string,
  ) {
    return route.fulfill({
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "x-vercel-ai-ui-message-stream": "v1",
        "cache-control": "no-cache",
      },
      body: followUpDrainSse(agentId),
    });
  }

  const deps: RuntimeDeps = {
    options,
    scheduleRecords,
    scheduleRuns,
    scheduleProbes,
    pendingScheduleNotices,
    histories,
    delegationHistories,
    busyAgentIds,
    pendingApprovals,
    pendingAskUsers,
    turnHubs,
    clearVisitTurn,
    agents,
    localAgents,
    get localSeq() {
      return localSeq;
    },
    set localSeq(value: number) {
      localSeq = value;
    },
    FAKE_AVATAR,
    upsertPublishedWriter,
    localCard,
    ollamaTemplate,
    defaultSdkModels,
    get sdkInstallPolls() {
      return sdkInstallPolls;
    },
    set sdkInstallPolls(value: number) {
      sdkInstallPolls = value;
    },
    get sdkInstallJobId() {
      return sdkInstallJobId;
    },
    set sdkInstallJobId(value: string | null) {
      sdkInstallJobId = value;
    },
    get providerSettings() {
      return providerSettings;
    },
    set providerSettings(value: RuntimeDeps["providerSettings"]) {
      providerSettings = value as typeof providerSettings;
    },
    sdkRow,
    clearSdkModelsFromSelection,
    rebuildAvailableModels,
    get themeMode() {
      return themeMode;
    },
    set themeMode(value: string) {
      themeMode = value;
    },
    get skipEditResendConfirm() {
      return skipEditResendConfirm;
    },
    set skipEditResendConfirm(value: boolean) {
      skipEditResendConfirm = value;
    },
    get uiLocale() {
      return uiLocale;
    },
    set uiLocale(value: string) {
      uiLocale = value;
    },
    get chatFontSize() {
      return chatFontSize;
    },
    set chatFontSize(value: string) {
      chatFontSize = value;
    },
    groupRooms,
    get uiUnread() {
      return uiUnread;
    },
    set uiUnread(value: Record<string, number>) {
      uiUnread = value;
    },
    get uiPreviews() {
      return uiPreviews;
    },
    set uiPreviews(value: Record<string, string>) {
      uiPreviews = value;
    },
    get uiLastActiveAt() {
      return uiLastActiveAt;
    },
    set uiLastActiveAt(value: Record<string, number>) {
      uiLastActiveAt = value;
    },
    get uiOpenSurface() {
      return uiOpenSurface;
    },
    set uiOpenSurface(value: { kind: "agent" | "group"; id: string } | null) {
      uiOpenSurface = value;
    },
    get userSkills() {
      return userSkills;
    },
    set userSkills(value: Array<{ name: string; description: string; enabled: boolean }>) {
      userSkills = value;
    },
    get userAgentsMd() {
      return userAgentsMd;
    },
    set userAgentsMd(value: string) {
      userAgentsMd = value;
    },
    get userMcpServers() {
      return userMcpServers;
    },
    set userMcpServers(value: Record<string, unknown>) {
      userMcpServers = value;
    },
    get networkSettings() {
      return networkSettings;
    },
    set networkSettings(value: RuntimeDeps["networkSettings"]) {
      networkSettings = value;
    },
    get remoteAllowE2e() {
      return remoteAllowE2e;
    },
    set remoteAllowE2e(value: boolean) {
      remoteAllowE2e = value;
    },
    get personalProfile() {
      return personalProfile;
    },
    set personalProfile(value: RuntimeDeps["personalProfile"]) {
      personalProfile = value;
    },
    get accountAvatarUrl() {
      return accountAvatarUrl;
    },
    set accountAvatarUrl(value: string | null) {
      accountAvatarUrl = value;
    },
    workspaces,
    get interruptiblePrompts() {
      return interruptiblePrompts;
    },
    set interruptiblePrompts(value: number) {
      interruptiblePrompts = value;
    },
    get releaseFirstInterrupt() {
      return releaseFirstInterrupt;
    },
    set releaseFirstInterrupt(value: (() => void) | null) {
      releaseFirstInterrupt = value;
    },
    get followUpPrompts() {
      return followUpPrompts;
    },
    set followUpPrompts(value: number) {
      followUpPrompts = value;
    },
    get followUpQueue() {
      return followUpQueue;
    },
    set followUpQueue(value: Array<{ id: string; text: string; created_at: number }>) {
      followUpQueue = value;
    },
    get firstDrainTurnServed() {
      return firstDrainTurnServed;
    },
    set firstDrainTurnServed(value: boolean) {
      firstDrainTurnServed = value;
    },
    get drainWake() {
      return drainWake;
    },
    set drainWake(value: boolean) {
      drainWake = value;
    },
    get drainedEcho() {
      return drainedEcho;
    },
    set drainedEcho(value: string | null) {
      drainedEcho = value;
    },
    get drainReplayCount() {
      return drainReplayCount;
    },
    set drainReplayCount(value: number) {
      drainReplayCount = value;
    },
    followUpDrainSse,
    holdTurnStream,
    fulfillDrain,
  };

  // Win：URL 正则 / glob 会漏拦（diag：handler 日志空、请求却有响应）。
  // 用 pathname 谓词只匹配 API `/runtime`，避开 `/src/**/runtime/**` 源码路径。
  await page.route(
    (url) => url.pathname === "/runtime" || url.pathname.startsWith("/runtime/"),
    async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname.replace(/^\/runtime/, "") || "/";

      if (await tryAuth(deps, route, request, path, url)) return;
      if (await tryGroups(deps, route, request, path, url)) return;
      if (await tryPersonal(deps, route, request, path, url)) return;
      if (await tryProvider(deps, route, request, path, url)) return;
      if (await tryPreferences(deps, route, request, path, url)) return;
      if (await trySettings(deps, route, request, path, url)) return;
      if (await tryHistory(deps, route, request, path, url)) return;
      if (await tryAgents(deps, route, request, path, url)) return;
      if (await tryChat(deps, route, request, path, url)) return;
      if (await trySchedules(deps, route, request, path, url)) return;

      const workspaceHit = matchWorkspace(path);
      if (workspaceHit) {
        const key = workspaceHit.personal ? "personal" : workspaceHit.agentId;
        if (!workspaceHit.personal) {
          const agent = agents.find((item) => item.agent_id === workspaceHit.agentId);
          if (!agent?.recruited) return json(route, 404, { error: "工作目录不存在" });
        }
        const body =
          request.method() === "GET" || request.method() === "DELETE" ? {} : request.postDataJSON();
        return handleWorkspace(route, request.method(), workspaceHit.action, workspaces, key, url, body);
      }
      return json(route, 404, { error: "没有这个接口" });
    },
  );
}
