/**
 * 远程 list_visits 头像：优先本机缓存的小 data URL（不过期），
 * 超限则省略由 Web 回落首字；无本机图时才回退 COS/https（可能已过期）。
 */

import {
  PERSONAL_ASSISTANT_ID,
  readPersonalAssistantProfile,
} from "../../local/assistant/personal-assistant.js";
import {
  isLocalAgentId,
  readLocalAgentCard,
} from "../../local/agents/local-agent.js";
import {
  readCachedAvatarDataUrl,
  readCachedSourceUrl,
  readCachedUserAvatarDataUrl,
} from "../../local/agents/cached-avatar.js";

/** 允许塞进帧的 data URL 上限（约 36KB 二进制） */
export const REMOTE_AVATAR_DATA_URL_MAX_CHARS = 48_000;

/** 超限则丢弃，避免 list_visits 整包被 Gateway ReadLimit 掐掉 */
export function clampRemoteAvatarDataUrl(url: string | undefined): string | undefined {
  const trimmed = url?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > REMOTE_AVATAR_DATA_URL_MAX_CHARS) return undefined;
  return trimmed;
}

/** http(s) 头像链（COS 预签名等）；非链则 undefined */
export function remoteHttpAvatarUrl(url: string | undefined): string | undefined {
  const trimmed = url?.trim();
  if (!trimmed) return undefined;
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  // 异常超长预签名仍截断保护
  if (trimmed.length > 2_000) return undefined;
  return trimmed;
}

/**
 * 远程优先：小 data URL（本机缓存，不过期）→ COS/https 回退 → 省略。
 * 大图（loc-* 出厂 PNG）走 clamp 丢弃，勿撑爆帧。
 */
export function resolveRemoteAvatarRef(
  dataUrl: string | undefined,
  sourceUrl: string | undefined,
): string | undefined {
  return clampRemoteAvatarDataUrl(dataUrl) ?? remoteHttpAvatarUrl(sourceUrl);
}

/** 单 Agent（含私人助理）头像；无则 undefined，由 Web 回落首字或出厂图。 */
export function resolveRemoteAgentAvatar(
  userDataRoot: string,
  userId: string,
  agentId: string,
): string | undefined {
  const id = agentId.trim();
  if (!id) return undefined;
  if (id === PERSONAL_ASSISTANT_ID) {
    try {
      // 私人助理多为本机图，无 COS；小图可 data URL，大图省略
      return clampRemoteAvatarDataUrl(
        readPersonalAssistantProfile(userDataRoot, userId).avatarUrl,
      );
    } catch {
      return undefined;
    }
  }
  if (isLocalAgentId(id)) {
    try {
      return clampRemoteAvatarDataUrl(
        readLocalAgentCard(userDataRoot, userId, id).avatarUrl,
      );
    } catch {
      return undefined;
    }
  }
  // 招募 Agent：小 webp 用本机 data URL；仅无缓存时才回退可能过期的 source.url
  return resolveRemoteAvatarRef(
    readCachedAvatarDataUrl(userDataRoot, userId, id),
    readCachedSourceUrl(userDataRoot, userId, id),
  );
}

/** 当前用户本机缓存头像；群拼脸首位用。 */
export function resolveRemoteUserAvatar(
  userDataRoot: string,
  userId: string,
): string | undefined {
  return resolveRemoteAvatarRef(
    readCachedUserAvatarDataUrl(userDataRoot, userId),
    readCachedSourceUrl(userDataRoot, userId, { kind: "user" }),
  );
}

export type RemoteVisitFace = {
  agent_id: string;
  avatar_url?: string;
};

/** 群成员头像格；最多 4 个，与 Desktop GroupAvatar 一致。 */
export function resolveRemoteGroupFaces(
  userDataRoot: string,
  userId: string,
  members: ReadonlyArray<{ agentId: string }>,
): RemoteVisitFace[] {
  return members.slice(0, 4).map((member) => {
    const avatar = resolveRemoteAgentAvatar(userDataRoot, userId, member.agentId);
    return {
      agent_id: member.agentId,
      ...(avatar ? { avatar_url: avatar } : {}),
    };
  });
}
