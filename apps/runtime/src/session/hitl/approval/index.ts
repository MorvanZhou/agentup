export { ApprovalBroker, type ApprovalResolved } from "./broker.js";
export { createApprovalExtension } from "./extension.js";
export {
  CAPABILITY_BROWSER_USE,
  CAPABILITY_COMPUTER_USE,
  CAPABILITY_COMPUTER_USE_TAKEOVER,
  capabilityAllowKey,
  externalToolAllowKey,
  isCommandTool,
  isDelegationTool,
  isMcpTool,
  needsComputerTakeover,
  sdkToolAllowKey,
} from "./tools.js";
export type {
  ApprovalExtensionOptions,
  ApprovalRequest,
  ApprovalScope,
  ProjectMountContext,
} from "./types.js";
