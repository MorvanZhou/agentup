<script setup lang="ts">
import {
  ClockIcon,
  CompassIcon,
  FolderIcon,
  GlobeIcon,
  Maximize2Icon,
  Minimize2Icon,
  PanelRightCloseIcon,
  PlusIcon,
  XIcon,
} from "@lucide/vue";
import { computed, type Component } from "vue";

import { t } from "../../../../../shared/model/ui/ui-locale";
import {
  spaceTabDisplayLabel,
  type SpaceKind,
  type SpaceTab,
} from "../../../model/space/space-kinds";

const props = defineProps<{
  tabs: SpaceTab[];
  activeTabId: string | null;
  pickerOpen?: boolean;
  /** 互动列是否已占满对话行 */
  fullView?: boolean;
}>();

const emit = defineEmits<{
  select: [id: string];
  close: [id: string];
  add: [];
  "toggle-full-view": [];
  "close-space": [];
}>();

const kindIcon: Record<SpaceKind, Component> = {
  workspace: FolderIcon,
  preview: GlobeIcon,
  routines: ClockIcon,
  browser: CompassIcon,
};

function kindLabel(kind: SpaceKind): string {
  if (kind === "workspace") return t("spaceKindWorkspace");
  if (kind === "preview") return t("spaceKindPreview");
  if (kind === "browser") return t("spaceKindBrowser");
  return t("spaceKindRoutines");
}

/** browser/preview 优先页面 title，否则种类名 */
function tabLabel(tab: SpaceTab): string {
  return spaceTabDisplayLabel(tab, kindLabel);
}

const showCloseSpace = computed(() => props.tabs.length > 0 || props.pickerOpen);
</script>

<template>
  <!-- 互动列顶栏：Tab 后紧贴「+」；关列固定右上角 -->
  <header class="flex h-12 shrink-0 items-center gap-1 border-b border-rule bg-paper px-2">
    <nav
      class="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
      :aria-label="t('spaceTabs')"
    >
      <button
        v-for="tab in tabs"
        :key="tab.id"
        type="button"
        class="group flex max-w-[9rem] shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium outline-none transition duration-200 focus-visible:ring-2 focus-visible:ring-accent/40"
        :class="
          tab.id === activeTabId && !pickerOpen
            ? 'bg-muted text-foreground'
            : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground'
        "
        @click="emit('select', tab.id)"
      >
        <component :is="kindIcon[tab.kind]" class="size-3.5 shrink-0" aria-hidden="true" />
        <span class="min-w-0 truncate" :title="tabLabel(tab)">{{ tabLabel(tab) }}</span>
        <span
          role="button"
          tabindex="0"
          class="grid size-5 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 transition duration-200 hover:bg-paper-deep hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
          :aria-label="t('spaceCloseTab')"
          @click.stop="emit('close', tab.id)"
          @keydown.enter.stop="emit('close', tab.id)"
        >
          <XIcon class="size-3" aria-hidden="true" />
        </span>
      </button>
      <!-- 紧贴最右侧 Tab，符合「在页签旁新建」心智 -->
      <button
        type="button"
        class="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground outline-none transition duration-200 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/40"
        :class="pickerOpen ? 'bg-muted text-foreground' : undefined"
        :aria-label="t('spaceNewTab')"
        :aria-pressed="Boolean(pickerOpen)"
        @click="emit('add')"
      >
        <PlusIcon class="size-4" aria-hidden="true" />
      </button>
    </nav>
    <!-- 占满 / 还原：在关列左侧；显隐与关列同条件 -->
    <button
      v-if="showCloseSpace"
      type="button"
      class="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground outline-none transition duration-200 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/40"
      :class="fullView ? 'bg-muted text-foreground' : undefined"
      :aria-label="fullView ? t('spaceExitFullView') : t('spaceFullView')"
      :aria-pressed="Boolean(fullView)"
      @click="emit('toggle-full-view')"
    >
      <Minimize2Icon v-if="fullView" class="size-4" aria-hidden="true" />
      <Maximize2Icon v-else class="size-4" aria-hidden="true" />
    </button>
    <!-- 关互动列：固定在 space header 右上角 -->
    <button
      v-if="showCloseSpace"
      type="button"
      class="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground outline-none transition duration-200 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/40"
      :aria-label="t('spaceClose')"
      @click="emit('close-space')"
    >
      <PanelRightCloseIcon class="size-4" aria-hidden="true" />
    </button>
  </header>
</template>
