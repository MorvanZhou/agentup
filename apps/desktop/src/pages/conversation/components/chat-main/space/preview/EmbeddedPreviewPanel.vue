<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  XIcon,
} from "@lucide/vue";

import { showToast } from "../../../../../../shared/model/ui/toast";
import { t } from "../../../../../../shared/model/ui/ui-locale";
import { useGuestBrowserSurface } from "../../../../composables/useGuestBrowserSurface";
import type { AgentUpPreviewRecipe } from "../../../../model/message/message-preview";
import {
  normalizePreviewAddress,
} from "../../../../model/message/preview-nav-history";

const props = defineProps<{
  recipe: AgentUpPreviewRecipe | null;
  open: boolean;
  busy?: boolean;
  /** 与 SpaceTab 对齐的 guest WebContentsView id */
  guestId: string;
  active: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();

const guestIdRef = computed(() => props.guestId);
const activeRef = computed(() => props.open && props.active && Boolean(props.recipe));
const initialUrlRef = computed(() => props.recipe?.preview_url);

const {
  setSurfaceEl,
  state,
  navigate,
  goBack,
  goForward,
  reload,
  destroy,
} = useGuestBrowserSurface({
  guestId: guestIdRef,
  active: activeRef,
  initialUrl: initialUrlRef,
  role: "preview",
});

const addressDraft = ref(props.recipe?.preview_url || "");

// recipe URL 由 useGuestBrowserSurface.initialUrl 驱动导航，此处只同步地址栏草稿
watch(
  () => props.recipe?.preview_url,
  (url) => {
    if (url) addressDraft.value = url;
  },
  { immediate: true },
);

watch(
  () => state.value?.url,
  (url) => {
    if (url && url !== "about:blank") addressDraft.value = url;
  },
);

const canGoBack = computed(() => Boolean(state.value?.canGoBack));
const canGoForward = computed(() => Boolean(state.value?.canGoForward));
const panelBusy = computed(() => Boolean(props.busy || state.value?.loading));

function onClose(): void {
  void destroy();
  emit("close");
}

async function openInSystemBrowser(url: string): Promise<void> {
  const open = window.agentUp?.openExternal;
  if (!open) {
    showToast(t("msgPreviewOpenExternalFailed"), "error");
    return;
  }
  try {
    await open(url);
    showToast(t("msgPreviewOpenedExternal"), "success");
  } catch {
    showToast(t("msgPreviewOpenExternalFailed"), "error");
  }
}

async function onAddressSubmit(): Promise<void> {
  const next = normalizePreviewAddress(addressDraft.value);
  if (!next) {
    addressDraft.value = state.value?.url || props.recipe?.preview_url || "";
    return;
  }
  try {
    await navigate(next);
  } catch {
    showToast(t("spaceBrowserNavigateFailed"), "error");
  }
}

function onAddressKeydown(event: KeyboardEvent): void {
  if (event.key !== "Enter") return;
  event.preventDefault();
  void onAddressSubmit();
}
</script>

<template>
  <!-- 结果预览：WebContentsView 叠内容区；关 Tab 时 destroy guest -->
  <aside
    v-if="open && recipe"
    class="flex h-full min-h-0 w-full flex-col border-l border-rule/70 bg-background"
    :aria-label="t('msgPreviewPanel')"
  >
    <header
      class="flex min-h-10 shrink-0 items-center gap-1.5 border-b border-rule/60 bg-paper px-2 select-none"
    >
      <div class="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/30 disabled:pointer-events-none disabled:opacity-40"
          :aria-label="t('msgPreviewBack')"
          :disabled="panelBusy || !canGoBack"
          @click="void goBack()"
        >
          <ArrowLeftIcon class="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/30 disabled:pointer-events-none disabled:opacity-40"
          :aria-label="t('msgPreviewForward')"
          :disabled="panelBusy || !canGoForward"
          @click="void goForward()"
        >
          <ArrowRightIcon class="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/30 disabled:opacity-40"
          :aria-label="t('msgPreviewReload')"
          :disabled="panelBusy"
          @click="void reload()"
        >
          <RefreshCwIcon class="size-3.5" aria-hidden="true" />
        </button>
      </div>
      <div class="flex min-h-7 min-w-0 flex-1 items-center gap-1 rounded-full bg-muted px-3">
        <input
          v-model="addressDraft"
          type="text"
          spellcheck="false"
          autocomplete="off"
          class="app-no-drag min-w-0 flex-1 bg-transparent font-mono text-[11px] leading-none text-foreground outline-none placeholder:text-muted-foreground"
          :aria-label="t('msgPreviewAddress')"
          :disabled="panelBusy"
          @keydown="onAddressKeydown"
        />
        <button
          type="button"
          class="inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-paper hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/30 disabled:opacity-40"
          :aria-label="t('msgPreviewOpenExternal')"
          :disabled="panelBusy"
          @click="void openInSystemBrowser(addressDraft)"
        >
          <ExternalLinkIcon class="size-3" aria-hidden="true" />
        </button>
      </div>
      <button
        type="button"
        class="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/30 disabled:opacity-40"
        :aria-label="t('msgPreviewClose')"
        :disabled="panelBusy"
        @click="onClose"
      >
        <XIcon class="size-3.5" aria-hidden="true" />
      </button>
    </header>
    <div
      class="min-h-0 w-full flex-1 bg-white"
      :ref="(el) => setSurfaceEl(el as HTMLElement | null)"
    />
  </aside>
</template>
