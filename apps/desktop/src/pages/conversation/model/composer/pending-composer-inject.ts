/**
 * 跨页 / 同会话把一段正文预填进 Composer（任务「让 Agent 修改」等）。
 * 按 agent / group 表面区分；与同线程 rememberComposerDraft 分开，避免互相覆盖。
 * 已挂载的 Composer 经订阅即时写入；未挂载时 pending 留给下次 mount take。
 */

export type ComposerInjectTarget =
  | { kind: "agent"; agentId: string }
  | { kind: "group"; groupId: string };

type PendingInject = {
  target: ComposerInjectTarget;
  text: string;
};

type InjectListener = (payload: PendingInject) => void;

let pending: PendingInject | null = null;
const listeners = new Set<InjectListener>();

function targetKey(target: ComposerInjectTarget): string {
  return target.kind === "agent" ? `agent:${target.agentId}` : `group:${target.groupId}`;
}

export function setPendingComposerInject(target: ComposerInjectTarget, text: string): void {
  const trimmed = text.trim();
  if (!trimmed) {
    pending = null;
    return;
  }
  if (target.kind === "agent" && !target.agentId.trim()) return;
  if (target.kind === "group" && !target.groupId.trim()) return;
  pending = { target, text: trimmed };
  // 同会话 Composer 已挂载时立刻写入，不必等重挂
  for (const listener of [...listeners]) {
    listener(pending);
  }
}

/** 取出并清除；目标不匹配时保留 pending，返回 undefined。 */
export function takePendingComposerInject(target: ComposerInjectTarget): string | undefined {
  if (!pending) return undefined;
  if (targetKey(pending.target) !== targetKey(target)) return undefined;
  const text = pending.text;
  pending = null;
  return text;
}

/** 已挂载 Composer 订阅即时注入；返回取消函数。 */
export function subscribeComposerInject(listener: InjectListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 测试用：清空跨页注入。 */
export function clearPendingComposerInject(): void {
  pending = null;
}
