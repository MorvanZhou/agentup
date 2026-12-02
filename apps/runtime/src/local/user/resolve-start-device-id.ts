/**
 * presence/start 的 device_id：请求体优先，否则回落本机 remote.json，
 * 避免漏传时控制面再插一条同名脏设备。
 */
export function resolveStartDeviceId(opts: {
  requested?: string | null;
  persisted?: string | null;
}): string | undefined {
  const fromRequest = (opts.requested ?? "").trim();
  if (fromRequest) return fromRequest;
  const fromDisk = (opts.persisted ?? "").trim();
  return fromDisk || undefined;
}
