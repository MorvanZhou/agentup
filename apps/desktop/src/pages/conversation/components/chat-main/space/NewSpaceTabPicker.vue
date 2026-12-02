<script setup lang="ts">
import { ClockIcon, CompassIcon, FolderIcon, type LucideIcon } from "@lucide/vue";

import { t } from "../../../../../shared/model/ui/ui-locale";
import {
  SPACE_PICKER_KINDS,
  type SpacePickerKind,
} from "../../../model/space/space-picker-choices";
import type { SpaceKind } from "../../../model/space/space-kinds";

const emit = defineEmits<{
  pick: [kind: SpaceKind];
}>();

const meta: {
  [K in SpacePickerKind]: { icon: LucideIcon; titleKey: string; bodyKey: string };
} = {
  workspace: {
    icon: FolderIcon,
    titleKey: "spaceKindWorkspace",
    bodyKey: "spacePickWorkspaceBody",
  },
  browser: {
    icon: CompassIcon,
    titleKey: "spaceKindBrowser",
    bodyKey: "spacePickBrowserBody",
  },
  routines: {
    icon: ClockIcon,
    titleKey: "spaceKindRoutines",
    bodyKey: "spacePickRoutinesBody",
  },
};

const choices = SPACE_PICKER_KINDS.map((kind) => ({ kind, ...meta[kind] }));
</script>

<template>
  <!-- 新建互动 Tab：不含结果预览（由 Agent recipe 自动开） -->
  <div
    class="flex h-full min-h-0 flex-col items-stretch justify-center overflow-y-auto bg-paper px-4 py-6 text-foreground"
  >
    <div class="mx-auto w-full max-w-md grid grid-cols-1 gap-2 sm:grid-cols-2">
      <button
        v-for="item in choices"
        :key="item.kind"
        type="button"
        class="flex flex-col items-start gap-2 rounded-xl border border-rule bg-bubble p-3.5 text-left outline-none transition duration-200 hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40"
        @click="emit('pick', item.kind)"
      >
        <span class="grid size-9 place-items-center rounded-lg bg-paper text-foreground">
          <component :is="item.icon" class="size-4" aria-hidden="true" />
        </span>
        <span class="text-sm font-semibold">{{ t(item.titleKey) }}</span>
        <span class="text-xs leading-snug text-muted-foreground">{{ t(item.bodyKey) }}</span>
      </button>
    </div>
  </div>
</template>
