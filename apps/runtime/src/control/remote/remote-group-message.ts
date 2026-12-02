/**
 * 群行 → /app 薄气泡：带发言人 id/名/头像，供 Web 画署名。
 * tool 行与 Desktop 一样不进对话流。
 */

import type { GroupLine, GroupMember } from "../../session/group/index.js";

export type RemoteGroupChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  author_id?: string;
  author_name?: string;
  avatar_url?: string;
};

export type RemoteGroupMessageContext = {
  members: ReadonlyArray<Pick<GroupMember, "agentId" | "name">>;
  /** agentId → data URL；user 行用 userAvatarUrl */
  resolveAvatar: (agentId: string) => string | undefined;
  userAvatarUrl?: string;
};

function memberName(
  members: ReadonlyArray<Pick<GroupMember, "agentId" | "name">>,
  agentId: string,
): string {
  const id = agentId.trim();
  if (!id) return "";
  return members.find((m) => m.agentId === id)?.name?.trim() || id;
}

/** 不可展示或无正文价值的行；null = 跳过 */
export function remoteGroupLineMessage(
  line: GroupLine,
  ctx: RemoteGroupMessageContext,
): RemoteGroupChatMessage | null {
  if (line.role === "tool") return null;

  const text = (line.userSummary || line.summary || line.text || "").trim() || "…";
  const authorId = (line.authorId || "").trim();

  if (line.role === "user") {
    return {
      id: line.id,
      role: "user",
      text,
      author_id: authorId || "user",
      // 名称由 Web 按界面语言回落「我」；有快照则带上
      ...(line.authorName?.trim() ? { author_name: line.authorName.trim() } : {}),
      ...(ctx.userAvatarUrl ? { avatar_url: ctx.userAvatarUrl } : {}),
    };
  }

  const name =
    line.authorName?.trim() ||
    (authorId ? memberName(ctx.members, authorId) : "") ||
    authorId;
  const avatar =
    authorId && authorId !== "system" && authorId !== "user"
      ? ctx.resolveAvatar(authorId)
      : undefined;

  return {
    id: line.id,
    role: "assistant",
    text,
    ...(authorId ? { author_id: authorId } : {}),
    ...(name ? { author_name: name } : {}),
    ...(avatar ? { avatar_url: avatar } : {}),
  };
}
