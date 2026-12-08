import { onBeforeUnmount, ref, type Ref } from "vue";

import {
  SIDEBAR_MIN_WIDTH,
  WORKSPACE_MIN_WIDTH,
  clampPaneWidth,
  clampWorkspaceWidth,
  isSpaceOverlayLayout,
  loadSidebarCollapsed,
  loadSidebarWidth,
  loadWorkspaceRatio,
  loadWorkspaceWidth,
  maxSidebarWidth,
  maxWorkspaceWidth,
  rememberSidebarCollapsed,
  rememberSidebarWidth,
  rememberWorkspaceLayout,
  resolveWorkspaceWidth,
} from "../model/layout/pane-width";

type Edge = "from-left" | "from-right";

const sidebarWidth = ref(loadSidebarWidth());
const sidebarCollapsed = ref(loadSidebarCollapsed());
const workspaceWidth = ref(loadWorkspaceWidth());

/** 会话列表宽度；页面级共用。 */
export function useSidebarPaneWidth() {
  const pane = usePaneWidth({
    width: sidebarWidth,
    min: SIDEBAR_MIN_WIDTH,
    maxFor: maxSidebarWidth,
    // 列表仍按像素记；第二参忽略
    persist: (width) => rememberSidebarWidth(width),
  });
  function setCollapsed(next: boolean): void {
    sidebarCollapsed.value = next;
    rememberSidebarCollapsed(next);
  }
  function toggleCollapsed(): void {
    setCollapsed(!sidebarCollapsed.value);
  }
  return {
    ...pane,
    collapsed: sidebarCollapsed,
    setCollapsed,
    toggleCollapsed,
  };
}

/** 互动列宽度；各常驻线程共用；松手记占比，打开时按容器还原。 */
export function useWorkspacePaneWidth() {
  const pane = usePaneWidth({
    width: workspaceWidth,
    min: WORKSPACE_MIN_WIDTH,
    maxFor: (containerWidth) =>
      maxWorkspaceWidth(containerWidth, {
        overlay: isSpaceOverlayLayout(window.innerWidth),
      }),
    persist: rememberWorkspaceLayout,
  });
  /**
   * 打开 / 改窗宽：并排按占比/像素夹紧；叠层由壳 CSS 拉满，勿用 THREAD_MIN 改记忆宽。
   * 拖拽中不改（避免 ResizeObserver 用旧占比抢宽）。
   */
  function fitToContainer(containerWidth: number): void {
    if (pane.dragging.value) return;
    // 窄窗叠层：宽度跟容器走（壳 w-full），保留并排记忆供回到 ≥730
    if (isSpaceOverlayLayout(window.innerWidth)) return;
    if (loadWorkspaceRatio() != null) {
      workspaceWidth.value = resolveWorkspaceWidth(containerWidth);
      return;
    }
    workspaceWidth.value = clampWorkspaceWidth(workspaceWidth.value, containerWidth);
  }
  return { ...pane, fitToContainer };
}

/** 拖拽分隔条调整面板宽度；松手后写入 localStorage。 */
function usePaneWidth(options: {
  width: Ref<number>;
  min: number;
  maxFor: (containerWidth: number) => number;
  persist: (width: number, containerWidth: number) => void;
}) {
  const dragging = ref(false);
  let edge: Edge = "from-left";
  let container: HTMLElement | null = null;

  function onPointerMove(event: PointerEvent): void {
    if (!dragging.value || !container) return;
    const box = container.getBoundingClientRect();
    const next =
      edge === "from-left" ? event.clientX - box.left : box.right - event.clientX;
    const max = options.maxFor(box.width);
    // max 可能小于声明 min（例如要给对话区留 THREAD_MIN）；以可落区间为准。
    const min = Math.min(options.min, max);
    options.width.value = clampPaneWidth(next, min, max);
  }

  function stopDrag(): void {
    if (!dragging.value) return;
    const host = container;
    const width = options.width.value;
    const containerWidth = host?.getBoundingClientRect().width ?? 0;
    dragging.value = false;
    container = null;
    // 拖拽结束：恢复 iframe 指针（预览区否则会吞 pointerup）
    document.body.classList.remove(
      "select-none",
      "cursor-col-resize",
      "agentup-pane-dragging",
    );
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", stopDrag);
    window.removeEventListener("pointercancel", stopDrag);
    options.persist(width, containerWidth);
  }

  function startResize(event: PointerEvent, host: HTMLElement, dragEdge: Edge): void {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging.value = true;
    edge = dragEdge;
    container = host;
    document.body.classList.add(
      "select-none",
      "cursor-col-resize",
      "agentup-pane-dragging",
    );
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", stopDrag);
    window.addEventListener("pointercancel", stopDrag);
    onPointerMove(event);
  }

  onBeforeUnmount(stopDrag);

  return { width: options.width, startResize, dragging };
}
