/** Agent 目录、本地助理、发布与审批：DesktopApi 切片。 */
import type {
  AgentCard,
  AgentSourcePreview,
  PublishedAgent,
  SyncedVisit,
} from "../../../model/runtime/runtime";
import * as agentsApi from "../agents";
import type { RuntimeHttp } from "../http";

export class AgentsClient {
  declare protected readonly http: RuntimeHttp;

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

  setRemark(token: string, agentId: string, remark: string): Promise<string> {
    return agentsApi.setRemark(this.http, token, agentId, remark);
  }

  ownedAgents(token: string, options?: { userId?: string; q?: string }): Promise<AgentCard[]> {
    return agentsApi.ownedAgents(this.http, token, options);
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

  sync(token: string, agentId: string, userId: string): Promise<SyncedVisit> {
    return agentsApi.sync(this.http, token, agentId, userId);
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
}
