import { tf } from "../../../shared/model/ui/ui-locale";

/** 只注入 task_id + 简短「请改这个任务」提示，不塞整份摘要。 */
export function buildTaskInjectText(schedule: { id: string }): string {
  return tf("schedulesImproveInChatPrefix", { id: schedule.id });
}
