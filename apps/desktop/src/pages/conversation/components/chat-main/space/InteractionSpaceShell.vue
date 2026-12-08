<script setup lang="ts">
import { computed } from "vue";

import { t } from "../../../../../shared/model/ui/ui-locale";
import { useSpaceOverlayLayout } from "../../../composables/useSpaceOverlayLayout";
import type { SpaceKind, SpaceTab } from "../../../model/space/space-kinds";
import NewSpaceTabPicker from "./NewSpaceTabPicker.vue";
import SpaceTabBar from "./SpaceTabBar.vue";
import SpaceResizeHandle from "./SpaceResizeHandle.vue";
import { SPACE_SHELL_CLASS, SPACE_SHELL_FULL_CLASS } from "./space-shell";

const props = defineProps<{
  tabs: SpaceTab[];
  activeTabId: string | null;
  pickerOpen: boolean;
  width: number;
  startResize: (event: PointerEvent) => void;
  /** 占满对话行：壳拉满；宽由 class 管，不再钉像素 */
  fullView?: boolean;
}>();

const emit = defineEmits<{
  select: [id: string];
  close: [id: string];
  add: [];
  "toggle-full-view": [];
  "close-space": [];
  pick: [kind: SpaceKind];
  /** picker omnibox → 开 browser Tab 并带种子 URL */
  "open-browser": [url: string];
  "overlay-click": [];
}>();

const { overlay: overlayLayout } = useSpaceOverlayLayout();
// full / 窄窗叠层：跟容器自适应，不钉并排记忆像素
const fillContainer = computed(() => Boolean(props.fullView || overlayLayout.value));
</script>

<template>
  <!-- 窄屏遮罩：点空白关互动列；full / 叠层拉满时聊天已挡，仍可点 Tab 关 -->
  <button
    v-if="!fillContainer"
    type="button"
    class="absolute inset-0 z-10 bg-black/40 min-[730px]:hidden"
    :aria-label="t('spaceClose')"
    @click="emit('overlay-click')"
  />
  <!-- 互动列壳：并排钉宽；窄窗 / full 拉满对话行 -->
  <div
    :class="[SPACE_SHELL_CLASS, fillContainer ? SPACE_SHELL_FULL_CLASS : undefined]"
    :style="fillContainer ? undefined : { width: `${width}px` }"
  >
    <SpaceResizeHandle :start-resize="startResize" />
    <aside class="flex h-full min-h-0 w-full flex-col border-l border-rule bg-paper text-foreground shadow-lg min-[730px]:shadow-none">
      <SpaceTabBar
        :tabs="tabs"
        :active-tab-id="activeTabId"
        :picker-open="pickerOpen"
        :full-view="fullView"
        @select="emit('select', $event)"
        @close="emit('close', $event)"
        @add="emit('add')"
        @toggle-full-view="emit('toggle-full-view')"
        @close-space="emit('close-space')"
      />
      <div class="relative min-h-0 flex-1 overflow-hidden">
        <NewSpaceTabPicker
          v-if="pickerOpen"
          @pick="emit('pick', $event)"
          @open-browser="emit('open-browser', $event)"
        />
        <slot v-else />
      </div>
    </aside>
  </div>
</template>
