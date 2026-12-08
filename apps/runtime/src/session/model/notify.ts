/**
 * 会话 / 群模型变更通知：Desktop HTTP 与远程 RPC 共用。
 * Relay 订后推 Web；desktop-pulse 带 epoch 供 Desktop 重拉。
 */

export type SessionModelChange = {
  userId: string;
  /** agent_id 或 group_id */
  visitId: string;
  kind: "personal" | "local" | "recruited" | "group";
  /** 群单配改成员一对一时带上 */
  memberAgentId?: string;
};

type Listener = (change: SessionModelChange) => void;

let epoch = 0;
const listeners = new Set<Listener>();

export function sessionModelEpoch(): number {
  return epoch;
}

export function subscribeSessionModelChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 写入成功后调用；先 bump epoch 再扇出。 */
export function notifySessionModelChanged(change: SessionModelChange): void {
  epoch += 1;
  for (const listener of listeners) {
    try {
      listener(change);
    } catch {
      /* 单订户失败不挡其它端 */
    }
  }
}
