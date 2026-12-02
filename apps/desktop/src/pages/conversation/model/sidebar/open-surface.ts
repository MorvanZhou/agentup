import type { OpenSurface } from "../../../../shared/model/runtime/runtime";

export type { OpenSurface };

export type StartupSurfaceDecision =
  | { kind: "group"; id: string }
  | { kind: "agent"; id: string }
  | { kind: "default-group"; id: string }
  | { kind: "none" };

function hasId(ids: ReadonlyArray<string>, id: string): boolean {
  return ids.includes(id);
}

/**
 * 冷启动主区：先信仍有效的记忆表面；失效则回落侧栏首位群；再无则停在单聊 underlay。
 */
export function resolveStartupSurface(input: {
  remembered: OpenSurface | null | undefined;
  agentIds: ReadonlyArray<string>;
  groupIds: ReadonlyArray<string>;
  defaultGroupId: string | null;
}): StartupSurfaceDecision {
  const remembered = input.remembered;
  if (remembered?.kind === "group" && hasId(input.groupIds, remembered.id)) {
    return { kind: "group", id: remembered.id };
  }
  if (remembered?.kind === "agent" && hasId(input.agentIds, remembered.id)) {
    return { kind: "agent", id: remembered.id };
  }
  if (input.defaultGroupId && hasId(input.groupIds, input.defaultGroupId)) {
    return { kind: "default-group", id: input.defaultGroupId };
  }
  return { kind: "none" };
}

/**
 * refresh 时补选中 Agent：已选有效则不动；否则用记忆的 agent；再否则列表首位。
 * 记忆是群时只负责稍后开群，underlay 仍取首位。
 */
export function resolveStartupAgentId(input: {
  currentSelectedId: string;
  agentIds: ReadonlyArray<string>;
  remembered: OpenSurface | null | undefined;
}): string {
  if (input.currentSelectedId && hasId(input.agentIds, input.currentSelectedId)) {
    return input.currentSelectedId;
  }
  if (input.remembered?.kind === "agent" && hasId(input.agentIds, input.remembered.id)) {
    return input.remembered.id;
  }
  return input.agentIds[0] ?? "";
}
