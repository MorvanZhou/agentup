/**
 * 触发器注册表。人话摘要和「是否参与定时 / 探针 tick」从这里取。
 * 具体 cron 解析仍在 cron.ts。
 */
import type { ScheduleTrigger } from "../types.js";

export type TriggerPlugin = {
  id: ScheduleTrigger["kind"];
  /** 参与 nextRunAt（cron / interval）。 */
  schedulesNextRun: boolean;
  /** 参与条件探针 tick。 */
  probes: boolean;
  summarize: (trigger: ScheduleTrigger) => string;
};

const triggers = new Map<string, TriggerPlugin>();

export function registerTrigger(plugin: TriggerPlugin): void {
  triggers.set(plugin.id, plugin);
}

export function getTrigger(id: string): TriggerPlugin | undefined {
  return triggers.get(id);
}

registerTrigger({
  id: "cron",
  schedulesNextRun: true,
  probes: false,
  // 勿给 expr 包展示引号：MCP/SDK 从工具输出回落建卡时会把引号吃进 expr
  summarize: (trigger) =>
    trigger.kind === "cron" ? `cron ${trigger.expr} (${trigger.timezone})` : "cron",
});

registerTrigger({
  id: "interval",
  schedulesNextRun: true,
  probes: false,
  summarize: (trigger) =>
    trigger.kind === "interval" ? `interval ${trigger.expr} (${trigger.timezone})` : "interval",
});

registerTrigger({
  id: "condition",
  schedulesNextRun: false,
  probes: true,
  summarize: (trigger) =>
    trigger.kind === "condition"
      ? `condition "${trigger.command}" every ${trigger.interval}`
      : "condition",
});

registerTrigger({
  id: "manual",
  schedulesNextRun: false,
  probes: false,
  summarize: () => "manual only",
});
