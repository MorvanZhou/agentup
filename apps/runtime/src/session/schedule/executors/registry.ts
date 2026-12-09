/**
 * 执行器注册表。新 kind 在这里登记「要不要 Provider」，
 * 导出 / 导入 / 隔离跑只问注册表，不再各自堆 if (kind)。
 */

export type ExecutorKindId = "code" | "model";

export type ExecutorPlugin = {
  id: ExecutorKindId;
  /** model 必须带可移植的固定 Provider；code 为零模型。 */
  requiresProvider: boolean;
};

const executors = new Map<string, ExecutorPlugin>();

export function registerExecutor(plugin: ExecutorPlugin): void {
  executors.set(plugin.id, plugin);
}

export function getExecutor(id: string): ExecutorPlugin | undefined {
  return executors.get(id);
}

registerExecutor({ id: "code", requiresProvider: false });
registerExecutor({ id: "model", requiresProvider: true });
