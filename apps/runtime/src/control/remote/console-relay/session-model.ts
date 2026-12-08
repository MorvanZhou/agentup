import path from "node:path";

import { ConfigError } from "../../../config/load.js";
import { requireEnabledModelRef } from "../../../config/provider/index.js";
import { normalizeLocale } from "../../../i18n/index.js";
import { sessionModelBody } from "../../../local/serialize.js";
import {
  modelModeFromBody,
  modelModeWire,
} from "../../../session/model/assignment.js";
import { notifySessionModelChanged } from "../../../session/model/notify.js";
import {
  peekVisitModelRef,
  setVisitSessionModel,
} from "../../../session/model/session-model.js";
import { resolveRemoteAgentAvatar } from "../visit-avatar.js";
import type { RemoteConsoleRelayDeps } from "./types.js";
import { isGroupVisit, visitKind, visitPaths } from "./visit.js";

/** 与 Desktop GET session/model 同形；群用房间统一模型覆盖 current。 */
export function getRemoteSessionModel(
  deps: RemoteConsoleRelayDeps,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const agentId = String(params.agent_id ?? params.visit_id ?? "").trim();
  if (!agentId) throw new Error("agent_id required");
  const locale = normalizeLocale(String(params.lang ?? ""));
  const kind = String(params.kind ?? "").trim();
  if (kind === "group" || isGroupVisit(deps.groupTurns, deps.userId, agentId)) {
    return groupSessionModelBody(deps, agentId, locale);
  }
  const { cwd, sessionDir } = visitPaths(deps.userDataRoot, deps.userId, agentId);
  try {
    return sessionModelBody(deps.userDataRoot, cwd, sessionDir, locale);
  } catch (error) {
    if (error instanceof ConfigError) throw new Error(error.message);
    throw error;
  }
}

/**
 * 写入本机会话 sidecar / 群统一模型；校验须已启用。
 * 群 + member_agent_id：改该成员一对一模型（单配），不改房间统一模型。
 */
export function setRemoteSessionModel(
  deps: RemoteConsoleRelayDeps,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const agentId = String(params.agent_id ?? params.visit_id ?? "").trim();
  if (!agentId) throw new Error("agent_id required");
  const templateId = String(params.template_id ?? "").trim();
  const modelId = String(params.model_id ?? "").trim();
  if (!templateId || !modelId) throw new Error("template_id and model_id required");
  const connectionRaw = String(params.connection_id ?? "").trim();
  const locale = normalizeLocale(String(params.lang ?? ""));
  const kind = String(params.kind ?? "").trim();
  const memberAgentId = String(params.member_agent_id ?? "").trim();
  let ref;
  try {
    ref = requireEnabledModelRef(deps.userDataRoot, {
      templateId,
      modelId,
      ...(connectionRaw ? { connectionId: connectionRaw } : {}),
    });
  } catch (error) {
    if (error instanceof ConfigError) throw new Error(error.message);
    throw error;
  }
  const isGroup =
    kind === "group" || isGroupVisit(deps.groupTurns, deps.userId, agentId);
  if (isGroup && memberAgentId) {
    writeAgentSessionModel(deps, memberAgentId, ref);
    notifySessionModelChanged({
      userId: deps.userId,
      visitId: agentId,
      kind: "group",
      memberAgentId,
    });
    return groupSessionModelBody(deps, agentId, locale);
  }
  if (isGroup) {
    const groupTurns = deps.groupTurns;
    if (!groupTurns) throw new Error("groups unavailable");
    groupTurns.setModel(deps.userId, agentId, ref);
    notifySessionModelChanged({
      userId: deps.userId,
      visitId: agentId,
      kind: "group",
    });
    return groupSessionModelBody(deps, agentId, locale);
  }
  writeAgentSessionModel(deps, agentId, ref);
  notifySessionModelChanged({
    userId: deps.userId,
    visitId: agentId,
    kind: visitKind(agentId) ?? "recruited",
  });
  const { cwd, sessionDir } = visitPaths(deps.userDataRoot, deps.userId, agentId);
  return sessionModelBody(deps.userDataRoot, cwd, sessionDir, locale);
}

/** 群分配方式：unified / per_agent；切回统一且房间无模型时抄开口者一对一。 */
export function setRemoteGroupModelMode(
  deps: RemoteConsoleRelayDeps,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const groupId = String(params.agent_id ?? params.visit_id ?? "").trim();
  if (!groupId) throw new Error("agent_id required");
  if (
    !(
      String(params.kind ?? "").trim() === "group" ||
      isGroupVisit(deps.groupTurns, deps.userId, groupId)
    )
  ) {
    throw new Error("set_group_model_mode requires a group visit");
  }
  const mode = modelModeFromBody(params.mode);
  if (!mode) throw new Error("invalid model mode");
  const groupTurns = deps.groupTurns;
  if (!groupTurns) throw new Error("groups unavailable");
  const locale = normalizeLocale(String(params.lang ?? ""));
  groupTurns.setModelMode(deps.userId, groupId, mode);
  if (mode === "unified") {
    const room = groupTurns.get(deps.userId, groupId);
    if (!room.model) {
      const speakerId =
        (room.holderId ?? "").trim() ||
        (room.defaultHolderId ?? "").trim() ||
        room.members[0]?.agentId ||
        "";
      if (speakerId) {
        try {
          const { sessionDir } = visitPaths(deps.userDataRoot, deps.userId, speakerId);
          const peek = peekVisitModelRef(deps.userDataRoot, sessionDir);
          if (peek) {
            const ref = requireEnabledModelRef(deps.userDataRoot, peek);
            groupTurns.setModel(deps.userId, groupId, ref);
          }
        } catch {
          /* 开口者无可用模型时仍只改 mode */
        }
      }
    }
  }
  notifySessionModelChanged({
    userId: deps.userId,
    visitId: groupId,
    kind: "group",
  });
  return groupSessionModelBody(deps, groupId, locale);
}

function writeAgentSessionModel(
  deps: RemoteConsoleRelayDeps,
  agentId: string,
  ref: { templateId: string; modelId: string; connectionId?: string },
): void {
  const { cwd, sessionDir } = visitPaths(deps.userDataRoot, deps.userId, agentId);
  try {
    setVisitSessionModel(deps.userDataRoot, cwd, sessionDir, ref);
  } catch (error) {
    if (error instanceof ConfigError) throw new Error(error.message);
    throw error;
  }
  deps.chats.invalidate?.(deps.userId, agentId, visitKind(agentId));
}

function groupSessionModelBody(
  deps: RemoteConsoleRelayDeps,
  groupId: string,
  locale: ReturnType<typeof normalizeLocale>,
): Record<string, unknown> {
  const groupTurns = deps.groupTurns;
  if (!groupTurns) throw new Error("groups unavailable");
  const room = groupTurns.get(deps.userId, groupId);
  // models 列表与 cwd 无关；空 sessions 路径只用来拿 enabled 候选
  const body = sessionModelBody(
    deps.userDataRoot,
    path.join(deps.userDataRoot, "users", deps.userId),
    path.join(deps.userDataRoot, "users", deps.userId, ".remote-group-model-probe"),
    locale,
  );
  const models = Array.isArray(body.models) ? body.models : [];
  const current = room.model
    ? {
        template_id: room.model.templateId,
        model_id: room.model.modelId,
        connection_id: room.model.templateId,
      }
    : null;
  const members = room.members.map((member) => {
    const avatar = resolveRemoteAgentAvatar(
      deps.userDataRoot,
      deps.userId,
      member.agentId,
    );
    let memberCurrent: Record<string, unknown> | null = null;
    try {
      const { sessionDir } = visitPaths(deps.userDataRoot, deps.userId, member.agentId);
      const peek = peekVisitModelRef(deps.userDataRoot, sessionDir);
      if (peek) {
        const hit = models.find(
          (row) =>
            row &&
            typeof row === "object" &&
            (row as { template_id?: string }).template_id === peek.templateId &&
            (row as { model_id?: string }).model_id === peek.modelId,
        ) as { name?: string; vendor_label?: string; connection_id?: string } | undefined;
        memberCurrent = {
          template_id: peek.templateId,
          model_id: peek.modelId,
          connection_id: peek.connectionId ?? peek.templateId,
          name: hit?.name ?? peek.modelId,
          ...(hit?.vendor_label ? { vendor_label: hit.vendor_label } : {}),
        };
      }
    } catch {
      /* 成员无 visit 时仍列名 */
    }
    return {
      agent_id: member.agentId,
      name: member.name || member.agentId,
      ...(avatar ? { avatar_url: avatar } : {}),
      current: memberCurrent,
    };
  });
  return {
    ...body,
    current,
    model_mode: modelModeWire(room.modelMode),
    follow_up: false,
    members,
    scope: "group",
  };
}
