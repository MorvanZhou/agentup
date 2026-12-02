import {
  AGENT_SDK_STATES,
  type AgentSdkAuthEnvironment,
  type AgentSdkModelOption,
  type AgentSdkOption,
  type AgentSdkState,
} from "../../model/runtime/runtime";
import type {
  AgentCard,
  AvailableProviderModel,
  InvocableSkill,
  PersonalAssistantProfile,
  ProviderAccess,
  ProviderConnection,
  ProviderModelRef,
  ProviderSettings,
  ProviderTemplate,
  ProviderVendorGroup,
  SessionModelState,
  UserPreferences,
  UserSkill,
  UserState,
} from "../../model/runtime/runtime";

import { t } from "../../model/ui/ui-locale";

import { DesktopApiError } from "./error";

export function agentListQuery(options?: {
  userId?: string;
  q?: string;
  recruited?: boolean;
  /** 只扫本机已投影招募，不打控制面（冷启动侧栏本地优先）。 */
  projected?: boolean;
}): string {
  const params = new URLSearchParams();
  if (options?.userId) params.set("user_id", options.userId);
  const q = options?.q?.trim();
  if (q) params.set("q", q.slice(0, 64));
  if (options?.recruited === true) params.set("recruited", "true");
  if (options?.projected === true) params.set("projected", "true");
  const encoded = params.toString();
  return encoded ? `?${encoded}` : "";
}

export function readAgent(item: unknown): AgentCard {
  if (typeof item !== "object" || item === null) throw new DesktopApiError("Agent 列表无效");
  const agent = item as Record<string, unknown>;
  const background =
    typeof agent.background === "string"
      ? agent.background
      : typeof agent.summary === "string"
        ? agent.summary
        : null;
  if (
    typeof agent.agent_id !== "string" ||
    typeof agent.name !== "string" ||
    background === null ||
    typeof agent.latest_version !== "number" ||
    typeof agent.latest_digest !== "string" ||
    typeof agent.recruited !== "boolean" ||
    typeof agent.has_avatar !== "boolean"
  ) {
    throw new DesktopApiError("Agent 列表无效");
  }
  const localVersion = typeof agent.local_version === "number" && Number.isInteger(agent.local_version) && agent.local_version >= 0
    ? agent.local_version
    : 0;
  const avatarUrl =
    typeof agent.avatar_url === "string" && agent.avatar_url.trim() ? agent.avatar_url : undefined;
  const recruitCount =
    typeof agent.recruit_count === "number" &&
    Number.isInteger(agent.recruit_count) &&
    agent.recruit_count >= 0
      ? agent.recruit_count
      : 0;
  const createdAt = typeof agent.created_at === "string" ? agent.created_at : "";
  const updatedAt = typeof agent.updated_at === "string" ? agent.updated_at : "";
  const remark =
    typeof agent.remark === "string" ? agent.remark.trim().replace(/\s+/g, " ").slice(0, 40) : "";
  const role = typeof agent.role === "string" ? agent.role.trim().replace(/\s+/g, " ").slice(0, 40) : "";
  const kind = agent.kind === "local" ? "local" : agent.kind === "personal" ? "personal" : "recruited";
  const rules = typeof agent.rules === "string" ? agent.rules : undefined;
  const skills =
    Array.isArray(agent.skills) && agent.skills.every((item) => typeof item === "string")
      ? (agent.skills as string[]).map((item) => item.trim()).filter(Boolean)
      : undefined;
  const mcpServers =
    agent.mcp_servers &&
    typeof agent.mcp_servers === "object" &&
    !Array.isArray(agent.mcp_servers)
      ? (agent.mcp_servers as Record<string, unknown>)
      : undefined;
  const publishedAgentId =
    typeof agent.published_agent_id === "string" && agent.published_agent_id.trim()
      ? agent.published_agent_id.trim()
      : undefined;
  const presetKey =
    typeof agent.preset_key === "string" && agent.preset_key.trim()
      ? agent.preset_key.trim()
      : undefined;
  return {
    kind,
    agentId: agent.agent_id,
    name: agent.name,
    role,
    background,
    latestVersion: agent.latest_version,
    latestDigest: agent.latest_digest,
    localVersion,
    recruited: agent.recruited,
    hasAvatar: agent.has_avatar,
    remark: agent.recruited ? remark : "",
    recruitCount,
    createdAt,
    updatedAt,
    ...(avatarUrl ? { avatarUrl } : {}),
    ...(rules ? { rules } : {}),
    ...(skills ? { skills } : {}),
    ...(mcpServers ? { mcpServers } : {}),
    ...(publishedAgentId ? { publishedAgentId } : {}),
    ...(presetKey ? { presetKey } : {}),
  };
}

export function readPersonalAssistantProfile(payload: Record<string, unknown>): PersonalAssistantProfile {
  if (
    typeof payload.name !== "string" ||
    typeof payload.role !== "string" ||
    typeof payload.background !== "string" ||
    (payload.avatar_url !== null && payload.avatar_url !== undefined && typeof payload.avatar_url !== "string")
  ) {
    throw new DesktopApiError(t("assistantProfileInvalid"));
  }
  return {
    name: payload.name,
    role: payload.role,
    background: payload.background,
    ...(typeof payload.avatar_url === "string" && payload.avatar_url ? { avatarUrl: payload.avatar_url } : {}),
  };
}

export function readUserState(payload: Record<string, unknown>): UserState {
  if (!payload.unread || typeof payload.unread !== "object" || Array.isArray(payload.unread)) {
    throw new DesktopApiError("本机状态无效");
  }
  const unread: Record<string, number> = {};
  for (const [agentId, count] of Object.entries(payload.unread as Record<string, unknown>)) {
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
      throw new DesktopApiError("本机状态无效");
    }
    if (count > 0) unread[agentId] = count;
  }
  if (!payload.previews || typeof payload.previews !== "object" || Array.isArray(payload.previews)) {
    throw new DesktopApiError("本机状态无效");
  }
  const previews: Record<string, string> = {};
  for (const [agentId, text] of Object.entries(payload.previews as Record<string, unknown>)) {
    if (typeof text !== "string") throw new DesktopApiError("本机状态无效");
    const clipped = text.trim();
    if (clipped) previews[agentId] = clipped;
  }
  if (
    !payload.last_active_at ||
    typeof payload.last_active_at !== "object" ||
    Array.isArray(payload.last_active_at)
  ) {
    throw new DesktopApiError("本机状态无效");
  }
  const lastActiveAt: Record<string, number> = {};
  for (const [agentId, at] of Object.entries(payload.last_active_at as Record<string, unknown>)) {
    if (typeof at !== "number" || !Number.isFinite(at) || !Number.isInteger(at) || at < 0) {
      throw new DesktopApiError("本机状态无效");
    }
    if (at > 0) lastActiveAt[agentId] = at;
  }
  if (
    !payload.command_allow ||
    typeof payload.command_allow !== "object" ||
    Array.isArray(payload.command_allow)
  ) {
    throw new DesktopApiError("本机状态无效");
  }
  const commandAllowRaw = payload.command_allow;
  const commandAllow: UserState["commandAllow"] = {};
  for (const [agentId, scope] of Object.entries(commandAllowRaw as Record<string, unknown>)) {
    if (scope !== "session" && scope !== "agent") throw new DesktopApiError("本机状态无效");
    commandAllow[agentId] = scope;
  }
  // 旧 runtime 可能缺字段 → null；形状不对则拒。
  let openSurface: UserState["openSurface"] = null;
  if ("open_surface" in payload) {
    openSurface = readOpenSurface(payload.open_surface);
  }
  return { unread, previews, lastActiveAt, openSurface, commandAllow };
}

function readOpenSurface(value: unknown): UserState["openSurface"] {
  if (value == null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopApiError("本机状态无效");
  }
  const record = value as Record<string, unknown>;
  const kind = record.kind;
  const id = record.id;
  if ((kind !== "agent" && kind !== "group") || typeof id !== "string" || !id.trim()) {
    throw new DesktopApiError("本机状态无效");
  }
  return { kind, id };
}

export function readSessionModelState(payload: Record<string, unknown>): SessionModelState {
  if (
    (payload.current !== null &&
      (typeof payload.current !== "object" || Array.isArray(payload.current))) ||
    !Array.isArray(payload.models) ||
    typeof payload.configured !== "boolean"
  ) {
    throw new DesktopApiError("会话模型响应无效");
  }
  return {
    current: payload.current ? readProviderModelRef(payload.current) : null,
    models: payload.models.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new DesktopApiError("会话模型响应无效");
      }
      const row = item as Record<string, unknown>;
      if (
        typeof row.template_id !== "string" ||
        typeof row.model_id !== "string" ||
        typeof row.name !== "string" ||
        typeof row.vendor_label !== "string" ||
        typeof row.option_label !== "string"
      ) {
        throw new DesktopApiError("会话模型响应无效");
      }
      return {
        templateId: row.template_id,
        connectionId:
          typeof row.connection_id === "string" && row.connection_id
            ? row.connection_id
            : row.template_id,
        modelId: row.model_id,
        name: row.name,
        // 老 runtime 没有 vendor_id 时回落空串，logo 走字母占位
        vendorId: typeof row.vendor_id === "string" ? row.vendor_id : "",
        vendorLabel: row.vendor_label,
        optionLabel: row.option_label,
        // 老 runtime 无 label 时回落空串，接入标签再拼厂商 · 方式
        label: typeof row.label === "string" ? row.label : "",
        // 0 是真实倍率；老 runtime / API 服务商没有就省略
        ...(typeof row.credits === "number" && row.credits >= 0 ? { credits: row.credits } : {}),
        ...(typeof row.context_window === "number" && row.context_window > 0
          ? { contextWindow: Math.floor(row.context_window) }
          : {}),
      };
    }),
    configured: payload.configured,
    followUp: payload.follow_up === true,
    modelMode: payload.model_mode === "per_agent" || payload.model_mode === "perAgent" ? "perAgent" : "unified",
  };
}

export function readProviderSettings(payload: Record<string, unknown>): ProviderSettings {
  if (
    !Array.isArray(payload.connections) ||
    !Array.isArray(payload.enabled_models) ||
    (payload.active_model !== null &&
      (typeof payload.active_model !== "object" || Array.isArray(payload.active_model))) ||
    !Array.isArray(payload.available_models) ||
    typeof payload.configured !== "boolean" ||
    typeof payload.overridden_by_environment !== "boolean" ||
    !Array.isArray(payload.vendors) ||
    !Array.isArray(payload.templates) ||
    !Array.isArray(payload.agent_sdks)
  ) {
    throw new DesktopApiError("AI 服务配置响应无效");
  }
  return {
    connections: payload.connections.map(readProviderConnection),
    enabledModels: payload.enabled_models.map(readProviderModelRef),
    activeModel: payload.active_model ? readProviderModelRef(payload.active_model) : null,
    availableModels: payload.available_models.map(readAvailableProviderModel),
    configured: payload.configured,
    overriddenByEnvironment: payload.overridden_by_environment,
    vendors: payload.vendors.map(readProviderVendor),
    templates: payload.templates.map(readProviderTemplate),
    agentSdks: payload.agent_sdks.map(readAgentSdkOption),
  };
}

function readProviderAccess(value: unknown, kind: unknown): ProviderAccess {
  if (value === "agent-sdk" || kind === "agent-sdk") return "agent-sdk";
  return "api";
}

function readAgentSdkOption(value: unknown): AgentSdkOption {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopApiError("本地 SDK 配置无效");
  }
  const payload = value as Record<string, unknown>;
  if (
    typeof payload.template_id !== "string" ||
    typeof payload.vendor_label !== "string" ||
    typeof payload.option_label !== "string" ||
    typeof payload.label !== "string" ||
    typeof payload.package !== "string" ||
    typeof payload.size_hint_mb !== "number" ||
    typeof payload.state !== "string"
  ) {
    throw new DesktopApiError("本地 SDK 配置无效");
  }
  const guide = payload.login_guide as Record<string, unknown> | null;
  return {
    templateId: payload.template_id,
    vendorLabel: payload.vendor_label,
    optionLabel: payload.option_label,
    label: payload.label,
    hint: typeof payload.hint === "string" ? payload.hint : null,
    package: payload.package,
    sizeHintMb: payload.size_hint_mb,
    loginGuide:
      guide && typeof guide.command === "string"
        ? { command: guide.command, docUrl: typeof guide.doc_url === "string" ? guide.doc_url : null }
        : null,
    // 未知状态回落 not_installed，避免旧版 runtime 让设置页崩掉
    state: (AGENT_SDK_STATES as readonly string[]).includes(payload.state)
      ? (payload.state as AgentSdkState)
      : "not_installed",
    installedVersion: typeof payload.installed_version === "string" ? payload.installed_version : null,
    lastError: typeof payload.last_error === "string" ? payload.last_error : null,
    accountLabel: typeof payload.account_label === "string" ? payload.account_label : null,
    models: readAgentSdkModels(payload.models),
    authEnvironments: readAgentSdkAuthEnvironments(payload.auth_environments),
    authEnvironment: readAgentSdkAuthEnvironment(payload.auth_environment),
    apiKeyPaste:
      payload.api_key_paste === "opencode" ||
      payload.api_key_paste === "github-pat" ||
      payload.api_key_paste === "deepseek" ||
      payload.api_key_paste === "anthropic"
        ? payload.api_key_paste
        : null,
  };
}

function readAgentSdkAuthEnvironment(value: unknown): AgentSdkAuthEnvironment | null {
  return value === "internal" || value === "external" ? value : null;
}

function readAgentSdkAuthEnvironments(value: unknown): AgentSdkAuthEnvironment[] {
  if (!Array.isArray(value)) return [];
  const out: AgentSdkAuthEnvironment[] = [];
  for (const item of value) {
    const env = readAgentSdkAuthEnvironment(item);
    if (env && !out.includes(env)) out.push(env);
  }
  return out;
}

/** 模型目录缺省为空：没登录 / 没查过时列表就该是空的，不抛错。 */
function readAgentSdkModels(value: unknown): AgentSdkModelOption[] {
  if (!Array.isArray(value)) return [];
  const out: AgentSdkModelOption[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || typeof row.name !== "string") continue;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    // 倍率 / 窗口可选：老 runtime 不带；0 倍率是真实值要留，窗口须 >0
    const credits = typeof row.credits === "number" && row.credits >= 0 ? row.credits : undefined;
    const contextWindow =
      typeof row.context_window === "number" && row.context_window > 0
        ? Math.floor(row.context_window)
        : undefined;
    out.push({
      id: row.id,
      name: row.name,
      ...(credits === undefined ? {} : { credits }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
    });
  }
  return out;
}

function readProviderModelRef(value: unknown): ProviderModelRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopApiError("AI 服务模型无效");
  }
  const payload = value as Record<string, unknown>;
  if (typeof payload.template_id !== "string" || typeof payload.model_id !== "string") {
    throw new DesktopApiError("AI 服务模型无效");
  }
  return {
    templateId: payload.template_id,
    modelId: payload.model_id,
    // 老 runtime 无 connection_id 时回落 templateId
    connectionId:
      typeof payload.connection_id === "string" && payload.connection_id
        ? payload.connection_id
        : payload.template_id,
  };
}

function readProviderConnection(value: unknown): ProviderConnection {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopApiError("AI 服务连接无效");
  }
  const payload = value as Record<string, unknown>;
  if (
    typeof payload.template_id !== "string" ||
    typeof payload.has_api_key !== "boolean" ||
    typeof payload.pi_provider_id !== "string" ||
    typeof payload.requires_api_key !== "boolean" ||
    typeof payload.vendor_id !== "string" ||
    typeof payload.vendor_label !== "string" ||
    typeof payload.option_label !== "string" ||
    typeof payload.label !== "string" ||
    !Array.isArray(payload.custom_model_ids) ||
    !Array.isArray(payload.discovered_model_ids)
  ) {
    throw new DesktopApiError("AI 服务连接无效");
  }
  return {
    // 老 runtime 无 connection_id 时用 template_id 顶上
    connectionId:
      typeof payload.connection_id === "string" && payload.connection_id
        ? payload.connection_id
        : payload.template_id,
    templateId: payload.template_id,
    displayName:
      typeof payload.display_name === "string" && payload.display_name
        ? payload.display_name
        : undefined,
    baseUrl: typeof payload.base_url === "string" ? payload.base_url : undefined,
    apiKeyCipher: typeof payload.api_key_cipher === "string" ? payload.api_key_cipher : undefined,
    customModelIds: payload.custom_model_ids.filter((item): item is string => typeof item === "string"),
    discoveredModelIds: payload.discovered_model_ids.filter(
      (item): item is string => typeof item === "string",
    ),
    hasApiKey: payload.has_api_key,
    piProviderId: payload.pi_provider_id,
    requiresApiKey: payload.requires_api_key,
    vendorId: payload.vendor_id,
    vendorLabel: payload.vendor_label,
    optionLabel: payload.option_label,
    label: payload.label,
  };
}

function readAvailableProviderModel(value: unknown): AvailableProviderModel {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopApiError("可用模型无效");
  }
  const payload = value as Record<string, unknown>;
  if (
    typeof payload.template_id !== "string" ||
    typeof payload.model_id !== "string" ||
    typeof payload.name !== "string" ||
    typeof payload.vendor_label !== "string" ||
    typeof payload.option_label !== "string" ||
    typeof payload.enabled !== "boolean" ||
    typeof payload.active !== "boolean"
  ) {
    throw new DesktopApiError("可用模型无效");
  }
  return {
    templateId: payload.template_id,
    connectionId:
      typeof payload.connection_id === "string" && payload.connection_id
        ? payload.connection_id
        : payload.template_id,
    modelId: payload.model_id,
    name: payload.name,
    // 老 runtime 没有 vendor_id 时回落空串，logo 走字母占位
    vendorId: typeof payload.vendor_id === "string" ? payload.vendor_id : "",
    vendorLabel: payload.vendor_label,
    optionLabel: payload.option_label,
    // 老 runtime 无 label 时回落空串，接入标签再拼厂商 · 方式
    label: typeof payload.label === "string" ? payload.label : "",
    enabled: payload.enabled,
    active: payload.active,
    custom: payload.custom === true,
    // 0 是真实倍率（自部署 / 免费档），照常带上
    ...(typeof payload.credits === "number" && payload.credits >= 0
      ? { credits: payload.credits }
      : {}),
    ...(typeof payload.context_window === "number" && payload.context_window > 0
      ? { contextWindow: Math.floor(payload.context_window) }
      : {}),
  };
}

function readProviderVendor(value: unknown): ProviderVendorGroup {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopApiError("服务商分组无效");
  }
  const payload = value as Record<string, unknown>;
  if (typeof payload.id !== "string" || typeof payload.label !== "string" || !Array.isArray(payload.options)) {
    throw new DesktopApiError("服务商分组无效");
  }
  return {
    id: payload.id,
    label: payload.label,
    options: payload.options.map(readProviderTemplate),
  };
}

function readProviderTemplate(value: unknown): ProviderTemplate {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopApiError("AI 服务模板无效");
  }
  const payload = value as Record<string, unknown>;
  if (
    typeof payload.id !== "string" ||
    typeof payload.vendor_id !== "string" ||
    typeof payload.vendor_label !== "string" ||
    typeof payload.option_label !== "string" ||
    typeof payload.label !== "string" ||
    typeof payload.kind !== "string" ||
    typeof payload.pi_provider_id !== "string" ||
    typeof payload.requires_api_key !== "boolean" ||
    typeof payload.supports_model_discovery !== "boolean" ||
    !Array.isArray(payload.models)
  ) {
    throw new DesktopApiError("AI 服务模板无效");
  }
  return {
    id: payload.id,
    vendorId: payload.vendor_id,
    vendorLabel: payload.vendor_label,
    optionLabel: payload.option_label,
    label: payload.label,
    kind: payload.kind,
    // 旧 runtime 不带该字段：按 kind 推断，保证升级过程不炸
    access: readProviderAccess(payload.access, payload.kind),
    piProviderId: payload.pi_provider_id,
    requiresApiKey: payload.requires_api_key,
    defaultBaseUrl: typeof payload.default_base_url === "string" ? payload.default_base_url : undefined,
    defaultModelId: typeof payload.default_model_id === "string" ? payload.default_model_id : undefined,
    hint: typeof payload.hint === "string" ? payload.hint : undefined,
    api: typeof payload.api === "string" ? payload.api : undefined,
    supportsModelDiscovery: payload.supports_model_discovery,
    // 老 runtime 无该字段：按 kind 推断 Ollama / 自定义可多连
    allowsMultipleConnections:
      payload.allows_multiple_connections === true ||
      payload.kind === "ollama" ||
      payload.kind === "custom-openai",
    models: payload.models.map((model) => {
      if (!model || typeof model !== "object" || Array.isArray(model)) {
        throw new DesktopApiError("AI 服务模板无效");
      }
      const entry = model as Record<string, unknown>;
      if (
        typeof entry.id !== "string" ||
        typeof entry.name !== "string" ||
        typeof entry.api !== "string" ||
        typeof entry.reasoning !== "boolean"
      ) {
        throw new DesktopApiError("AI 服务模板无效");
      }
      return { id: entry.id, name: entry.name, api: entry.api, reasoning: entry.reasoning };
    }),
  };
}

export function readPreferences(payload: Record<string, unknown>): UserPreferences {
  const mode = payload.theme_mode;
  if (mode !== "system" && mode !== "light" && mode !== "dark") {
    throw new DesktopApiError("偏好响应无效");
  }
  if (typeof payload.skip_edit_resend_confirm !== "boolean") {
    throw new DesktopApiError("偏好响应无效");
  }
  const uiLocale = payload.ui_locale === "en" ? "en" : "zh";
  const chatFontSize =
    payload.chat_font_size === "sm" || payload.chat_font_size === "lg"
      ? payload.chat_font_size
      : "md";
  return {
    themeMode: mode,
    skipEditResendConfirm: payload.skip_edit_resend_confirm,
    uiLocale,
    chatFontSize,
  };
}

export function readUserSkill(item: unknown): UserSkill {
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    throw new DesktopApiError("技能无效");
  }
  const skill = item as Record<string, unknown>;
  if (
    typeof skill.name !== "string" ||
    typeof skill.description !== "string" ||
    typeof skill.enabled !== "boolean"
  ) {
    throw new DesktopApiError("技能无效");
  }
  return { name: skill.name, description: skill.description, enabled: skill.enabled };
}

export function readInvocableSkill(item: unknown): InvocableSkill {
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    throw new DesktopApiError("技能无效");
  }
  const skill = item as Record<string, unknown>;
  if (typeof skill.name !== "string" || typeof skill.description !== "string") {
    throw new DesktopApiError("技能无效");
  }
  return { name: skill.name, description: skill.description };
}

export function readAgentsMdContent(item: unknown): string {
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    throw new DesktopApiError("AGENTS.md 无效");
  }
  const record = item as Record<string, unknown>;
  if (typeof record.content !== "string") throw new DesktopApiError("AGENTS.md 无效");
  return record.content;
}
