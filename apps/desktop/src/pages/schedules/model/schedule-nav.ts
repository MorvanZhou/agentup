import type { LocationQuery, RouteLocationRaw } from "vue-router";

/** 从会话互动列日常任务进入详情/编辑时带上，返回时回到对话区。 */
export const SCHEDULE_FROM_CONVERSATION = "conversation";

export function isScheduleFromConversation(query: LocationQuery): boolean {
  return query.from === SCHEDULE_FROM_CONVERSATION;
}

export function conversationReturnRoute(): RouteLocationRaw {
  return { name: "conversation" };
}

/** 在既有 query 上保留/写入 from=conversation。 */
export function withScheduleFromConversation(
  query: Record<string, string> = {},
): Record<string, string> {
  return { ...query, from: SCHEDULE_FROM_CONVERSATION };
}
