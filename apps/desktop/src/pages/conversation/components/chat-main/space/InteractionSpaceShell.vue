<script setup lang="ts">
import { t } from "../../../../../shared/model/ui/ui-locale";
import type { SpaceKind, SpaceTab } from "../../../model/space/space-kinds";
import NewSpaceTabPicker from "./NewSpaceTabPicker.vue";
import SpaceTabBar from "./SpaceTabBar.vue";
import SpaceResizeHandle from "./SpaceResizeHandle.vue";
import { SPACE_SHELL_CLASS, SPACE_SHELL_FULL_CLASS } from "./space-shell";

defineProps<{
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
  "overlay-click": [];
}>();
</script>

<template>
  <!-- 窄屏遮罩：点空白关互动列；full 时聊天已藏，不必再挡 -->
  <button
    v-if="!fullView"
    type="button"
    class="absolute inset-0 z-10 bg-black/40 min-[730px]:hidden"
    :aria-label="t('spaceClose')"
    @click="emit('overlay-click')"
  />
  <!-- 互动列壳：Tab 条 + 内容；宽屏并排，窄屏叠层；full 吃满对话行 -->
  <div
    :class="[SPACE_SHELL_CLASS, fullView ? SPACE_SHELL_FULL_CLASS : undefined]"
    :style="fullView ? undefined : { width: `${width}px` }"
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
        <NewSpaceTabPicker v-if="pickerOpen" @pick="emit('pick', $event)" />
        <slot v-else />
      </div>
    </aside>
  </div>
</template>
