<script setup lang="ts">
import { ChevronDownIcon, ClockIcon } from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";

import {
  resolveMenuPlacement,
  type MenuPlacement,
} from "../model/ui/menu-placement";
import {
  formatTimeValue,
  HOUR_VALUES,
  MINUTE_VALUES,
  parseTimeValue,
  pad2,
  scrollSelectedTimeOption,
} from "../model/ui/time-value";

const props = withDefaults(
  defineProps<{
    modelValue: string;
    label: string;
    /** 时列头；由调用方传入 i18n */
    hourLabel: string;
    /** 分列头；由调用方传入 i18n */
    minuteLabel: string;
    disabled?: boolean;
    /** 外层已有标签时隐藏组件内可见 label，仍保留无障碍名 */
    hideLabel?: boolean;
  }>(),
  {
    hideLabel: false,
  },
);

const emit = defineEmits<{ "update:modelValue": [value: string] }>();

const open = ref(false);
const rootRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);
const menuRef = ref<HTMLElement | null>(null);
const hourListRef = ref<HTMLElement | null>(null);
const minuteListRef = ref<HTMLElement | null>(null);
const labelId = useId();
const menuLayout = ref<MenuPlacement>({ placement: "below", maxHeightPx: 240 });
/** Teleport 到 body 后的视口定位，避开父级 overflow 裁切 */
const menuFixedStyle = ref<Record<string, string> | null>(null);

const parts = computed(() => parseTimeValue(props.modelValue));
const display = computed(() => formatTimeValue(parts.value.hour, parts.value.minute));

const menuShellClass =
  "fixed z-50 flex w-[13.5rem] overflow-hidden rounded-xl border border-rule bg-paper shadow-lg";

function refreshMenuLayout(trigger: HTMLElement | null): void {
  if (!trigger) {
    menuLayout.value = { placement: "below", maxHeightPx: 240 };
    menuFixedStyle.value = null;
    return;
  }
  const rect = trigger.getBoundingClientRect();
  menuLayout.value = resolveMenuPlacement({
    triggerTop: rect.top,
    triggerBottom: rect.bottom,
    viewportHeight: window.innerHeight,
    preferredMaxHeight: 240,
  });
  const maxHeight = Math.max(160, menuLayout.value.maxHeightPx);
  const gap = 4;
  const base = {
    left: `${rect.left}px`,
    width: `${Math.max(rect.width, 13.5 * 16)}px`,
    maxHeight: `${maxHeight}px`,
  };
  menuFixedStyle.value =
    menuLayout.value.placement === "above"
      ? { ...base, bottom: `${window.innerHeight - rect.top + gap}px` }
      : { ...base, top: `${rect.bottom + gap}px` };
}

/** 只滚时/分列表自身，避免 scrollIntoView 把编辑页顶栏顶出视口。 */
function scrollSelectedIntoView(): void {
  scrollSelectedTimeOption(hourListRef.value);
  scrollSelectedTimeOption(minuteListRef.value);
}

async function toggle(): Promise<void> {
  if (props.disabled) return;
  const next = !open.value;
  if (next) refreshMenuLayout(triggerRef.value);
  open.value = next;
  if (next) {
    await nextTick();
    scrollSelectedIntoView();
  }
}

function setHour(hour: number): void {
  emit("update:modelValue", formatTimeValue(hour, parts.value.minute));
}

function setMinute(minute: number): void {
  emit("update:modelValue", formatTimeValue(parts.value.hour, minute));
}

function onDocPointer(event: PointerEvent): void {
  if (!open.value) return;
  const target = event.target as Node;
  if (rootRef.value?.contains(target) || menuRef.value?.contains(target)) return;
  open.value = false;
}

function onViewportChange(): void {
  if (!open.value) return;
  refreshMenuLayout(triggerRef.value);
}

watch(open, (value) => {
  if (value) {
    document.addEventListener("pointerdown", onDocPointer, true);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
  } else {
    document.removeEventListener("pointerdown", onDocPointer, true);
    window.removeEventListener("resize", onViewportChange);
    window.removeEventListener("scroll", onViewportChange, true);
  }
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocPointer, true);
  window.removeEventListener("resize", onViewportChange);
  window.removeEventListener("scroll", onViewportChange, true);
});
</script>

<template>
  <!-- 与 AppSelect 同系：触发钮 + 视口内翻折菜单；时分双列避免原生 type=time 在 Electron 里样式分裂 -->
  <div ref="rootRef" class="min-w-0 text-sm font-medium text-foreground">
    <div class="grid min-w-0 gap-1.5">
      <span
        v-if="!hideLabel"
        :id="labelId"
        class="text-xs leading-4 text-muted-foreground"
      >{{ label }}</span>
      <div class="relative min-w-0">
        <button
          ref="triggerRef"
          type="button"
          data-testid="app-time-select-trigger"
          :disabled="disabled"
          :aria-expanded="open"
          :aria-haspopup="true"
          :aria-label="hideLabel ? label : undefined"
          :aria-labelledby="hideLabel ? undefined : labelId"
          class="flex min-h-9 w-full min-w-0 items-center gap-2.5 rounded-lg border border-rule bg-paper px-2.5 py-1.5 text-left text-sm font-normal text-foreground outline-none transition duration-200 hover:bg-background focus:border-accent focus:bg-background focus:ring-2 focus:ring-accent/15 disabled:cursor-not-allowed disabled:border-rule/50 disabled:bg-muted disabled:text-muted-foreground disabled:hover:bg-muted"
          @click="toggle"
        >
          <ClockIcon class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="min-w-0 flex-1 tabular-nums tracking-wide">{{ display }}</span>
          <ChevronDownIcon
            class="size-3.5 shrink-0 text-muted-foreground transition duration-200"
            :class="open && 'rotate-180'"
            aria-hidden="true"
          />
        </button>

        <!-- 时 / 分两列：Teleport 到 body，避免 overflow-x 父级裁切 -->
        <Teleport to="body">
          <div
            v-if="open && menuFixedStyle"
            ref="menuRef"
            class="flex"
            :class="menuShellClass"
            :style="menuFixedStyle"
            data-testid="app-time-select-menu"
            :data-placement="menuLayout.placement"
            role="group"
            :aria-label="label"
          >
            <div class="flex min-h-0 min-w-0 flex-1 flex-col border-r border-rule">
              <span
                class="shrink-0 border-b border-rule px-2 py-1.5 text-[10px] font-semibold tracking-wide text-muted-foreground"
              >
                {{ hourLabel }}
              </span>
              <ul
                ref="hourListRef"
                class="m-0 min-h-0 list-none flex-1 overflow-auto p-1"
                role="listbox"
                :aria-label="hourLabel"
              >
                <li v-for="hour in HOUR_VALUES" :key="`h-${hour}`" class="m-0 p-0">
                  <button
                    type="button"
                    role="option"
                    :aria-selected="hour === parts.hour"
                    class="flex w-full items-center justify-center rounded-md px-2 py-1.5 text-sm tabular-nums transition duration-150"
                    :class="
                      hour === parts.hour
                        ? 'bg-muted font-semibold text-foreground'
                        : 'text-foreground hover:bg-muted/70'
                    "
                    @click.stop="setHour(hour)"
                  >
                    {{ pad2(hour) }}
                  </button>
                </li>
              </ul>
            </div>
            <div class="flex min-h-0 min-w-0 flex-1 flex-col">
              <span
                class="shrink-0 border-b border-rule px-2 py-1.5 text-[10px] font-semibold tracking-wide text-muted-foreground"
              >
                {{ minuteLabel }}
              </span>
              <ul
                ref="minuteListRef"
                class="m-0 min-h-0 list-none flex-1 overflow-auto p-1"
                role="listbox"
                :aria-label="minuteLabel"
              >
                <li v-for="minute in MINUTE_VALUES" :key="`m-${minute}`" class="m-0 p-0">
                  <button
                    type="button"
                    role="option"
                    :aria-selected="minute === parts.minute"
                    class="flex w-full items-center justify-center rounded-md px-2 py-1.5 text-sm tabular-nums transition duration-150"
                    :class="
                      minute === parts.minute
                        ? 'bg-muted font-semibold text-foreground'
                        : 'text-foreground hover:bg-muted/70'
                    "
                    @click.stop="setMinute(minute)"
                  >
                    {{ pad2(minute) }}
                  </button>
                </li>
              </ul>
            </div>
          </div>
        </Teleport>
      </div>
    </div>
  </div>
</template>
