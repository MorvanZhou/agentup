/**
 * 平台 MCP 首装/拉起准备态：给 Desktop 脉冲与协助卡白话提示。
 * 不进父消息；也不替代委托过程流。
 */

export type PlatformPrepareKind = "computer" | "browser";
export type PlatformPreparePhase = "preparing" | "ready" | "failed";

export type PlatformPrepareEvent = {
  kind: PlatformPrepareKind;
  phase: PlatformPreparePhase;
  at: number;
};

export type PlatformPrepareSnapshot = {
  computer: PlatformPreparePhase | null;
  browser: PlatformPreparePhase | null;
};

type Listener = (event: PlatformPrepareEvent) => void;

const state: PlatformPrepareSnapshot = {
  computer: null,
  browser: null,
};
const listeners = new Set<Listener>();

/** 当前准备态快照（供 /desktop-pulse）。 */
export function platformPrepareSnapshot(): PlatformPrepareSnapshot {
  return { computer: state.computer, browser: state.browser };
}

/** 发出准备态；ready 后短暂保留，便于脉冲读到一次。 */
export function emitPlatformPrepare(
  input: Omit<PlatformPrepareEvent, "at"> & { at?: number },
): void {
  const event: PlatformPrepareEvent = {
    kind: input.kind,
    phase: input.phase,
    at: input.at ?? Date.now(),
  };
  state[input.kind] = input.phase;
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // 旁路通知失败不影响安装
    }
  }
}

export function subscribePlatformPrepare(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 单测重置。 */
export function resetPlatformPrepareForTests(): void {
  state.computer = null;
  state.browser = null;
  listeners.clear();
}
