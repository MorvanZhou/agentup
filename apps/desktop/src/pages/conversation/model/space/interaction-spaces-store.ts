/**
 * 互动列 Tab 按 visit 保活：线程 LRU / 群 v-if 卸载再挂时仍还原。
 * Guest WebContents 在主进程；此处只持久 UI 侧 tabs / 折叠态。
 */
import type { SpaceTab } from "./space-kinds";

export type InteractionSpaceSnapshot = {
  tabs: SpaceTab[];
  activeTabId: string | null;
  pickerOpen: boolean;
  collapsed: boolean;
};

const store = new Map<string, InteractionSpaceSnapshot>();

/** 测试用 */
export function resetInteractionSpacesStore(): void {
  store.clear();
}

export function readInteractionSpaceSnapshot(
  visitId: string,
): InteractionSpaceSnapshot | undefined {
  const id = visitId.trim();
  if (!id) return undefined;
  const snap = store.get(id);
  if (!snap) return undefined;
  // 深拷贝 tabs，避免跨实例共享可变数组
  return {
    tabs: snap.tabs.map((tab) => ({ ...tab })),
    activeTabId: snap.activeTabId,
    pickerOpen: snap.pickerOpen,
    collapsed: snap.collapsed,
  };
}

export function writeInteractionSpaceSnapshot(
  visitId: string,
  snap: InteractionSpaceSnapshot,
): void {
  const id = visitId.trim();
  if (!id) return;
  store.set(id, {
    tabs: snap.tabs.map((tab) => ({ ...tab })),
    activeTabId: snap.activeTabId,
    pickerOpen: snap.pickerOpen,
    collapsed: snap.collapsed,
  });
}
