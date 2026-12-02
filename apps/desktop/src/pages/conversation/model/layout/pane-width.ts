export const SIDEBAR_DEFAULT_WIDTH = 256;
export const SIDEBAR_MIN_WIDTH = 192;
/** 折叠为头像轨时的固定宽（略疏的头像 + 红点）。 */
export const SIDEBAR_RAIL_WIDTH = 72;
export const WORKSPACE_DEFAULT_WIDTH = 320;
export const WORKSPACE_MIN_WIDTH = 224;
/** 对话主列最小宽度，避免消息区被右侧栏拖到无法阅读。 */
export const THREAD_MIN_WIDTH = 320;

const SIDEBAR_KEY = "agentup.conversation.sidebarWidth";
const SIDEBAR_COLLAPSED_KEY = "agentup.conversation.sidebarCollapsed";
const WORKSPACE_KEY = "agentup.conversation.workspaceWidth";
/** 互动列相对对话行的占比；拖拽松手写入，重开 / 改窗宽按此还原。 */
const WORKSPACE_RATIO_KEY = "agentup.conversation.workspaceRatio";

export function clampPaneWidth(width: number, min: number, max: number): number {
  if (!Number.isFinite(width)) return min;
  return Math.min(max, Math.max(min, Math.round(width)));
}

export function maxSidebarWidth(containerWidth: number): number {
  return Math.max(SIDEBAR_MIN_WIDTH, Math.floor(containerWidth * 0.45));
}

export function maxWorkspaceWidth(containerWidth: number): number {
  const byRatio = Math.floor(containerWidth * 0.55);
  const leaveForThread = containerWidth - THREAD_MIN_WIDTH;
  return Math.max(0, Math.min(byRatio, leaveForThread));
}

/** 按容器夹紧工作空间宽度；空间不足时优先保住对话区 min。 */
export function clampWorkspaceWidth(width: number, containerWidth: number): number {
  const max = maxWorkspaceWidth(containerWidth);
  const min = Math.min(WORKSPACE_MIN_WIDTH, max);
  return clampPaneWidth(width, min, max);
}

export function loadSidebarWidth(): number {
  return loadWidth(SIDEBAR_KEY, SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH);
}

export function loadWorkspaceWidth(): number {
  return loadWidth(WORKSPACE_KEY, WORKSPACE_DEFAULT_WIDTH, WORKSPACE_MIN_WIDTH);
}

/** 读互动列占比；无键 / 坏值 → null（回落像素宽）。 */
export function loadWorkspaceRatio(): number | null {
  try {
    const raw = localStorage.getItem(WORKSPACE_RATIO_KEY);
    if (!raw) return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0 || value > 1) return null;
    return value;
  } catch {
    return null;
  }
}

/**
 * 按当前对话行宽还原互动列宽：优先占比，否则旧像素键，再否则默认。
 * 关栏再开、窗口变宽变窄都走这里，保证记住的是空间占比。
 */
export function resolveWorkspaceWidth(containerWidth: number): number {
  const ratio = loadWorkspaceRatio();
  if (ratio != null) {
    return clampWorkspaceWidth(ratio * containerWidth, containerWidth);
  }
  return clampWorkspaceWidth(loadWorkspaceWidth(), containerWidth);
}

export function loadSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberSidebarCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch {
    /* 无 DOM / 隐私模式 */
  }
}

export function rememberSidebarWidth(width: number): void {
  try {
    localStorage.setItem(SIDEBAR_KEY, String(width));
  } catch {
    /* 无 DOM / 隐私模式 */
  }
}

export function rememberWorkspaceWidth(width: number): void {
  try {
    localStorage.setItem(WORKSPACE_KEY, String(width));
  } catch {
    /* 无 DOM / 隐私模式 */
  }
}

/** 拖拽松手：同时记像素（冷启动）与占比（重开 / 改窗宽）。 */
export function rememberWorkspaceLayout(width: number, containerWidth: number): void {
  rememberWorkspaceWidth(width);
  if (!(containerWidth > 0) || !Number.isFinite(width)) return;
  const ratio = width / containerWidth;
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) return;
  try {
    localStorage.setItem(WORKSPACE_RATIO_KEY, String(ratio));
  } catch {
    /* 无 DOM / 隐私模式 */
  }
}

function loadWidth(key: string, fallback: number, min: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value)) return fallback;
    return clampPaneWidth(value, min, Number.POSITIVE_INFINITY);
  } catch {
    return fallback;
  }
}
