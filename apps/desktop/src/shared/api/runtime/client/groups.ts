/** 群聊房间与群附件：DesktopApi 切片。 */
import type { StagedAttachment } from "../attachments";
import * as groupsApi from "../groups";
import type { RuntimeHttp } from "../http";

export class GroupsClient {
  declare protected readonly http: RuntimeHttp;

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
}
