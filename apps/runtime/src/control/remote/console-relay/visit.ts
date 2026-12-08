import path from "node:path";

import {
  PERSONAL_ASSISTANT_ID,
  personalAssistantVisit,
} from "../../../local/assistant/personal-assistant.js";
import {
  isLocalAgentId,
  localAgentVisit,
} from "../../../local/agents/local-agent.js";
import { Runtime, type Visit } from "../../../package/sync.js";
import type { GroupTurns } from "../../../session/group/index.js";

export function visitKind(agentId: string): Visit["kind"] {
  if (agentId === PERSONAL_ASSISTANT_ID) return "personal";
  if (isLocalAgentId(agentId)) return "local";
  return "recruited";
}

export function resolveVisit(
  userDataRoot: string,
  userId: string,
  agentId: string,
): Visit {
  const kind = visitKind(agentId);
  if (kind === "personal") return personalAssistantVisit(userDataRoot, userId);
  if (kind === "local") return localAgentVisit(userDataRoot, userId, agentId);
  const visit = Runtime.openDiskVisit(userDataRoot, userId, agentId);
  if (!visit) throw new Error("visit not found");
  return visit;
}

export function visitPaths(
  userDataRoot: string,
  userId: string,
  agentId: string,
): { cwd: string; sessionDir: string } {
  const visit = resolveVisit(userDataRoot, userId, agentId);
  return {
    cwd: path.join(visit.root, "cwd"),
    sessionDir: path.join(visit.root, "sessions"),
  };
}

export function isGroupVisit(
  groupTurns: GroupTurns | undefined,
  userId: string,
  visitId: string,
): boolean {
  if (!groupTurns) return false;
  try {
    return groupTurns.list(userId).some((room) => room.id === visitId);
  } catch {
    return false;
  }
}
