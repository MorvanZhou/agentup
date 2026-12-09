<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import { ClockIcon, FolderIcon, SearchIcon, type LucideIcon } from "@lucide/vue";

import { t } from "../../../../../shared/model/ui/ui-locale";
import { resolveBrowserOmniboxInput } from "../../../model/space/browser-omnibox";
import {
  SPACE_PICKER_KINDS,
  type SpacePickerKind,
} from "../../../model/space/space-picker-choices";
import type { SpaceKind } from "../../../model/space/space-kinds";

const emit = defineEmits<{
  pick: [kind: SpaceKind];
  /** omnibox 解析后的绝对 URL（直访或 Bing） */
  "open-browser": [url: string];
}>();

/** 快捷磁贴只留工作区 / 日常；浏览器走上方 omnibox。 */
const cardKinds = SPACE_PICKER_KINDS.filter((kind) => kind !== "browser");

const meta: {
  [K in Exclude<SpacePickerKind, "browser">]: {
    icon: LucideIcon;
    titleKey: string;
  };
} = {
  workspace: {
    icon: FolderIcon,
    titleKey: "spaceKindWorkspace",
  },
  routines: {
    icon: ClockIcon,
    titleKey: "spaceKindRoutines",
  },
};

const choices = cardKinds.map((kind) => ({ kind, ...meta[kind] }));

const omnibox = ref("");
const omniboxInputEl = ref<HTMLInputElement | null>(null);

// 打开选择页即聚焦，贴近空白页体验
onMounted(() => {
  void nextTick(() => omniboxInputEl.value?.focus());
});

function onOmniboxSubmit(): void {
  const url = resolveBrowserOmniboxInput(omnibox.value);
  if (!url) {
    void nextTick(() => omniboxInputEl.value?.focus());
    return;
  }
  emit("open-browser", url);
}

function onOmniboxKeydown(event: KeyboardEvent): void {
  if (event.key !== "Enter") return;
  event.preventDefault();
  onOmniboxSubmit();
}
</script>

<template>
  <!-- 新建互动 Tab：Cursor 式空白页——顶栏 omnibox + Open 快捷磁贴 -->
  <!-- @container：互动列可窄到 ~224px，须按栏宽而非视口断点排磁贴 -->
  <div
    class="@container flex h-full min-h-0 flex-col items-stretch justify-center overflow-y-auto bg-paper px-4 py-8 text-foreground @[24rem]:px-6"
  >
    <div class="mx-auto flex w-full max-w-2xl flex-col gap-6 @[24rem]:gap-8">
      <!-- 大圆角搜索/网址栏 -->
      <label class="sr-only" for="space-picker-omnibox">{{ t("spacePickOmniboxPlaceholder") }}</label>
      <div
        class="flex items-center gap-3 rounded-full bg-muted px-4 py-3 ring-1 ring-transparent transition duration-150 focus-within:ring-foreground/25"
      >
        <SearchIcon class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          id="space-picker-omnibox"
          ref="omniboxInputEl"
          v-model="omnibox"
          type="text"
          enterkeyhint="go"
          autocomplete="off"
          spellcheck="false"
          class="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          :placeholder="t('spacePickOmniboxPlaceholder')"
          @keydown="onOmniboxKeydown"
        />
      </div>

      <!-- Open：工作区 / 日常任务快捷入口 -->
      <div class="flex flex-col gap-3">
        <div class="flex items-center justify-between px-0.5">
          <h2 class="text-sm font-medium text-muted-foreground">{{ t("spacePickOpenSection") }}</h2>
        </div>
        <!-- 极窄单列；≥18rem 两列铺满。min-w-0 避免栅格 min-content 把磁贴撑出叠盖 -->
        <div class="grid grid-cols-1 gap-2 @[18rem]:grid-cols-2 @[18rem]:gap-3">
          <button
            v-for="item in choices"
            :key="item.kind"
            type="button"
            class="flex min-h-14 min-w-0 flex-row items-center gap-3 overflow-hidden rounded-2xl bg-muted px-4 text-left outline-none transition duration-150 hover:brightness-95 focus-visible:ring-2 focus-visible:ring-foreground/25 @[18rem]:min-h-[5.25rem] @[18rem]:flex-col @[18rem]:items-start @[18rem]:justify-center @[18rem]:gap-2 dark:hover:brightness-110"
            @click="emit('pick', item.kind)"
          >
            <component
              :is="item.icon"
              class="size-4 shrink-0 text-foreground"
              aria-hidden="true"
            />
            <span class="min-w-0 truncate text-sm font-medium text-foreground">{{ t(item.titleKey) }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
