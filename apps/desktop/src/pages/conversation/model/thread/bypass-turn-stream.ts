import type { BusyTurn } from "../../../../shared/api/runtime/chat";

/**
 * 是否订 `/turn-stream` 旁路直播：
 * 激活中、runtime busy（wake 或 prompt）、且本机未占 `/prompt` SSE。
 * 远程 / 卸线程再挂 / followUp 与 wake 共用。
 */
export function shouldAttachBypassTurnStream(input: {
  active: boolean;
  busyTurn: BusyTurn | null | undefined;
  streamRunning: boolean;
}): boolean {
  return Boolean(input.active && input.busyTurn && !input.streamRunning);
}
