import { AgentsClient } from "./agents";
import { AttachmentsClient } from "./attachments";
import { AuthClient } from "./auth";
import { DesktopApiBase } from "./base";
import { ChatClient } from "./chat";
import { CommunitySkillsClient } from "./community-skills";
import { FollowUpsClient } from "./follow-ups";
import { GroupsClient } from "./groups";
import { applyMixins } from "./mixins";
import { PreviewClient } from "./preview";
import { ProjectRootsClient } from "./project-roots";
import { PulseClient } from "./pulse";
import { RemoteClient } from "./remote";
import { SchedulesClient } from "./schedules";
import { SettingsClient } from "./settings";
import { StateClient } from "./state";
import { TeamsClient } from "./teams";
import { WorkspaceClient } from "./workspace";

/** 切片只贡献方法；http 留在 DesktopApiBase，避免与 declare 字段冲突。 */
type ClientMethods<T> = Omit<T, "http">;

/** 本机 runtime 的桌面端 API 门面；按领域拆在 client/ 各切片。 */
export interface DesktopApi
  extends ClientMethods<AuthClient>,
    ClientMethods<AgentsClient>,
    ClientMethods<TeamsClient>,
    ClientMethods<StateClient>,
    ClientMethods<SettingsClient>,
    ClientMethods<CommunitySkillsClient>,
    ClientMethods<ChatClient>,
    ClientMethods<PulseClient>,
    ClientMethods<AttachmentsClient>,
    ClientMethods<GroupsClient>,
    ClientMethods<WorkspaceClient>,
    ClientMethods<PreviewClient>,
    ClientMethods<ProjectRootsClient>,
    ClientMethods<FollowUpsClient>,
    ClientMethods<SchedulesClient>,
    ClientMethods<RemoteClient> {}

export class DesktopApi extends DesktopApiBase {
  // 方法体由下方 mixin 挂上原型
}

applyMixins(DesktopApi, [
  AuthClient,
  AgentsClient,
  TeamsClient,
  StateClient,
  SettingsClient,
  CommunitySkillsClient,
  ChatClient,
  PulseClient,
  AttachmentsClient,
  GroupsClient,
  WorkspaceClient,
  PreviewClient,
  ProjectRootsClient,
  FollowUpsClient,
  SchedulesClient,
  RemoteClient,
]);
