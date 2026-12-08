/**
 * Guest Browser 归属：进程内单例 guestId 必须绑 ownerVisitId，
 * 禁止「谁 active 谁吞」把群聊 tab 投影到其它 Agent。
 */

const owners = new Map<string, string>();

/** 测试 / 切用户时可清空。 */
export function resetGuestBrowserOwners(): void {
  owners.clear();
}

export function guestBrowserOwnerOf(guestId: string): string | undefined {
  const id = guestId.trim();
  if (!id) return undefined;
  return owners.get(id);
}

export function claimGuestBrowserOwner(guestId: string, visitId: string): void {
  const gid = guestId.trim();
  const vid = visitId.trim();
  if (!gid || !vid) return;
  if (!owners.has(gid)) owners.set(gid, vid);
}

/** 本 visit 还原 Tab / 合法打开时强制认领（覆盖陈旧 owner）。 */
export function reclaimGuestBrowserOwner(guestId: string, visitId: string): void {
  const gid = guestId.trim();
  const vid = visitId.trim();
  if (!gid || !vid) return;
  owners.set(gid, vid);
}

export function releaseGuestBrowserOwner(guestId: string, visitId: string): void {
  const gid = guestId.trim();
  const vid = visitId.trim();
  if (!gid || !vid) return;
  if (owners.get(gid) === vid) owners.delete(gid);
}

/**
 * 线程是否应消费该 IPC：须 active，且 guest 无主或主人为本 visit。
 * 首次被本线程接受时认领 owner。
 */
export function shouldApplyGuestBrowserIpc(opts: {
  threadVisitId: string;
  active: boolean;
  guestId: string;
}): boolean {
  if (!opts.active) return false;
  const visitId = opts.threadVisitId.trim();
  const guestId = opts.guestId.trim();
  if (!visitId) return false;
  // 无具体 guest（回落 open browser）→ 仅 active 线程可开，并用 visit 占位键防串
  if (!guestId) {
    claimGuestBrowserOwner(`__visit__:${visitId}`, visitId);
    return true;
  }
  const owner = owners.get(guestId);
  if (!owner) {
    owners.set(guestId, visitId);
    return true;
  }
  return owner === visitId;
}
