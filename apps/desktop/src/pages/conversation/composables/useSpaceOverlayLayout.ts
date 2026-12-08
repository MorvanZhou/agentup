import { onBeforeUnmount, onMounted, ref } from "vue";

import {
  SPACE_SPLIT_MIN_VIEWPORT,
  isSpaceOverlayLayout,
} from "../model/layout/pane-width";

/**
 * 与互动列壳 Tailwind `min-[730px]` 同步：窄窗叠层时壳应拉满，不用钉像素宽。
 */
export function useSpaceOverlayLayout() {
  const overlay = ref(
    typeof window !== "undefined" ? isSpaceOverlayLayout(window.innerWidth) : false,
  );

  let mq: MediaQueryList | null = null;
  const sync = (): void => {
    overlay.value = mq ? mq.matches : isSpaceOverlayLayout(window.innerWidth);
  };

  onMounted(() => {
    mq = window.matchMedia(`(max-width: ${SPACE_SPLIT_MIN_VIEWPORT - 1}px)`);
    sync();
    mq.addEventListener("change", sync);
  });

  onBeforeUnmount(() => {
    mq?.removeEventListener("change", sync);
    mq = null;
  });

  return { overlay };
}
