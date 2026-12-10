/**
 * API/Pi 喂模型视图：历史 tool_result 里的 inline 截图只保留最近 N 张。
 * 只改可喂 context 的拷贝，不碰 session 账本 / UI 气泡投影。
 */

/** 喂模型时保留的最近含图 tool_result 条数。 */
export const KEEP_LATEST_FEED_IMAGES = 2;

export const OMITTED_OLDER_SCREENSHOT_NOTE =
  "[Earlier screenshot omitted from model context]";

const IMAGE_BLOCK_TYPES = new Set(["image", "image_url", "input_image"]);

type ContentBlock = Record<string, unknown>;

type MessageLike = {
  role?: string;
  content?: unknown;
  [key: string]: unknown;
};

function isImageBlock(block: unknown): boolean {
  if (!block || typeof block !== "object" || Array.isArray(block)) return false;
  const type = (block as ContentBlock).type;
  return typeof type === "string" && IMAGE_BLOCK_TYPES.has(type);
}

function contentHasImage(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  return content.some(isImageBlock);
}

/** 顶层 toolResult，或 user 消息里嵌套的 tool_result 块。 */
function isImageBearingToolResult(message: unknown): boolean {
  if (!message || typeof message !== "object" || Array.isArray(message)) return false;
  const row = message as MessageLike;
  if (row.role === "toolResult" && contentHasImage(row.content)) return true;
  if (row.role === "user" && Array.isArray(row.content)) {
    return row.content.some(
      (part) =>
        part &&
        typeof part === "object" &&
        !Array.isArray(part) &&
        (part as ContentBlock).type === "tool_result" &&
        contentHasImage((part as ContentBlock).content),
    );
  }
  return false;
}

function stripImagesFromBlocks(blocks: unknown[]): unknown[] {
  const out: unknown[] = [];
  let omitted = false;
  for (const block of blocks) {
    if (isImageBlock(block)) {
      omitted = true;
      continue;
    }
    out.push(block);
  }
  if (omitted) {
    out.push({ type: "text", text: OMITTED_OLDER_SCREENSHOT_NOTE });
  }
  return out;
}

function stripImagesFromMessage(message: MessageLike): MessageLike {
  if (message.role === "toolResult" && Array.isArray(message.content)) {
    return { ...message, content: stripImagesFromBlocks(message.content) };
  }
  if (message.role === "user" && Array.isArray(message.content)) {
    let changed = false;
    const content = message.content.map((part) => {
      if (
        !part ||
        typeof part !== "object" ||
        Array.isArray(part) ||
        (part as ContentBlock).type !== "tool_result"
      ) {
        return part;
      }
      const nested = (part as ContentBlock).content;
      if (!Array.isArray(nested) || !contentHasImage(nested)) return part;
      changed = true;
      return { ...(part as ContentBlock), content: stripImagesFromBlocks(nested) };
    });
    return changed ? { ...message, content } : message;
  }
  return message;
}

/**
 * 从末往前保留最近 `keepLatest` 条含图 tool_result；更早的图块换成短说明，文本/AX 保留。
 * 无需裁剪时返回原 `messages` 引用；否则返回新数组（被改消息深拷贝 content）。
 */
export function pruneFeedToolResultImages(
  messages: unknown[] | undefined | null,
  keepLatest: number = KEEP_LATEST_FEED_IMAGES,
): unknown[] {
  if (!Array.isArray(messages) || messages.length === 0) {
    return Array.isArray(messages) ? messages : [];
  }
  const keep = Math.max(0, Math.floor(keepLatest));

  const imageIndexes: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    if (isImageBearingToolResult(messages[i])) imageIndexes.push(i);
  }
  if (imageIndexes.length <= keep) return messages;

  const drop = new Set(imageIndexes.slice(0, imageIndexes.length - keep));
  return messages.map((message, index) => {
    if (!drop.has(index) || !message || typeof message !== "object" || Array.isArray(message)) {
      return message;
    }
    return stripImagesFromMessage(message as MessageLike);
  });
}
