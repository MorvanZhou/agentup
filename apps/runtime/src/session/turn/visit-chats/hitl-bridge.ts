import type { DelegationService, DelegationStartedEvent } from "../../delegation/index.js";
import { isVisitOwnHitl, shouldBubbleNestedHitl } from "../../hitl/origin.js";
import { delegationHitlAttribution } from "../../hitl/surface.js";

type HitlRequest = {
  userId: string;
  agentId: string;
  origin?: "visit" | "delegation";
  parentAgentId?: string;
  groupId?: string;
};

/** visit 自身 HITL，或委托树嵌套冒泡。 */
export function buildAcceptsHitl(
  userId: string,
  agentId: string,
  delegation: DelegationService | undefined,
): (request: HitlRequest) => boolean {
  return (request) => {
    if (request.userId !== userId) return false;
    if (isVisitOwnHitl(request, agentId)) return true;
    if (!delegation) return false;
    return shouldBubbleNestedHitl(
      request,
      { userId, agentId },
      (uid, parent, child) => delegation.isNestedUnder(uid, parent, child),
    );
  };
}

export function buildDelegationLabel(
  delegation: DelegationService | undefined,
): (request: { origin?: string; taskId?: string }) => {
  askedByName?: string;
  taskLabel?: string;
} {
  return (request) => {
    if (request.origin !== "delegation" || !request.taskId || !delegation) return {};
    return delegationHitlAttribution(delegation.getTask(request.taskId));
  };
}

/** SDK / API 共用：本 visit 发出的委托 started 事件。 */
export function delegationStartedFor(
  delegation: DelegationService | undefined,
  userId: string,
  agentId: string,
):
  | {
      subscribe: (listener: (event: DelegationStartedEvent) => void) => () => void;
      accept: (event: DelegationStartedEvent) => boolean;
    }
  | undefined {
  if (!delegation) return undefined;
  return {
    subscribe: (listener) => delegation.subscribeStarted(listener),
    accept: (event) => event.userId === userId && event.fromAgentId === agentId,
  };
}
