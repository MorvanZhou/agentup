/**
 * 远程操控中继公开入口（实现拆在 console-relay/）。
 * 保留本路径，避免调用方与对齐测改 import。
 */

export {
  REMOTE_CONSOLE_RPC_METHODS,
  remoteUnreadStateKey,
} from "./console-relay/constants.js";
export type { RemoteConsoleRelayDeps } from "./console-relay/types.js";
export { RemoteConsoleRelay } from "./console-relay/relay.js";
