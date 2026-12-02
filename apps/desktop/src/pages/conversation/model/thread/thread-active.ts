import type { InjectionKey, Ref } from "vue";
import { inject, ref } from "vue";

/** 当前 Agent 线程是否在主区可见（v-show 选中）。 */
export const threadActiveKey = Symbol("threadActive") as InjectionKey<Ref<boolean>>;

export function injectThreadActive(): Ref<boolean> {
  return inject(threadActiveKey, ref(true));
}

/**
 * Agent 线程是否「真正」在主区：被选中且未被群聊层盖住。
 * 切到群时 selected agent 常仍保留，若仍把 active=true 传给 GuestBrowserPanel，
 * v-show 藏了 Vue 壳但 WebContentsView 会继续贴在原 bounds（露馅）。
 */
export function isAgentThreadSurfaceActive(input: {
  groupSurface: boolean;
  selectedAgentId: string | null | undefined;
  threadAgentId: string;
}): boolean {
  if (input.groupSurface) return false;
  const selected = typeof input.selectedAgentId === "string" ? input.selectedAgentId : "";
  const thread = typeof input.threadAgentId === "string" ? input.threadAgentId : "";
  return Boolean(selected) && selected === thread;
}
