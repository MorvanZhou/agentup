import { computed, ref, type Ref } from "vue";

import {
  clearSpaceFullView,
  createSpaceFullViewState,
  exitSpaceFullViewForResize,
  toggleSpaceFullView,
  type SpaceFullViewState,
} from "../model/layout/space-full-view";

/**
 * 互动列占满对话行：状态挂在单聊 / 群聊线程实例上（切会话清掉；不写 localStorage）。
 */
export function useSpaceFullView(options: {
  width: Ref<number>;
  bodyEl: Ref<HTMLElement | null>;
}) {
  const state = ref<SpaceFullViewState>(createSpaceFullViewState());
  const fullView = computed(() => state.value.full);

  function toggleFullView(): void {
    const { next, restoreWidth } = toggleSpaceFullView(state.value, options.width.value);
    state.value = next;
    if (restoreWidth != null) {
      options.width.value = restoreWidth;
    }
  }

  function clearFullView(): void {
    state.value = clearSpaceFullView(state.value);
  }

  /** 若在 full：先退到对话行全宽，再交给现有拖拽逻辑。 */
  function prepareResizeFromFull(): void {
    if (!state.value.full) return;
    const visual = options.bodyEl.value?.clientWidth ?? options.width.value;
    const { next, startWidth } = exitSpaceFullViewForResize(state.value, visual);
    state.value = next;
    options.width.value = startWidth;
  }

  return { fullView, toggleFullView, clearFullView, prepareResizeFromFull };
}
