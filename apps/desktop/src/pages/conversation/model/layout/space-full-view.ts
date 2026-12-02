/**
 * 互动列「占满对话行」开关：仅当次、不写 localStorage。
 * 进 full 只记进前宽度；点还原用该宽度；拖拽退出则从当前视觉全宽起拖。
 */

export type SpaceFullViewState = {
  full: boolean;
  /** 进 full 前的互动列宽；非 full 时为 null */
  widthBefore: number | null;
};

export function createSpaceFullViewState(): SpaceFullViewState {
  return { full: false, widthBefore: null };
}

/** 点 full / 还原：进 full 记宽；出 full 交回应恢复的宽 */
export function toggleSpaceFullView(
  state: SpaceFullViewState,
  currentWidth: number,
): { next: SpaceFullViewState; restoreWidth: number | null } {
  if (state.full) {
    return {
      next: { full: false, widthBefore: null },
      restoreWidth: state.widthBefore,
    };
  }
  return {
    next: { full: true, widthBefore: currentWidth },
    restoreWidth: null,
  };
}

/** 关列 / 切会话：丢掉 full，不改持久化宽 */
export function clearSpaceFullView(_state: SpaceFullViewState): SpaceFullViewState {
  return { full: false, widthBefore: null };
}

/**
 * 拖拽退出 full：视觉上从对话行全宽开始缩，丢弃进 full 前宽度
 *（松手后走现有 rememberWorkspaceLayout）。
 */
export function exitSpaceFullViewForResize(
  _state: SpaceFullViewState,
  visualWidth: number,
): { next: SpaceFullViewState; startWidth: number } {
  return {
    next: { full: false, widthBefore: null },
    startWidth: visualWidth,
  };
}
