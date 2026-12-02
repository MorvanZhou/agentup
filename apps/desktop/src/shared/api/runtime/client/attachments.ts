/** 单聊附件暂存：DesktopApi 切片。 */
import * as attachmentsApi from "../attachments";
import type { StagedAttachment } from "../attachments";
import type { RuntimeHttp } from "../http";

export class AttachmentsClient {
  declare protected readonly http: RuntimeHttp;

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
}
