import { listDiskSyncedAgents } from "../../../local/agents/disk-synced.js";
import {
  PERSONAL_ASSISTANT_ID,
  readPersonalAssistantProfile,
} from "../../../local/assistant/personal-assistant.js";
import { listLocalAgents } from "../../../local/agents/local-agent.js";
import { withoutDismissedPresetLocals } from "../../../local/agents/preset-local-agents.js";
import { readState } from "../../../local/user/state.js";
import {
  resolveRemoteAgentAvatar,
  resolveRemoteGroupFaces,
  resolveRemoteUserAvatar,
} from "../visit-avatar.js";
import { remoteGroupPreview } from "../visit-preview.js";
import { rankRemoteVisits, remoteGroupActivityAt } from "../visit-rank.js";
import { remoteUnreadStateKey } from "./constants.js";
import type { RemoteConsoleRelayDeps } from "./types.js";

/** 列出本机一对一 + 群会话，供 list_visits / visit_list_delta。 */
export function listRemoteVisits(
  deps: RemoteConsoleRelayDeps,
): Array<Record<string, unknown>> {
  const { userDataRoot, userId, chats, askUser, approvals, shellHang } = deps;
  const state = (() => {
    try {
      return readState(userDataRoot, userId);
    } catch {
      return {
        previews: {} as Record<string, string>,
        lastActiveAt: {} as Record<string, number>,
        unread: {} as Record<string, number>,
      };
    }
  })();
  // 待答 HITL：approval > ask_user > shell_hang（副文案优先级）
  type HitlKind = "ask_user" | "approval" | "shell_hang";
  const hitlByAgent = new Map<string, HitlKind>();
  const preferHitl = (agentId: string, kind: HitlKind): void => {
    const prev = hitlByAgent.get(agentId);
    if (!prev || kind === "approval" || (kind === "ask_user" && prev === "shell_hang")) {
      hitlByAgent.set(agentId, kind);
    }
  };
  // 群 HITL 只点亮群行，不点一对一（对齐 Desktop）
  for (const req of askUser.listPending(userId)) {
    if (!req.groupId) preferHitl(req.agentId, "ask_user");
  }
  for (const req of approvals.listPending(userId)) {
    if (!req.groupId) preferHitl(req.agentId, "approval");
  }
  for (const req of shellHang.listPending(userId)) {
    if (!req.groupId) preferHitl(req.agentId, "shell_hang");
  }

  type VisitRow = {
    visit_id: string;
    agent_id: string;
    title: string;
    kind: string;
    busy: boolean;
    last_active_at: number;
    awaiting_hitl: boolean;
    unread: number;
    /** 有待办时附带，供 /app 列表副文案 */
    hitl_kind?: HitlKind;
    /** 名片岗位；一对一顶栏副标题，群无此字段 */
    role?: string;
    /** 侧栏末条截取；私聊来自 state.previews，群来自 lines */
    preview?: string;
    avatar_url?: string;
    faces?: Array<{ agent_id: string; avatar_url?: string }>;
    user_avatar_url?: string;
  };

  const withHitl = (
    agentId: string,
    base: Omit<VisitRow, "awaiting_hitl" | "hitl_kind">,
  ): VisitRow => {
    const hitlKind = hitlByAgent.get(agentId);
    return {
      ...base,
      awaiting_hitl: Boolean(hitlKind),
      ...(hitlKind ? { hitl_kind: hitlKind } : {}),
    };
  };
  const out: VisitRow[] = [];
  const agentPreview = (id: string): string | undefined => {
    const text = state.previews[id];
    return text ? text : undefined;
  };
  try {
    const profile = readPersonalAssistantProfile(userDataRoot, userId);
    // 头像统一走 resolveRemoteAgentAvatar：大图 data URL 会撑爆 Gateway 帧
    const avatar = resolveRemoteAgentAvatar(userDataRoot, userId, PERSONAL_ASSISTANT_ID);
    const preview = agentPreview(PERSONAL_ASSISTANT_ID);
    const role = profile.role?.trim();
    out.push(
      withHitl(PERSONAL_ASSISTANT_ID, {
        visit_id: PERSONAL_ASSISTANT_ID,
        agent_id: PERSONAL_ASSISTANT_ID,
        title: profile.name || "Personal assistant",
        kind: "personal",
        busy: chats.busy(userId, PERSONAL_ASSISTANT_ID, "personal"),
        last_active_at: state.lastActiveAt[PERSONAL_ASSISTANT_ID] ?? 0,
        unread: state.unread[PERSONAL_ASSISTANT_ID] ?? 0,
        ...(role ? { role } : {}),
        ...(preview ? { preview } : {}),
        ...(avatar ? { avatar_url: avatar } : {}),
      }),
    );
  } catch {
    /* 无私人助理配置时仍可列其它 Agent */
  }
  for (const agent of listDiskSyncedAgents(userDataRoot, userId)) {
    const avatar = resolveRemoteAgentAvatar(userDataRoot, userId, agent.agentId);
    const preview = agentPreview(agent.agentId);
    const role = agent.role?.trim();
    out.push(
      withHitl(agent.agentId, {
        visit_id: agent.agentId,
        agent_id: agent.agentId,
        // 与 Desktop 侧栏一致：备注优先，否则名片 name（instance 字段，不猜 SYSTEM）
        title: agent.remark || agent.name,
        kind: "recruited",
        busy: chats.busy(userId, agent.agentId, "recruited"),
        last_active_at: state.lastActiveAt[agent.agentId] ?? 0,
        unread: state.unread[agent.agentId] ?? 0,
        ...(role ? { role } : {}),
        ...(preview ? { preview } : {}),
        ...(avatar ? { avatar_url: avatar } : {}),
      }),
    );
  }
  // 本机 Agent 与招募 Agent 同属一对一会话，远程操控要能切过去
  for (const agent of withoutDismissedPresetLocals(
    userDataRoot,
    userId,
    listLocalAgents(userDataRoot, userId),
  )) {
    // loc-* 出厂图常 400KB+ PNG；禁止直接塞 agent.avatarUrl data URL
    const avatar = resolveRemoteAgentAvatar(userDataRoot, userId, agent.agentId);
    const preview = agentPreview(agent.agentId);
    const role = agent.role?.trim();
    out.push(
      withHitl(agent.agentId, {
        visit_id: agent.agentId,
        agent_id: agent.agentId,
        title: agent.name,
        kind: "local",
        busy: chats.busy(userId, agent.agentId, "local"),
        last_active_at: state.lastActiveAt[agent.agentId] ?? 0,
        unread: state.unread[agent.agentId] ?? 0,
        ...(role ? { role } : {}),
        ...(preview ? { preview } : {}),
        ...(avatar ? { avatar_url: avatar } : {}),
      }),
    );
  }
  // 群：规格要求 /app 可见该机全部 Agent 与群
  const groupTurns = deps.groupTurns;
  if (groupTurns) {
    const hitlByGroup = new Map<string, HitlKind>();
    const preferGroupHitl = (groupId: string, kind: HitlKind): void => {
      const prev = hitlByGroup.get(groupId);
      if (!prev || kind === "approval" || (kind === "ask_user" && prev === "shell_hang")) {
        hitlByGroup.set(groupId, kind);
      }
    };
    for (const req of askUser.listPending(userId)) {
      if (req.groupId) preferGroupHitl(req.groupId, "ask_user");
    }
    for (const req of approvals.listPending(userId)) {
      if (req.groupId) preferGroupHitl(req.groupId, "approval");
    }
    for (const req of shellHang.listPending(userId)) {
      if (req.groupId) preferGroupHitl(req.groupId, "shell_hang");
    }
    const userAvatar = resolveRemoteUserAvatar(userDataRoot, userId);
    for (const room of groupTurns.list(userId)) {
      const unreadKey = remoteUnreadStateKey(room.id, "group");
      const faces = resolveRemoteGroupFaces(userDataRoot, userId, room.members);
      const fallback =
        state.lastActiveAt[unreadKey] ?? state.lastActiveAt[room.id] ?? 0;
      const preview = remoteGroupPreview(room.lines);
      const hitlKind = hitlByGroup.get(room.id);
      // 群活跃时间跟 Desktop 一样看最后可见消息，不跟私聊混排
      out.push({
        visit_id: room.id,
        agent_id: room.id,
        title: room.title || room.id,
        kind: "group",
        // 与 Desktop groupIsWorking 对齐：只看 phase，避免 holderSpeaking 脏位把 /app 卡在 working
        busy: room.phase === "holding" || room.phase === "task",
        last_active_at: remoteGroupActivityAt(room.lines, fallback),
        awaiting_hitl: Boolean(hitlKind),
        unread: state.unread[unreadKey] ?? 0,
        ...(hitlKind ? { hitl_kind: hitlKind } : {}),
        ...(preview ? { preview } : {}),
        faces,
        ...(userAvatar ? { user_avatar_url: userAvatar } : {}),
      });
    }
  }
  return rankRemoteVisits(out);
}
