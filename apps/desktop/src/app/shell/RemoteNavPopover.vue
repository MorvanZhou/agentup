<script setup lang="ts">
import { CopyIcon, RefreshCwIcon, SmartphoneIcon } from "@lucide/vue";
import {
  PopoverContent,
  PopoverPortal,
  PopoverRoot,
  PopoverTrigger,
} from "reka-ui";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import { useRemoteSettings } from "../../pages/settings/composables/useRemoteSettings";
import AppSwitch from "../../shared/components/AppSwitch.vue";
import { isGuestSession } from "../../shared/model/session/session";
import { t } from "../../shared/model/ui/ui-locale";

/** 与壳轨 Tailwind `min-[730px]` 对齐：窄屏浮层向下，宽屏向右。 */
const WIDE_NAV_MQ = "(min-width: 730px)";

const open = ref(false);
const wideNav = ref(
  typeof window !== "undefined" ? window.matchMedia(WIDE_NAV_MQ).matches : true,
);

const {
  session,
  presence,
  online,
  enabled,
  busy,
  linkBusy,
  qrSvg,
  beginBrowserLogin,
  onToggle,
  refreshLink,
  copyLink,
} = useRemoteSettings();

const popoverSide = computed(() => (wideNav.value ? "right" : "bottom"));

/** 左上角引导下一步动作，不写连接态名词。 */
const actionLabel = computed(() => {
  if (!enabled.value) return t("remoteNavActionEnable");
  if (online.value) return t("remoteNavActionScan");
  // 已开但尚未 online：连接中 / 重连
  if (presence.value.state === "connecting") {
    return presence.value.detail === "reconnecting"
      ? t("remoteStatusReconnecting")
      : t("remoteStatusConnecting");
  }
  if (presence.value.state === "error") {
    return presence.value.detail || t("remoteStatusError");
  }
  return t("remoteStatusConnecting");
});

let wideNavMq: MediaQueryList | null = null;

function syncWideNav(): void {
  wideNav.value = window.matchMedia(WIDE_NAV_MQ).matches;
}

onMounted(() => {
  wideNavMq = window.matchMedia(WIDE_NAV_MQ);
  syncWideNav();
  wideNavMq.addEventListener("change", syncWideNav);
});

onBeforeUnmount(() => {
  wideNavMq?.removeEventListener("change", syncWideNav);
  wideNavMq = null;
});
</script>

<template>
  <!-- 主导航：手机远程入口 + 旁侧小窗 -->
  <PopoverRoot v-model:open="open">
    <PopoverTrigger
      class="app-no-drag relative grid size-12 place-items-center rounded-lg text-shell-muted outline-none transition duration-200 hover:bg-muted hover:text-shell-foreground focus-visible:ring-2 focus-visible:ring-accent/40"
      :class="{ 'bg-muted! text-shell-foreground!': open }"
      :aria-label="t('navRemote')"
      :title="t('navRemote')"
      data-testid="nav-remote-trigger"
    >
      <SmartphoneIcon class="size-6" aria-hidden="true" />
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent
        :side="popoverSide"
        align="end"
        :side-offset="8"
        class="app-no-drag z-50 w-44 rounded-xl border border-rule bg-paper p-2 text-foreground shadow-lg outline-none"
        data-testid="nav-remote-panel"
      >
        <div class="grid gap-2">
          <!-- 游客：只留登录 -->
          <button
            v-if="isGuestSession(session)"
            type="button"
            class="inline-flex min-h-8 w-full items-center justify-center rounded-lg bg-accent px-3 text-sm font-semibold text-white transition duration-200 hover:bg-accent-deep"
            @click="beginBrowserLogin"
          >
            {{ t("menuLogin") }}
          </button>

          <template v-else>
            <!-- 开关 + 下一步动作提示 -->
            <div class="flex items-center justify-between gap-2">
              <p
                class="m-0 min-w-0 truncate text-xs font-medium text-foreground"
                data-testid="nav-remote-status"
              >
                {{ actionLabel }}
              </p>
              <AppSwitch
                :model-value="enabled"
                :disabled="busy"
                :ariaLabel="t('remoteAllow')"
                data-testid="nav-remote-allow-switch"
                @update:model-value="onToggle"
              />
            </div>

            <!-- 二维码区常驻：未开时占位提醒，开启且在线后出码 -->
            <div class="grid gap-2">
              <div
                v-if="enabled && online && qrSvg"
                class="mx-auto flex size-32 items-center justify-center overflow-hidden rounded-lg border border-rule bg-bubble p-1"
                data-testid="nav-remote-qr"
                v-html="qrSvg"
              />
              <div
                v-else
                class="mx-auto flex size-32 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-rule bg-bubble px-2 text-center"
                data-testid="nav-remote-qr-placeholder"
                role="status"
              >
                <SmartphoneIcon class="size-5 text-muted-foreground" aria-hidden="true" />
                <p class="m-0 text-xs leading-snug text-muted-foreground">
                  {{ t("remoteNavScanHint") }}
                </p>
              </div>
              <div v-if="enabled && online" class="flex justify-center gap-1">
                <button
                  type="button"
                  class="inline-flex size-8 items-center justify-center rounded-lg border border-rule bg-paper text-foreground transition hover:bg-muted disabled:opacity-50"
                  :disabled="linkBusy"
                  :aria-label="t('remoteCopyLink')"
                  :title="t('remoteCopyLink')"
                  @click="copyLink"
                >
                  <CopyIcon class="size-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  class="inline-flex size-8 items-center justify-center rounded-lg border border-rule bg-paper text-foreground transition hover:bg-muted disabled:opacity-50"
                  :disabled="linkBusy"
                  :aria-label="t('remoteRefreshLink')"
                  :title="t('remoteRefreshLink')"
                  @click="refreshLink"
                >
                  <RefreshCwIcon
                    class="size-3.5"
                    :class="{ 'animate-spin': linkBusy }"
                    aria-hidden="true"
                  />
                </button>
              </div>
            </div>
          </template>
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
