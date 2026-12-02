/** 项目根目录：DesktopApi 切片。 */
import * as projectRootsApi from "../project-roots";
import type { RuntimeHttp } from "../http";

export class ProjectRootsClient {
  declare protected readonly http: RuntimeHttp;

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
}
