/** 跟进队列：DesktopApi 切片。 */
import * as followUpsApi from "../follow-ups";
import type { RuntimeHttp } from "../http";

export class FollowUpsClient {
  declare protected readonly http: RuntimeHttp;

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
}
