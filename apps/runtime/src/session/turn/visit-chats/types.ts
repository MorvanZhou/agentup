import type { ModelConfig } from "../../../config/load.js";
import type { Visit } from "../../../package/sync.js";
import type { BusyTurnPhase, BusyTurnSource } from "../busy-turn.js";
import type { FollowUpQueue } from "../follow-up-queue.js";
import type { PromptSession } from "../types.js";

export type TurnProgressEvent =
  | { type: "dirty"; agentId: string; phase: BusyTurnPhase }
  | { type: "done"; agentId: string };

export type Slot = {
  digest: string;
  /** templateId::modelId；换模型时重建 Slot。 */
  modelKey: string;
  visit: Visit;
  model: ModelConfig;
  session: PromptSession;
  busy: boolean;
  stale: boolean;
  /** prompt=用户回合；wake=异步结果主动同步。 */
  turnPhase?: BusyTurnPhase;
  /** wake 回合的来源专家 / 后台作业（编排条）。 */
  wakeSources?: BusyTurnSource[];
  /** 当前 turn 的 finally 完成后 resolve；供 abort 等待 busy 真正解开。 */
  turnDone?: Promise<void>;
  resolveTurn?: () => void;
  /** followUp 队列：SDK 接入（无原生 steer）时，回合中用户新发消息的落点（§12.8）。 */
  followUps: FollowUpQueue;
  /** 用户停止是会话级信号，不能只依赖当前 HTTP 请求的 signal。 */
  stopRequested: boolean;
  turnAbort?: AbortController;
};

/** 队列定位只需要这三个键，路由层不必先解析出完整 Visit。 */
export type FollowUpRef = {
  userId: string;
  agentId: string;
  kind?: Visit["kind"];
};
