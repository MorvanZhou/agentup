import type { ModelConfig } from "../../../config/load.js";
import type { Visit } from "../../../package/sync.js";
import type { DelegationService } from "../../delegation/index.js";
import type { ApprovalBroker } from "../../hitl/approval/index.js";
import type { ShellHangBroker } from "../../hitl/shell-hang/index.js";
import type { AskUserBroker } from "../../tools/index.js";
import type { AsyncWakeBroker } from "../../wake/index.js";
import type { TurnStreamHub } from "../turn-stream-hub.js";
import type { PromptSession, VisitChatsWakeDeps } from "../types.js";
import type { Slot, TurnProgressEvent } from "./types.js";

/**
 * VisitChats 内部协作面：重型 turn 路径（prompt / wake / drain）以自由函数形式
 * 读这份 host，不扩大对外 API。
 */
export type VisitChatsHost = {
  readonly sessions: Map<string, Slot>;
  readonly wake: AsyncWakeBroker;
  readonly turnStreams: TurnStreamHub;
  readonly open: (visit: Visit, model: ModelConfig) => Promise<PromptSession>;
  readonly approvals?: ApprovalBroker;
  readonly askUser?: AskUserBroker;
  readonly delegation?: DelegationService;
  readonly wakeDeps?: VisitChatsWakeDeps;
  readonly shellHang?: ShellHangBroker;
  emitTurnProgress(userId: string, event: TurnProgressEvent): void;
  disposeKey(key: string): void;
  busy(userId: string, agentId: string, kind?: Visit["kind"]): boolean;
  drainFollowUps(visit: Visit, model: ModelConfig): Promise<void>;
};
