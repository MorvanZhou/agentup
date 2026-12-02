/** 单聊历史、模型、回合控制与委派：DesktopApi 切片。 */
import type { AskUserAnswer } from "../../../model/chat/chat";
import type {
  InvocableSkill,
  ProviderModelRef,
  SessionModelState,
  UiLocale,
} from "../../../model/runtime/runtime";
import * as chatApi from "../chat";
import type { RuntimeHttp } from "../http";

export class ChatClient {
  declare protected readonly http: RuntimeHttp;

  attention(token: string, userId: string): Promise<chatApi.AttentionSnapshot> {
    return chatApi.attention(this.http, token, userId);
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

  invocableSkills(token: string, agentId: string, userId: string): Promise<InvocableSkill[]> {
    return chatApi.invocableSkills(this.http, token, agentId, userId);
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
}
