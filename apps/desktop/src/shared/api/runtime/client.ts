import type { UIMessage } from "ai";

import type { AskUserAnswer } from "../../model/chat/chat";
import type {
  AgentCard,
  AgentSourcePreview,
  CommunitySkillHit,
  CommunitySkillSort,
  CommunitySkillSource,
  InvocableSkill,
  OpenSurface,
  PersonalAssistantProfile,
  ProviderModelRef,
  ProviderSettings,
  PublishedAgent,
  Session,
  SessionModelState,
  SyncedVisit,
  TeamCard,
  PreferencesUpdate,
  UiLocale,
  UserSkill,
  UserState,
  UserPreferences,
} from "../../model/runtime/runtime";

import * as agentsApi from "./agents";
import * as attachmentsApi from "./attachments";
import * as authApi from "./auth";
import { runtimeBaseUrl } from "./base-url";
import * as chatApi from "./chat";
import * as communitySkillsApi from "./community-skills";
import { RuntimeHttp } from "./http";
import * as settingsApi from "./settings";
import * as stateApi from "./state";
import * as groupsApi from "./groups";
import * as projectRootsApi from "./project-roots";
import * as schedulesApi from "./schedules";
import * as followUpsApi from "./follow-ups";
import * as pulseApi from "./pulse";
import * as teamsApi from "./teams";
import * as workspaceApi from "./workspace";
import type { WorkspaceEntry, WorkspaceFile } from "./workspace";
import * as previewApi from "./preview";
import type { PreviewRecipeDto } from "./preview";
import type { StagedAttachment } from "./attachments";

/** 本机 runtime 的桌面端 API 门面；按领域拆在同目录其它文件。 */
export class DesktopApi {
  private readonly http: RuntimeHttp;

  constructor(baseUrl = runtimeBaseUrl(), fetchImpl: typeof fetch = fetch) {
    this.http = new RuntimeHttp(baseUrl, fetchImpl);
  }

  /** 测例用；产品登录走浏览器 + oauthExchange。 */
  login(email: string, password: string): Promise<Session> {
    return authApi.login(this.http, email, password);
  }

  oauthExchange(code: string): Promise<Session> {
    return authApi.oauthExchange(this.http, code);
  }

  desktopHandoff(token: string): Promise<string> {
    return authApi.desktopHandoff(this.http, token);
  }

  fetchMe(token: string): Promise<Session> {
    return authApi.fetchMe(this.http, token);
  }

  accountAvatar(userId: string): Promise<string | undefined> {
    return authApi.accountAvatar(this.http, userId);
  }

  updateProfile(
    token: string,
    nickname: string,
    options: { avatarBase64?: string } = {},
  ): Promise<Session> {
    return authApi.updateProfile(this.http, token, nickname, options);
  }

  migrateGuestUser(token: string, fromUserId: string, toUserId: string): Promise<void> {
    return authApi.migrateGuestUser(this.http, token, fromUserId, toUserId);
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

  agents(
    token: string,
    options?: { userId?: string; q?: string; recruited?: boolean; projected?: boolean },
  ): Promise<AgentCard[]> {
    return agentsApi.agents(this.http, token, options);
  }

  localAgents(token: string, userId: string, options?: { q?: string }): Promise<AgentCard[]> {
    return agentsApi.localAgents(this.http, token, userId, options);
  }

  createLocalAgent(
    token: string,
    userId: string,
    input: {
      name: string;
      role: string;
      background: string;
      rules?: string;
      avatarDataUrl?: string;
      skillPaths?: string[];
      mcpServers?: Record<string, unknown>;
    },
  ): Promise<AgentCard> {
    return agentsApi.createLocalAgent(this.http, token, userId, input);
  }

  getLocalAgent(token: string, userId: string, agentId: string): Promise<AgentCard> {
    return agentsApi.getLocalAgent(this.http, token, userId, agentId);
  }

  updateLocalAgent(
    token: string,
    userId: string,
    agentId: string,
    input: {
      name: string;
      role: string;
      background: string;
      rules?: string;
      avatarDataUrl?: string;
      skillPaths?: string[];
      removeSkills?: string[];
      mcpServers?: Record<string, unknown>;
    },
  ): Promise<AgentCard> {
    return agentsApi.updateLocalAgent(this.http, token, userId, agentId, input);
  }

  bindLocalPublishedAgent(
    token: string,
    userId: string,
    agentId: string,
    publishedAgentId: string,
  ): Promise<AgentCard> {
    return agentsApi.bindLocalPublishedAgent(this.http, token, userId, agentId, publishedAgentId);
  }

  exportLocalAgentSkill(
    token: string,
    userId: string,
    agentId: string,
    skillName: string,
    destination: string,
  ): Promise<{ path: string }> {
    return agentsApi.exportLocalAgentSkill(this.http, token, userId, agentId, skillName, destination);
  }

  deleteLocalAgent(token: string, userId: string, agentId: string): Promise<void> {
    return agentsApi.deleteLocalAgent(this.http, token, userId, agentId);
  }

  publicAgents(options?: { q?: string }): Promise<AgentCard[]> {
    return agentsApi.publicAgents(this.http, options);
  }

  publicTeams(options?: { userId?: string; q?: string }): Promise<TeamCard[]> {
    return teamsApi.publicTeams(this.http, options);
  }

  teams(
    token: string,
    options?: { userId?: string; q?: string; recruited?: boolean },
  ): Promise<TeamCard[]> {
    return teamsApi.teams(this.http, token, options);
  }

  ownedTeams(token: string, options?: { userId?: string; q?: string }): Promise<TeamCard[]> {
    return teamsApi.ownedTeams(this.http, token, options);
  }

  getTeam(token: string, teamId: string, options?: { userId?: string }): Promise<TeamCard> {
    return teamsApi.getTeam(this.http, token, teamId, options);
  }

  createTeam(
    token: string,
    input: teamsApi.TeamUpsertInput,
    options?: { userId?: string },
  ): Promise<TeamCard> {
    return teamsApi.createTeam(this.http, token, input, options);
  }

  updateTeam(
    token: string,
    teamId: string,
    input: teamsApi.TeamUpsertInput,
    options?: { userId?: string },
  ): Promise<TeamCard> {
    return teamsApi.updateTeam(this.http, token, teamId, input, options);
  }

  deleteTeam(token: string, teamId: string): Promise<void> {
    return teamsApi.deleteTeam(this.http, token, teamId);
  }

  recruitTeam(token: string, userId: string, teamId: string): Promise<teamsApi.TeamRecruitResult> {
    return teamsApi.recruitTeam(this.http, token, userId, teamId);
  }

  state(token: string, userId: string): Promise<UserState> {
    return stateApi.state(this.http, token, userId);
  }

  saveState(
    token: string,
    userId: string,
    unread: Record<string, number>,
    previews: Record<string, string>,
    lastActiveAt: Record<string, number>,
    openSurface: OpenSurface | null,
  ): Promise<UserState> {
    return stateApi.saveState(
      this.http,
      token,
      userId,
      unread,
      previews,
      lastActiveAt,
      openSurface,
    );
  }

  setRemark(token: string, agentId: string, remark: string): Promise<string> {
    return agentsApi.setRemark(this.http, token, agentId, remark);
  }

  ownedAgents(token: string, options?: { userId?: string; q?: string }): Promise<AgentCard[]> {
    return agentsApi.ownedAgents(this.http, token, options);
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

  searchCommunitySkills(
    token: string,
    source: CommunitySkillSource,
    query: string,
    options?: { limit?: number; sort?: CommunitySkillSort },
  ): Promise<CommunitySkillHit[]> {
    return communitySkillsApi.searchCommunitySkills(this.http, token, source, query, options);
  }

  fetchCommunitySkill(
    token: string,
    input: {
      source: CommunitySkillSource;
      slug: string;
      owner?: string;
      version?: string;
    },
  ): Promise<{ path: string; name: string }> {
    return communitySkillsApi.fetchCommunitySkill(this.http, token, input);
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

  recruit(token: string, agentId: string): Promise<void> {
    return agentsApi.recruit(this.http, token, agentId);
  }

  dismiss(token: string, agentId: string, userId: string): Promise<void> {
    return agentsApi.dismiss(this.http, token, agentId, userId);
  }

  deleteOwnedAgent(token: string, agentId: string, userId: string): Promise<void> {
    return agentsApi.deleteOwnedAgent(this.http, token, agentId, userId);
  }

  attention(token: string, userId: string): Promise<chatApi.AttentionSnapshot> {
    return chatApi.attention(this.http, token, userId);
  }

  desktopPulse(token: string, userId: string): Promise<pulseApi.DesktopPulseSnapshot> {
    return pulseApi.desktopPulse(this.http, token, userId);
  }

  decideApproval(
    token: string,
    approvalId: string,
    allow: boolean,
    scope: "once" | "session" | "agent" = "once",
    options?: { browserEngine?: "guest" | "system" },
  ): Promise<void> {
    return chatApi.decideApproval(this.http, token, approvalId, allow, scope, options);
  }

  decideShellHang(
    token: string,
    hangId: string,
    action: "kill" | "wait" | "bg",
  ): Promise<void> {
    return chatApi.decideShellHang(this.http, token, hangId, action);
  }

  answerAskUser(token: string, askUserId: string, answer: AskUserAnswer): Promise<void> {
    return chatApi.answerAskUser(this.http, token, askUserId, answer);
  }

  publish(
    token: string,
    agentDir: string,
    name: string,
    role: string,
    background: string,
    agentId?: string,
    rules = "",
  ): Promise<PublishedAgent> {
    return agentsApi.publish(this.http, token, agentDir, name, role, background, agentId, rules);
  }

  publishFromEditor(
    token: string,
    input: {
      name: string;
      role: string;
      background: string;
      rules?: string;
      agentId?: string;
      skillPaths?: string[];
      removeSkills?: string[];
      mcpServers?: Record<string, unknown>;
      avatarDataUrl?: string;
    },
  ): Promise<PublishedAgent> {
    return agentsApi.publishFromEditor(this.http, token, input);
  }

  loadPublishEditorMcp(token: string, publishedAgentId: string): Promise<string> {
    return agentsApi.loadPublishEditorMcp(this.http, token, publishedAgentId);
  }

  previewPublishEditor(
    token: string,
    publishedAgentId: string,
  ): Promise<{
    name: string;
    role: string;
    background: string;
    rules: string;
    skills: string[];
    mcpServers: Record<string, unknown>;
    avatarUrl?: string;
  }> {
    return agentsApi.previewPublishEditor(this.http, token, publishedAgentId);
  }

  updateAgentCard(
    token: string,
    agentId: string,
    input: {
      name: string;
      role: string;
      background: string;
      rules?: string;
      avatarDataUrl?: string;
      userId?: string;
    },
  ): Promise<AgentCard> {
    return agentsApi.updateCard(this.http, token, agentId, input);
  }

  importPublishedLocal(token: string, userId: string, publishedAgentId: string): Promise<AgentCard> {
    return agentsApi.importPublishedLocal(this.http, token, userId, publishedAgentId);
  }

  exportPublishedSkill(
    token: string,
    userId: string,
    agentId: string,
    skillName: string,
    destination: string,
  ): Promise<{ path: string }> {
    return agentsApi.exportPublishedSkill(this.http, token, userId, agentId, skillName, destination);
  }

  inspectAgent(token: string, agentDir: string): Promise<AgentSourcePreview> {
    return agentsApi.inspectAgent(this.http, token, agentDir);
  }

  visitDirectory(token: string, agentId: string, userId: string): Promise<string> {
    return agentsApi.visitDirectory(this.http, token, agentId, userId);
  }

  invocableSkills(token: string, agentId: string, userId: string): Promise<InvocableSkill[]> {
    return chatApi.invocableSkills(this.http, token, agentId, userId);
  }

  stageAttachment(
    token: string,
    userId: string,
    agentId: string,
    file: { name: string; mediaType: string; dataBase64: string },
  ): Promise<StagedAttachment> {
    return attachmentsApi.stageAttachment(this.http, token, userId, agentId, file);
  }

  /** 大文件直连：传本机路径让 runtime 复制，渲染进程不读内容。 */
  stageAttachmentFromPath(
    token: string,
    userId: string,
    agentId: string,
    file: { name: string; mediaType: string; path: string },
  ): Promise<StagedAttachment> {
    return attachmentsApi.stageAttachmentFromPath(this.http, token, userId, agentId, file);
  }

  deleteStagedAttachment(
    token: string,
    userId: string,
    agentId: string,
    relativePath: string,
  ): Promise<void> {
    return attachmentsApi.deleteStagedAttachment(this.http, token, userId, agentId, relativePath);
  }

  history(
    token: string,
    agentId: string,
    userId: string,
    options?: { limit?: number; before?: string },
  ) {
    return chatApi.history(this.http, token, agentId, userId, options);
  }

  sessionModel(
    token: string,
    agentId: string,
    userId: string,
    locale?: UiLocale,
  ): Promise<SessionModelState> {
    return chatApi.sessionModel(this.http, token, agentId, userId, locale);
  }

  setSessionModel(
    token: string,
    agentId: string,
    userId: string,
    ref: ProviderModelRef,
    locale?: UiLocale,
  ): Promise<SessionModelState> {
    return chatApi.setSessionModel(this.http, token, agentId, userId, ref, locale);
  }

  setSessionModelMode(
    token: string,
    agentId: string,
    userId: string,
    mode: "unified" | "perAgent",
    locale?: UiLocale,
  ): Promise<SessionModelState> {
    return chatApi.setSessionModelMode(this.http, token, agentId, userId, mode, locale);
  }

  abortTurn(token: string, agentId: string, userId: string): Promise<void> {
    return chatApi.abortTurn(this.http, token, agentId, userId);
  }

  /** 插话：插进正在跑的回合（API / Pi 原生）；false = 没插上，走停止后重发。 */
  steerTurn(token: string, agentId: string, userId: string, text: string): Promise<boolean> {
    return chatApi.steerTurn(this.http, token, agentId, userId, text);
  }

  clearContext(token: string, agentId: string, userId: string): Promise<void> {
    return chatApi.clearContext(this.http, token, agentId, userId);
  }

  clearHistory(token: string, agentId: string, userId: string): Promise<void> {
    return chatApi.clearHistory(this.http, token, agentId, userId);
  }

  listDelegations(
    token: string,
    userId: string,
    options: {
      unseenOnly?: boolean;
      status?: chatApi.DelegationTaskDto["status"];
      fromAgentId?: string;
    } = {},
  ): Promise<chatApi.DelegationTaskDto[]> {
    return chatApi.listDelegations(this.http, token, userId, options);
  }

  acknowledgeDelegation(token: string, userId: string, taskId: string): Promise<void> {
    return chatApi.acknowledgeDelegation(this.http, token, userId, taskId);
  }

  cancelDelegation(
    token: string,
    userId: string,
    taskId: string,
  ): Promise<{ id: string; status: chatApi.DelegationTaskDto["status"] }> {
    return chatApi.cancelDelegation(this.http, token, userId, taskId);
  }

  listBackgroundJobs(
    token: string,
    userId: string,
    options: {
      unseenOnly?: boolean;
      status?: chatApi.BackgroundJobDto["status"];
      agentId?: string;
    } = {},
  ): Promise<chatApi.BackgroundJobDto[]> {
    return chatApi.listBackgroundJobs(this.http, token, userId, options);
  }

  acknowledgeBackgroundJob(token: string, userId: string, jobId: string): Promise<void> {
    return chatApi.acknowledgeBackgroundJob(this.http, token, userId, jobId);
  }

  cancelBackgroundJob(
    token: string,
    userId: string,
    jobId: string,
  ): Promise<{ id: string; status: chatApi.BackgroundJobDto["status"] }> {
    return chatApi.cancelBackgroundJob(this.http, token, userId, jobId);
  }

  delegationHistory(
    token: string,
    userId: string,
    taskId: string,
  ): Promise<chatApi.DelegationHistoryDto> {
    return chatApi.delegationHistory(this.http, token, userId, taskId);
  }

  sync(token: string, agentId: string, userId: string): Promise<SyncedVisit> {
    return agentsApi.sync(this.http, token, agentId, userId);
  }

  stageGroupAttachment(
    token: string,
    userId: string,
    groupId: string,
    file: { name: string; mediaType: string; dataBase64: string },
  ): Promise<StagedAttachment> {
    return groupsApi.stageGroupAttachment(this.http, token, userId, groupId, file);
  }

  /** 群聊大文件直连：传本机路径让 runtime 复制。 */
  stageGroupAttachmentFromPath(
    token: string,
    userId: string,
    groupId: string,
    file: { name: string; mediaType: string; path: string },
  ): Promise<StagedAttachment> {
    return groupsApi.stageGroupAttachmentFromPath(this.http, token, userId, groupId, file);
  }

  deleteGroupAttachment(token: string, userId: string, groupId: string, path: string): Promise<void> {
    return groupsApi.deleteGroupAttachment(this.http, token, userId, groupId, path);
  }

  clearGroupContext(token: string, userId: string, groupId: string): Promise<groupsApi.GroupLive> {
    return groupsApi.clearGroupContext(this.http, token, userId, groupId);
  }

  agentApprovals(
    token: string,
    agentId: string,
    userId: string,
  ): Promise<agentsApi.AgentApprovals> {
    return agentsApi.agentApprovals(this.http, token, agentId, userId);
  }

  saveAgentApprovals(
    token: string,
    agentId: string,
    userId: string,
    patch: agentsApi.AgentApprovalsPatch,
  ): Promise<agentsApi.AgentApprovals> {
    return agentsApi.saveAgentApprovals(this.http, token, agentId, userId, patch);
  }

  listWorkspace(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    directory: string,
    workspaceScope?: workspaceApi.WorkspaceScope,
  ): Promise<{ path: string; entries: WorkspaceEntry[] }> {
    return workspaceApi.listWorkspace(
      this.http,
      token,
      userId,
      agentId,
      personal,
      directory,
      workspaceScope,
    );
  }

  readWorkspaceFile(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    filePath: string,
    workspaceScope?: workspaceApi.WorkspaceScope,
  ): Promise<WorkspaceFile> {
    return workspaceApi.readWorkspaceFile(
      this.http,
      token,
      userId,
      agentId,
      personal,
      filePath,
      workspaceScope,
    );
  }

  writeWorkspaceText(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    filePath: string,
    text: string,
    workspaceScope?: workspaceApi.WorkspaceScope,
  ): Promise<void> {
    return workspaceApi.writeWorkspaceText(
      this.http,
      token,
      userId,
      agentId,
      personal,
      filePath,
      text,
      workspaceScope,
    );
  }

  createWorkspaceEntry(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    filePath: string,
    kind: "file" | "dir",
    workspaceScope?: workspaceApi.WorkspaceScope,
  ): Promise<void> {
    return workspaceApi.createWorkspaceEntry(
      this.http,
      token,
      userId,
      agentId,
      personal,
      filePath,
      kind,
      workspaceScope,
    );
  }

  renameWorkspaceEntry(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    filePath: string,
    name: string,
    workspaceScope?: workspaceApi.WorkspaceScope,
  ): Promise<string> {
    return workspaceApi.renameWorkspaceEntry(
      this.http,
      token,
      userId,
      agentId,
      personal,
      filePath,
      name,
      workspaceScope,
    );
  }

  deleteWorkspaceEntry(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    filePath: string,
    workspaceScope?: workspaceApi.WorkspaceScope,
  ): Promise<void> {
    return workspaceApi.deleteWorkspaceEntry(
      this.http,
      token,
      userId,
      agentId,
      personal,
      filePath,
      workspaceScope,
    );
  }

  resolveWorkspaceAbsolute(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    filePath: string,
    workspaceScope?: workspaceApi.WorkspaceScope,
  ): Promise<string> {
    return workspaceApi.resolveWorkspaceAbsolute(
      this.http,
      token,
      userId,
      agentId,
      personal,
      filePath,
      workspaceScope,
    );
  }

  listPreviewRecipes(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
  ): Promise<PreviewRecipeDto[]> {
    return previewApi.listPreviewRecipes(this.http, token, userId, agentId, personal);
  }

  startPreviewRecipe(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    recipeId: string,
    holderAgentId?: string,
    force?: boolean,
  ): Promise<previewApi.PreviewStartResultDto> {
    return previewApi.startPreviewRecipe(
      this.http,
      token,
      userId,
      agentId,
      personal,
      recipeId,
      holderAgentId,
      force,
    );
  }

  stopPreviewRecipe(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    recipeId: string,
    holderAgentId?: string,
  ): Promise<PreviewRecipeDto> {
    return previewApi.stopPreviewRecipe(
      this.http,
      token,
      userId,
      agentId,
      personal,
      recipeId,
      holderAgentId,
    );
  }

  pinPreviewRecipeHeader(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    recipeId: string,
    pinned: boolean,
  ): Promise<PreviewRecipeDto> {
    return previewApi.pinPreviewRecipeHeader(
      this.http,
      token,
      userId,
      agentId,
      personal,
      recipeId,
      pinned,
    );
  }

  dismissPreviewRecipe(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    recipeId: string,
    holderAgentId?: string,
  ): Promise<PreviewRecipeDto> {
    return previewApi.dismissPreviewRecipe(
      this.http,
      token,
      userId,
      agentId,
      personal,
      recipeId,
      holderAgentId,
    );
  }

  listProjectRoots(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
  ): Promise<string[]> {
    return projectRootsApi.listProjectRoots(this.http, token, userId, agentId, personal);
  }

  addProjectRoot(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    path: string,
  ): Promise<string[]> {
    return projectRootsApi.addProjectRoot(this.http, token, userId, agentId, personal, path);
  }

  removeProjectRoot(
    token: string,
    userId: string,
    agentId: string,
    personal: boolean,
    path: string,
  ): Promise<string[]> {
    return projectRootsApi.removeProjectRoot(this.http, token, userId, agentId, personal, path);
  }

  listFollowUps(token: string, userId: string, agentId: string): Promise<followUpsApi.FollowUpItem[]> {
    return followUpsApi.listFollowUps(this.http, token, userId, agentId);
  }

  enqueueFollowUp(
    token: string,
    userId: string,
    agentId: string,
    text: string,
  ): Promise<followUpsApi.FollowUpItem[]> {
    return followUpsApi.enqueueFollowUp(this.http, token, userId, agentId, text);
  }

  updateFollowUp(
    token: string,
    userId: string,
    agentId: string,
    id: string,
    text: string,
  ): Promise<followUpsApi.FollowUpItem[]> {
    return followUpsApi.updateFollowUp(this.http, token, userId, agentId, id, text);
  }

  promoteFollowUp(
    token: string,
    userId: string,
    agentId: string,
    id: string,
  ): Promise<followUpsApi.FollowUpItem[]> {
    return followUpsApi.promoteFollowUp(this.http, token, userId, agentId, id);
  }

  removeFollowUp(
    token: string,
    userId: string,
    agentId: string,
    id: string,
  ): Promise<followUpsApi.FollowUpItem[]> {
    return followUpsApi.removeFollowUp(this.http, token, userId, agentId, id);
  }

  clearFollowUps(token: string, userId: string, agentId: string): Promise<number> {
    return followUpsApi.clearFollowUps(this.http, token, userId, agentId);
  }

  resumeFollowUps(token: string, userId: string, agentId: string): Promise<void> {
    return followUpsApi.resumeFollowUps(this.http, token, userId, agentId);
  }

  listGroups(token: string, userId: string) {
    return groupsApi.listGroups(this.http, token, userId);
  }

  createGroup(
    token: string,
    userId: string,
    title: string,
    members: groupsApi.GroupMember[],
    defaultHolderId?: string,
  ) {
    return groupsApi.createGroup(this.http, token, userId, title, members, defaultHolderId);
  }

  renameGroup(token: string, userId: string, groupId: string, title: string) {
    return groupsApi.renameGroup(this.http, token, userId, groupId, title);
  }

  setGroupMembers(
    token: string,
    userId: string,
    groupId: string,
    members: groupsApi.GroupMember[],
    defaultHolderId?: string,
  ) {
    return groupsApi.setGroupMembers(
      this.http,
      token,
      userId,
      groupId,
      members,
      defaultHolderId,
    );
  }

  setGroupModelMode(
    token: string,
    userId: string,
    groupId: string,
    mode: "unified" | "perAgent",
  ) {
    return groupsApi.setGroupModelMode(this.http, token, userId, groupId, mode);
  }

  setGroupModel(
    token: string,
    userId: string,
    groupId: string,
    ref: { templateId: string; modelId: string },
  ) {
    return groupsApi.setGroupModel(this.http, token, userId, groupId, ref);
  }

  getGroup(token: string, userId: string, groupId: string) {
    return groupsApi.getGroup(this.http, token, userId, groupId);
  }

  groupLines(
    token: string,
    userId: string,
    groupId: string,
    options: { limit: number; before?: string },
  ) {
    return groupsApi.groupLines(this.http, token, userId, groupId, options);
  }

  postGroupMessage(token: string, userId: string, groupId: string, text: string) {
    return groupsApi.postGroupMessage(this.http, token, userId, groupId, text);
  }

  editGroupMessage(token: string, userId: string, groupId: string, messageId: string, text: string) {
    return groupsApi.editGroupMessage(this.http, token, userId, groupId, messageId, text);
  }

  cancelGroupQueue(token: string, userId: string, groupId: string, queueId: string) {
    return groupsApi.cancelGroupQueue(this.http, token, userId, groupId, queueId);
  }

  stopGroup(token: string, userId: string, groupId: string) {
    return groupsApi.stopGroup(this.http, token, userId, groupId);
  }

  deleteGroup(token: string, userId: string, groupId: string): Promise<void> {
    return groupsApi.deleteGroup(this.http, token, userId, groupId);
  }

  clearGroupWorkspace(token: string, userId: string, groupId: string, includeWork: boolean): Promise<void> {
    return groupsApi.clearGroupWorkspace(this.http, token, userId, groupId, includeWork);
  }

  listSchedules(
    token: string,
    userId: string,
    filter?: { agentId?: string; groupId?: string },
  ) {
    return schedulesApi.listSchedules(this.http, token, userId, filter);
  }

  getSchedule(token: string, userId: string, scheduleId: string, locale?: UiLocale) {
    return schedulesApi.getSchedule(this.http, token, userId, scheduleId, locale);
  }

  createSchedule(
    token: string,
    userId: string,
    input: schedulesApi.ScheduleCreateInput,
    locale?: UiLocale,
  ) {
    return schedulesApi.createSchedule(this.http, token, userId, input, locale);
  }

  updateSchedule(
    token: string,
    userId: string,
    scheduleId: string,
    patch: schedulesApi.ScheduleUpdateInput,
    locale?: UiLocale,
  ) {
    return schedulesApi.updateSchedule(this.http, token, userId, scheduleId, patch, locale);
  }

  deleteSchedule(token: string, userId: string, scheduleId: string, locale?: UiLocale): Promise<void> {
    return schedulesApi.deleteSchedule(this.http, token, userId, scheduleId, locale);
  }

  listScheduleRuns(
    token: string,
    userId: string,
    scheduleId: string,
    limit?: number,
    locale?: UiLocale,
  ) {
    return schedulesApi.listScheduleRuns(this.http, token, userId, scheduleId, limit, locale);
  }

  getScheduleRun(
    token: string,
    userId: string,
    scheduleId: string,
    runId: string,
    locale?: UiLocale,
  ) {
    return schedulesApi.getScheduleRun(this.http, token, userId, scheduleId, runId, locale);
  }

  runScheduleNow(token: string, userId: string, scheduleId: string, locale?: UiLocale) {
    return schedulesApi.runScheduleNow(this.http, token, userId, scheduleId, locale);
  }

  addScheduleFiles(
    token: string,
    userId: string,
    scheduleId: string,
    input: {
      workspaceFiles?: schedulesApi.ScheduleWorkspaceFileSpecDto[];
      uploadFiles?: schedulesApi.ScheduleUploadFileInputDto[];
    },
    locale?: UiLocale,
  ) {
    return schedulesApi.addScheduleFiles(this.http, token, userId, scheduleId, input, locale);
  }

  deleteScheduleFile(
    token: string,
    userId: string,
    scheduleId: string,
    relPath: string,
    locale?: UiLocale,
  ) {
    return schedulesApi.deleteScheduleFile(this.http, token, userId, scheduleId, relPath, locale);
  }
}
