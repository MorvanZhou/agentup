/** 群成员运行包：跨设备拉壳 / 发消息前补 sync（与 team recruit、单聊同形）。 */

import type { UiLocale } from "../i18n/index.js";
import { Runtime } from "../package/sync.js";
import { isLocalAgentId } from "./agents/local-agent.js";
import { resolveVisit } from "./routes/agents.js";

/**
 * 对缺本机投影的成员逐个 sync。
 * 已有 instance.json + cwd/.pi 的跳过；单人失败不挡其余（壳仍可用，开聊路径可再试）。
 */
export async function ensureSyncedGroupMembers(input: {
  userDataRoot: string;
  backendUrl: string;
  token: string;
  userId: string;
  agentIds: readonly string[];
  locale?: UiLocale;
}): Promise<void> {
  const { userDataRoot, backendUrl, token, userId, agentIds } = input;
  const locale = input.locale ?? "zh";
  for (const raw of agentIds) {
    const agentId = raw.trim();
    if (!agentId || isLocalAgentId(agentId)) continue;
    if (Runtime.openDiskVisit(userDataRoot, userId, agentId)) continue;
    try {
      await resolveVisit(userDataRoot, backendUrl, token, userId, agentId, locale);
    } catch {
      // 断网 / 未招募 / 包坏：留给开聊路径再报；不拖垮列表或其它成员
    }
  }
}
