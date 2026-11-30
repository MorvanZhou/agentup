import type { InjectionKey, Ref } from "vue";
import { inject, unref } from "vue";

export const threadAgentIdKey = Symbol("threadAgentId") as InjectionKey<
  string | Ref<string>
>;

export function injectThreadAgentId(): string {
  return unref(inject(threadAgentIdKey, "")) || "";
}

export type ThreadGroupContext = {
  groupId: string;
  defaultExecutorId: string;
};

export const threadGroupContextKey = Symbol("threadGroupContext") as InjectionKey<
  ThreadGroupContext | null | Ref<ThreadGroupContext | null>
>;

export function injectThreadGroupContext(): ThreadGroupContext | null {
  return unref(inject(threadGroupContextKey, null)) ?? null;
}
