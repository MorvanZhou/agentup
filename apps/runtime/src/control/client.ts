/** 控制面 HTTP 客户端：薄 barrel，保持既有 `control/client.js` import。 */

export { BackendClientError } from "./errors.js";
export type {
  AgentCard,
  AgentListQuery,
  PreferencesUpdate,
  PublishedAgent,
  Recruit,
  SessionCredential,
  TeamCard,
  TeamMember,
  TeamRecruitResult,
  TeamUpsertInput,
  ChatFontSize,
  ThemeMode,
  UiLocale,
  UserPreferences,
} from "./types.js";
export {
  desktopHandoff,
  fetchProfile,
  login,
  oauthAuthorizeUrl,
  oauthExchange,
  updateProfile,
} from "./auth-api.js";
export {
  deleteOwnedAgent,
  downloadAgentSkill,
  listAgents,
  listOwnedAgents,
  listPublicAgents,
  publishAgent,
  publishManifest,
  recruitAgent,
  setAgentRemark,
  unrecruitAgent,
  updateAgentCard,
} from "./agents-api.js";
export {
  deleteCloudGroup,
  isCloudAuthSkip,
  listCloudGroups,
  setCloudGroupTitle,
  upsertCloudGroup,
} from "./groups-api.js";
export type { CloudGroup } from "./groups-api.js";
export { getPreferences, putPreferences } from "./preferences-api.js";
export {
  createTeam,
  deleteTeam,
  getTeam,
  listOwnedTeams,
  listPublicTeams,
  listTeams,
  recruitTeam,
  unrecruitTeam,
  updateTeam,
} from "./teams-api.js";
export { HttpPackageSource } from "./package-source.js";
export { registerRemoteDevice } from "./remote/api.js";
export { DevicePresence, defaultGatewayWsUrl } from "./remote/device-presence.js";
export type { DevicePresenceStatus } from "./remote/device-presence.js";
export type { RemoteDeviceCredentials } from "./remote/api.js";
