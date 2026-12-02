import type { Visit } from "../../../package/sync.js";
import {
  ACTIVE_DELEGATIONS_CUSTOM_TYPE,
  formatActiveDelegationsContext,
  type DelegationService,
} from "../../delegation/index.js";
import {
  ATTACHMENT_PATHS_CUSTOM_TYPE,
  attachmentRefsInText,
  formatAttachmentLocations,
} from "../../workspace/attachments.js";
import {
  ASYNC_WAKE_CUSTOM_TYPE,
  formatWakeContent,
  type AsyncWakeBroker,
} from "../../wake/index.js";
import { customMessageDelivery } from "../custom-message-delivery.js";
import { visitKind } from "../helpers.js";
import type { PromptSession } from "../types.js";

/**
 * 正文里的 `@ATTACHMENTS/...` 芯片只给 cwd 相对 token；把仍存在于磁盘的引用
 * 映射成绝对路径注入（display:false）。只注路径，不展开目录内容。
 * Pi=nextTurn；SDK=立即 append。失败不阻断对话。
 */
export async function injectAttachmentPaths(
  session: PromptSession,
  cwd: string,
  text: string,
): Promise<void> {
  if (!session.sendCustomMessage || !text) return;
  try {
    const content = formatAttachmentLocations(cwd, attachmentRefsInText(text));
    if (!content) return;
    await session.sendCustomMessage(
      {
        customType: ATTACHMENT_PATHS_CUSTOM_TYPE,
        content,
        display: false,
      },
      customMessageDelivery(session),
    );
  } catch {
    // 注入失败不阻断对话
  }
}

/**
 * 本会话仍在进行中的委托 → custom message（display:false）。
 * 无任务则跳过；失败不阻断对话。
 */
export async function injectActiveDelegations(
  session: PromptSession,
  visit: Visit,
  delegation: DelegationService | undefined,
): Promise<void> {
  if (!delegation || !session.sendCustomMessage) return;
  try {
    const tasks = delegation.listTasks(visit.userId, {
      fromAgentId: visit.agentId,
    });
    const block = formatActiveDelegationsContext(tasks);
    if (!block) return;
    await session.sendCustomMessage(
      {
        customType: ACTIVE_DELEGATIONS_CUSTOM_TYPE,
        content: block,
        display: false,
      },
      customMessageDelivery(session),
    );
  } catch {
    // 列表失败不阻断；模型仍可主动 check_delegation。
  }
}

/** 用户发言前：把排队结果并进本轮（display:false；Pi=nextTurn；SDK=立即 append）。 */
export async function injectPendingAsyncWake(
  session: PromptSession,
  visit: Visit,
  wake: AsyncWakeBroker,
): Promise<void> {
  if (!session.sendCustomMessage) return;
  const kind = visitKind(visit);
  const batch = wake.takePending(visit.userId, visit.agentId, kind);
  if (batch.length === 0) return;
  try {
    await session.sendCustomMessage(
      {
        customType: ASYNC_WAKE_CUSTOM_TYPE,
        content: formatWakeContent(batch),
        display: false,
        details: { items: batch.map((item) => item.details ?? { id: item.id }) },
      },
      customMessageDelivery(session),
    );
    for (const item of batch) {
      try {
        item.markDelivered();
      } catch {
        // 标记失败不阻断对话
      }
    }
  } catch {
    wake.requeue(batch);
  }
}
