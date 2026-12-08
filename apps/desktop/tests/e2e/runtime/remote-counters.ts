/** 远程 presence e2e 计数：勿依赖 installRuntime 返回值（Win 同步/加载偶发丢 return）。 */
export const remoteCounters = {
  start: 0,
  restore: 0,
  claim: 0,
};

export function resetRemoteCounters(): void {
  remoteCounters.start = 0;
  remoteCounters.restore = 0;
  remoteCounters.claim = 0;
}
