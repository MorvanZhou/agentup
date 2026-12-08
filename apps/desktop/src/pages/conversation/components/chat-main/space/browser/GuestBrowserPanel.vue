<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
} from "@lucide/vue";

import { showToast } from "../../../../../../shared/model/ui/toast";
import { t } from "../../../../../../shared/model/ui/ui-locale";
import { useGuestBrowserSurface } from "../../../../composables/useGuestBrowserSurface";
import { resolveBrowserOmniboxInput } from "../../../../model/space/browser-omnibox";
import { isAgentBrowserGuestId } from "../../../../model/space/space-kinds";

const props = defineProps<{
  /** 主进程 WebContentsView id（人工 browser-* 与 Agent agent-*）。 */
  guestId: string;
  active: boolean;
  initialUrl?: string;
  /** 单聊 agentId；群用 groupId——人工 Tab 挂上后 Agent list 才看得见 */
  browserScope?: string;
}>();

const guestIdRef = computed(() => props.guestId);
const activeRef = computed(() => props.active);
const initialUrlRef = computed(() => props.initialUrl);
const scopeRef = computed(() => props.browserScope);
// Agent 系 guest 传 agent，人工 browser-* 传 human——勿一律 human 靠旁路进池
const guestRole = computed(() => (isAgentBrowserGuestId(props.guestId) ? "agent" : "human"));

const {
  setSurfaceEl,
  state,
  navigate,
  goBack,
  goForward,
  reload,
} = useGuestBrowserSurface({
  guestId: guestIdRef,
  active: activeRef,
  initialUrl: initialUrlRef,
  scope: scopeRef,
  role: guestRole,
});

const addressDraft = ref(props.initialUrl || "about:blank");

watch(
  () => state.value?.url,
  (url) => {
    if (url) addressDraft.value = url;
  },
);

const canGoBack = computed(() => Boolean(state.value?.canGoBack));
const canGoForward = computed(() => Boolean(state.value?.canGoForward));
const busy = computed(() => Boolean(state.value?.loading));

async function openInSystemBrowser(url: string): Promise<void> {
  const open = window.agentUp?.openExternal;
  if (!open) {
    showToast(t("msgPreviewOpenExternalFailed"), "error");
    return;
  }
  try {
    await open(url);
  } catch {
    showToast(t("msgPreviewOpenExternalFailed"), "error");
  }
}

async function onAddressSubmit(): Promise<void> {
  // 与 picker 同一套：网址直访，搜索词进 Bing
  const next = resolveBrowserOmniboxInput(addressDraft.value);
  if (!next) {
    addressDraft.value = state.value?.url || "about:blank";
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
  <!-- 内嵌浏览器：顶栏自绘，内容区空占位给 WebContentsView -->
  <aside
    class="flex h-full min-h-0 w-full flex-col bg-background"
    :aria-label="t('spaceKindBrowser')"
  >
    <header
      class="flex min-h-10 shrink-0 items-center gap-1.5 border-b border-rule/60 bg-paper px-2 select-none"
    >
      <div class="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/30 disabled:pointer-events-none disabled:opacity-40"
          :aria-label="t('msgPreviewBack')"
          :disabled="busy || !canGoBack"
          @click="void goBack()"
        >
          <ArrowLeftIcon class="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/30 disabled:pointer-events-none disabled:opacity-40"
          :aria-label="t('msgPreviewForward')"
          :disabled="busy || !canGoForward"
          @click="void goForward()"
        >
          <ArrowRightIcon class="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/30 disabled:opacity-40"
          :aria-label="t('msgPreviewReload')"
          :disabled="busy"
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
          :disabled="busy"
          @keydown="onAddressKeydown"
        />
        <button
          type="button"
          class="inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-paper hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/30 disabled:opacity-40"
          :aria-label="t('msgPreviewOpenExternal')"
          :disabled="busy"
          @click="void openInSystemBrowser(addressDraft)"
        >
          <ExternalLinkIcon class="size-3" aria-hidden="true" />
        </button>
      </div>
    </header>
    <!-- 真正页面由主进程 WebContentsView 叠在此矩形上 -->
    <div
      class="min-h-0 w-full flex-1 bg-white"
      :ref="(el) => setSurfaceEl(el as HTMLElement | null)"
    />
  </aside>
</template>
