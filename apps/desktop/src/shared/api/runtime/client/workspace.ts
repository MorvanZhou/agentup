/** 工作区文件树：DesktopApi 切片。 */
import type { RuntimeHttp } from "../http";
import * as workspaceApi from "../workspace";
import type { WorkspaceEntry, WorkspaceFile } from "../workspace";

export class WorkspaceClient {
  declare protected readonly http: RuntimeHttp;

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
}
