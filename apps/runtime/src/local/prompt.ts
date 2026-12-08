import type { IncomingMessage, ServerResponse } from "node:http";

import { createUIMessageStream, pipeUIMessageStreamToResponse, type UIMessageChunk } from "ai";

import { ConfigError, type ModelConfig } from "../config/load.js";
import type { UiLocale } from "../i18n/locale.js";
import { AttachmentError, type PromptAttachment } from "../session/workspace/attachments.js";
import { resolveVisitModelConfig } from "../session/model/session-model.js";
import { FollowUpQueueFull, type FollowUpItem } from "../session/turn/follow-up-queue.js";
import { ChatBusy, VisitChats, type PromptRewind } from "../session/turn/index.js";
import type { Visit } from "../package/sync.js";
import { LocalError, sendNodeJson } from "./http.js";

export async function streamPrompt(
  chats: VisitChats,
  /** 设备级回落（委托等）；主对话按 Visit session 解析。 */
  readModel: () => ModelConfig,
  visit: Visit,
  text: string,
  req: IncomingMessage,
  res: ServerResponse,
  rewind?: PromptRewind,
  attachments: readonly PromptAttachment[] = [],
  userDataRoot?: string,
  locale?: UiLocale | string | null,
): Promise<void> {
  const model = userDataRoot
    ? resolveVisitModelConfig(userDataRoot, visit)
    : readModel();
  const cancel = new AbortController();
  // 客户端断开只停 HTTP 扇出，不 abort 回合（显式 /abort 才杀）。
  const onClientGone = () => {
    if (res.writableFinished) return;
    cancel.abort();
  };
  const socket = req.socket;
  socket?.once("close", onClientGone);
  res.once("close", onClientGone);
  try {
    // 本地 Agent App（SDK）没有原生 steer：回合进行中不再 409，改为进 followUp 队列
    // （.cursor/skills/agentup-sdk-adapter/references/follow-up.md）。纯附件的消息仍走原路径，队列这版只收文本。
    if (
      text.trim() &&
      chats.usesFollowUpQueue(model) &&
      chats.busy(visit.userId, visit.agentId, visit.kind)
    ) {
      const queued = chats.enqueueFollowUp(visit, text.trim());
      sendNodeJson(res, 202, {
        queued: serializeFollowUp(queued),
        queue: chats.listFollowUps(visit).map(serializeFollowUp),
      });
      return;
    }
    // 不把 HTTP cancel 传进 promptStream：回合跟 VisitChats.abort / turnAbort。
    const stream = await chats.promptStream(
      visit,
      model,
      text,
      undefined,
      rewind,
      attachments,
      locale,
    );
    // 后台排空驱动 execute；chunk 已双写 TurnStreamHub。
    const drained = (async () => {
      const reader = stream.getReader();
      try {
        while (true) {
          const { done } = await reader.read();
          if (done) break;
        }
      } catch {
        /* 排空失败不回抛 */
      } finally {
        try {
          reader.releaseLock();
        } catch {
          /* ignore */
        }
      }
    })();

    const deadline = Date.now() + 3_000;
    while (
      !chats.hasTurnStream(visit.userId, visit.agentId) &&
      Date.now() < deadline &&
      !cancel.signal.aborted
    ) {
      if (!chats.busy(visit.userId, visit.agentId, visit.kind)) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const outStream = createUIMessageStream({
      execute: async ({ writer }) => {
        if (!chats.hasTurnStream(visit.userId, visit.agentId)) return;
        await new Promise<void>((resolve, reject) => {
          const { unsubscribe, closed } = chats.subscribeTurnStream(
            visit.userId,
            visit.agentId,
            (chunk: UIMessageChunk) => {
              try {
                writer.write(chunk);
              } catch (error) {
                unsubscribe();
                reject(error);
              }
            },
          );
          if (closed) {
            resolve();
            return;
          }
          const onAbort = () => {
            unsubscribe();
            reject(cancel.signal.reason ?? new Error("aborted"));
          };
          if (cancel.signal.aborted) {
            onAbort();
            return;
          }
          cancel.signal.addEventListener("abort", onAbort, { once: true });
          const timer = setInterval(() => {
            if (!chats.isTurnStreamOpen(visit.userId, visit.agentId)) {
              clearInterval(timer);
              cancel.signal.removeEventListener("abort", onAbort);
              unsubscribe();
              resolve();
            }
          }, 50);
        });
      },
    });
    try {
      await pipeUIMessageStreamToResponse({ response: res, stream: outStream });
    } finally {
      await drained;
    }
  } catch (error) {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (error instanceof AttachmentError) {
      sendNodeJson(res, error.status, { error: error.message });
      return;
    }
    if (error instanceof ConfigError) {
      sendNodeJson(res, 503, { error: error.message });
      return;
    }
    if (error instanceof FollowUpQueueFull) {
      sendNodeJson(res, 409, { error: "队列已满", code: "follow_up_queue_full" });
      return;
    }
    // 客户端断开导致的 abort：管道已拆，回合仍可能在跑。
    if (cancel.signal.aborted && res.headersSent) {
      res.end();
      return;
    }
    const message = error instanceof Error && error.message ? error.message : "对话失败";
    sendNodeJson(res, error instanceof ChatBusy ? 409 : 500, { error: message });
  } finally {
    socket?.off("close", onClientGone);
    res.off("close", onClientGone);
  }
}

/** 队列条目序列化：对外一律 snake_case。 */
export function serializeFollowUp(item: FollowUpItem): {
  id: string;
  text: string;
  created_at: number;
} {
  return { id: item.id, text: item.text, created_at: item.createdAt };
}

/** 兼容自定义 `{ text }` 与 AI SDK transport 的 `{ messages }`；允许仅附件。 */
export function promptText(body: Record<string, unknown>): string {
  if (typeof body.text === "string") {
    const text = body.text.trim();
    if (text || hasAttachmentPayload(body)) return text;
    throw new LocalError("请求无效", 400);
  }
  if (!Array.isArray(body.messages)) {
    if (hasAttachmentPayload(body)) return "";
    throw new LocalError("请求无效", 400);
  }
  for (let index = body.messages.length - 1; index >= 0; index -= 1) {
    const message = body.messages[index];
    if (!message || typeof message !== "object") continue;
    const record = message as { role?: unknown; parts?: unknown };
    if (record.role !== "user" || !Array.isArray(record.parts)) continue;
    const text = record.parts
      .map((part) =>
        part && typeof part === "object" && (part as { type?: unknown }).type === "text"
          ? String((part as { text?: unknown }).text ?? "")
          : "",
      )
      .join("")
      .trim();
    if (text || hasAttachmentPayload(body)) return text;
  }
  if (hasAttachmentPayload(body)) return "";
  throw new LocalError("请求无效", 400);
}

function hasAttachmentPayload(body: Record<string, unknown>): boolean {
  const raw = body.attachments ?? body.images;
  return Array.isArray(raw) && raw.length > 0;
}

/** 编辑旧消息重发：带回退目标（Pi entry id 或当前分支 user 下标）。 */
export function promptRewind(body: Record<string, unknown>): PromptRewind | undefined {
  const messageId =
    typeof body.rewind_message_id === "string" && body.rewind_message_id.trim()
      ? body.rewind_message_id.trim()
      : undefined;
  const ordinalRaw = body.user_turn_ordinal;
  const userTurnOrdinal =
    typeof ordinalRaw === "number" && Number.isInteger(ordinalRaw) && ordinalRaw >= 0
      ? ordinalRaw
      : undefined;
  if (!messageId && userTurnOrdinal === undefined) return undefined;
  return { messageId, userTurnOrdinal };
}
