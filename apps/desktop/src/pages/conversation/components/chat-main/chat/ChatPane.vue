<script setup lang="ts">
import { ref, watch } from "vue";

defineProps<{
  /**
   * 互动列打开时，对话列盖在窄屏遮罩上面（z-30）。
   * 互动列壳须用更高 z（如 z-40），否则左缘拖宽条半幅会被本列盖住。
   */
  spaceOpen?: boolean;
  /** @deprecated 旧 prop 名，等同 spaceOpen */
  sideOpen?: boolean;
  /** 互动列占满对话行：藏对话列 DOM（仍挂载，会话状态保留） */
  spaceFullView?: boolean;
}>();

const emit = defineEmits<{
  row: [el: HTMLElement | null];
}>();

const rowEl = ref<HTMLElement | null>(null);
watch(rowEl, (el) => emit("row", el), { immediate: true });
</script>

<template>
  <!-- 对话列与互动列对等 chrome：顶栏只罩对话列，互动列自管 Tab -->
  <!-- 消息区 + Composer 同色 background；顶栏自带 bubble 白面 -->
  <div
    ref="rowEl"
    class="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-background text-foreground"
  >
    <!-- 对话列：header / banner / process / body / dock / composer；full 时 hidden 保挂载 -->
    <div
      class="relative flex min-h-0 min-w-80 min-w-0 flex-1 flex-col"
      :class="[
        (spaceOpen ?? sideOpen) ? 'z-30' : undefined,
        spaceFullView ? 'hidden' : undefined,
      ]"
    >
      <slot name="header" />
      <slot name="banner" />
      <slot name="process" />
      <div class="flex min-h-0 min-w-0 flex-1 flex-col">
        <slot name="body" />
      </div>
      <slot name="dock" />
      <slot name="composer" />
      <slot name="settings" />
      <slot name="resize" />
    </div>
    <!-- 互动列：业务空间 Tab 壳 -->
    <slot name="space" />
    <!-- 兼容旧 #side 插槽名 -->
    <slot name="side" />
  </div>
</template>
