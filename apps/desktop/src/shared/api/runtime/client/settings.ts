/** 私人助理、供应商、偏好、网络、用户技能与 MCP：DesktopApi 切片。 */
import type {
  NetworkSettings,
  PersonalAssistantProfile,
  PreferencesUpdate,
  ProviderSettings,
  UiLocale,
  UserPreferences,
  UserSkill,
} from "../../../model/runtime/runtime";
import * as settingsApi from "../settings";
import type { RuntimeHttp } from "../http";

export class SettingsClient {
  declare protected readonly http: RuntimeHttp;

  networkSettings(token: string): Promise<NetworkSettings> {
    return settingsApi.networkSettings(this.http, token);
  }

  saveNetworkSettings(token: string, update: NetworkSettings): Promise<NetworkSettings> {
    return settingsApi.saveNetworkSettings(this.http, token, update);
  }

  personalAssistantProfile(
    token: string,
    userId: string,
    locale?: UiLocale,
  ): Promise<PersonalAssistantProfile> {
    return settingsApi.personalAssistantProfile(this.http, token, userId, locale);
  }

  savePersonalAssistantProfile(
    token: string,
    userId: string,
    profile: { name: string; role: string; background: string; avatarDataUrl?: string },
    locale?: UiLocale,
  ): Promise<PersonalAssistantProfile> {
    return settingsApi.savePersonalAssistantProfile(this.http, token, userId, profile, locale);
  }

  providerSettings(token: string, locale?: UiLocale): Promise<ProviderSettings> {
    return settingsApi.providerSettings(this.http, token, locale);
  }

  upsertProviderConnection(
    token: string,
    connection: {
      templateId: string;
      connectionId?: string;
      createNew?: boolean;
      displayName?: string;
      baseUrl?: string;
      apiKeyCipher?: string;
      clearApiKey?: boolean;
      customModelId?: string;
    },
    locale?: UiLocale,
  ): Promise<ProviderSettings> {
    return settingsApi.upsertProviderConnection(this.http, token, connection, locale);
  }

  deleteProviderConnection(
    token: string,
    connectionId: string,
    locale?: UiLocale,
  ): Promise<ProviderSettings> {
    return settingsApi.deleteProviderConnection(this.http, token, connectionId, locale);
  }

  refreshProviderModels(
    token: string,
    connectionId: string,
    locale?: UiLocale,
  ): Promise<ProviderSettings> {
    return settingsApi.refreshProviderModels(this.http, token, connectionId, locale);
  }

  setProviderModelEnabled(
    token: string,
    ref: { templateId: string; modelId: string; connectionId?: string },
    enabled: boolean,
    locale?: UiLocale,
  ): Promise<ProviderSettings> {
    return settingsApi.setProviderModelEnabled(this.http, token, ref, enabled, locale);
  }

  removeCustomProviderModel(
    token: string,
    ref: { templateId: string; modelId: string; connectionId?: string },
    locale?: UiLocale,
  ): Promise<ProviderSettings> {
    return settingsApi.removeCustomProviderModel(this.http, token, ref, locale);
  }

  setProviderActiveModel(
    token: string,
    ref: { templateId: string; modelId: string; connectionId?: string },
    locale?: UiLocale,
  ): Promise<ProviderSettings> {
    return settingsApi.setProviderActiveModel(this.http, token, ref, locale);
  }

  /** CLI / SDK 接入：开始安装（runtime 代跑 npm），返回 job id 供轮询 */
  installAgentSdk(token: string, templateId: string): Promise<string> {
    return settingsApi.installAgentSdk(this.http, token, templateId);
  }

  agentSdkInstallJob(
    token: string,
    templateId: string,
    jobId: string,
  ): Promise<settingsApi.AgentSdkInstallJob> {
    return settingsApi.agentSdkInstallJob(this.http, token, templateId, jobId);
  }

  cancelAgentSdkInstall(
    token: string,
    templateId: string,
    jobId: string,
  ): Promise<ProviderSettings> {
    return settingsApi.cancelAgentSdkInstall(this.http, token, templateId, jobId);
  }

  /** 触发登录：返回 auth_url 时由桌面用系统浏览器打开 */
  loginAgentSdk(
    token: string,
    templateId: string,
    options?: { environment?: "internal" | "external" },
  ): Promise<settingsApi.AgentSdkLoginResult> {
    return settingsApi.loginAgentSdk(this.http, token, templateId, options);
  }

  checkAgentSdkLogin(
    token: string,
    templateId: string,
    options?: { environment?: "internal" | "external" },
  ): Promise<settingsApi.AgentSdkLoginResult> {
    return settingsApi.checkAgentSdkLogin(this.http, token, templateId, options);
  }

  /** OpenCode Zen：粘贴官网 API Key */
  submitAgentSdkApiKey(
    token: string,
    templateId: string,
    apiKey: string,
  ): Promise<settingsApi.AgentSdkLoginResult> {
    return settingsApi.submitAgentSdkApiKey(this.http, token, templateId, apiKey);
  }

  /** 登出本地 App：回到「已安装 / 未登录」，可以再登录别的账号 */
  logoutAgentSdk(token: string, templateId: string, locale?: UiLocale): Promise<ProviderSettings> {
    return settingsApi.logoutAgentSdk(this.http, token, templateId, locale);
  }

  uninstallAgentSdk(token: string, templateId: string, locale?: UiLocale): Promise<ProviderSettings> {
    return settingsApi.uninstallAgentSdk(this.http, token, templateId, locale);
  }

  /** 重新向本地 SDK 问一次模型目录（登录后可刷新） */
  refreshAgentSdkModels(
    token: string,
    templateId: string,
    locale?: UiLocale,
  ): Promise<ProviderSettings> {
    return settingsApi.refreshAgentSdkModels(this.http, token, templateId, locale);
  }

  hydrateProviderRuntimeSecrets(token: string, secrets: Record<string, string>): Promise<void> {
    return settingsApi.hydrateProviderRuntimeSecrets(this.http, token, secrets);
  }

  preferences(token: string): Promise<UserPreferences> {
    return settingsApi.preferences(this.http, token);
  }

  savePreferences(token: string, update: PreferencesUpdate): Promise<UserPreferences> {
    return settingsApi.savePreferences(this.http, token, update);
  }

  userSkills(token: string, userId: string): Promise<UserSkill[]> {
    return settingsApi.userSkills(this.http, token, userId);
  }

  inspectUserSkill(
    token: string,
    userId: string,
    packagePath: string,
  ): Promise<{ name: string; description: string }> {
    return settingsApi.inspectUserSkill(this.http, token, userId, packagePath);
  }

  installUserSkill(
    token: string,
    userId: string,
    packagePath: string,
    expectName?: string,
  ): Promise<UserSkill> {
    return settingsApi.installUserSkill(this.http, token, userId, packagePath, expectName);
  }

  setUserSkillEnabled(token: string, userId: string, name: string, enabled: boolean): Promise<UserSkill> {
    return settingsApi.setUserSkillEnabled(this.http, token, userId, name, enabled);
  }

  deleteUserSkill(token: string, userId: string, name: string): Promise<void> {
    return settingsApi.deleteUserSkill(this.http, token, userId, name);
  }

  userMcp(token: string, userId: string): Promise<Record<string, unknown>> {
    return settingsApi.userMcp(this.http, token, userId);
  }

  saveUserMcp(token: string, userId: string, mcpServers: Record<string, unknown>): Promise<Record<string, unknown>> {
    return settingsApi.saveUserMcp(this.http, token, userId, mcpServers);
  }

  userAgentsMd(token: string, userId: string): Promise<string> {
    return settingsApi.userAgentsMd(this.http, token, userId);
  }

  saveUserAgentsMd(token: string, userId: string, content: string): Promise<string> {
    return settingsApi.saveUserAgentsMd(this.http, token, userId, content);
  }
}
