/**
 * 远程 list_visits 副标题：对齐 Desktop 侧栏 preview。
 * 私聊读 state.previews；群聊取最后一条可见发言。
 */

import type { UIMessage } from "ai";

import { clipPreview } from "../../local/user/state.js";
import type { GroupLine } from "../../session/group/index.js";
import { remoteMessageText } from "./message-text.js";

/** 群侧栏副文案：最后一条非 tool 行（与 Desktop groupSidebarPreview 同形）。 */
export function remoteGroupPreview(lines: readonly GroupLine[] | undefined): string {
  const visible = (lines ?? []).filter((line) => line.role !== "tool");
  const last = visible[visible.length - 1];
  if (!last) return "";
  return clipPreview(groupLinePreviewText(last));
}

function groupLinePreviewText(line: GroupLine): string {
  if (line.role === "delegation") {
    return (line.userSummary || line.summary || line.brief || line.authorName || line.text).trim();
  }
  return line.text.trim();
}

/** 私聊：历史末条有正文的消息，优先总结段（remoteMessageText）。 */
export function lastRemoteHistoryPreview(messages: readonly UIMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    const text = remoteMessageText(message);
    if (text) return clipPreview(text);
  }
  return "";
}
