<script setup lang="ts">
import { CopyIcon, ExternalLinkIcon, RefreshCwIcon, SmartphoneIcon } from "@lucide/vue";

import { useDesktop } from "../../../../../app/desktop";
import { isGuestSession } from "../../../../../shared/model/session/session";
import AppSwitch from "../../../../../shared/components/AppSwitch.vue";
import { t } from "../../../../../shared/model/ui/ui-locale";
import { useRemoteSettings } from "../../../composables/useRemoteSettings";
import SettingsBlock from "../../SettingsBlock.vue";
import SettingsSectionShell from "../../SettingsSectionShell.vue";

const { session } = useDesktop();
const {
  presence,
  deviceId,
  online,
  enabled,
  busy,
  linkBusy,
  appUrl,
  qrSvg,
  beginBrowserLogin,
  onToggle,
  refreshLink,
  copyLink,
  openLink,
  revokeDevice,
} = useRemoteSettings();

function statusText(): string {
  switch (presence.value.state) {
    case "online":
      return t("remoteStatusOnline");
    case "connecting":
      // presence 断线退避重连时 detail=reconnecting
      return presence.value.detail === "reconnecting"
        ? t("remoteStatusReconnecting")
        : t("remoteStatusConnecting");
    case "offline":
      return t("remoteStatusOffline");
    case "error":
      return presence.value.detail || t("remoteStatusError");
    default:
      return t("remoteStatusIdle");
  }
}
</script>

<template>
  <SettingsSectionShell :title="t('remoteTitle')">
    <template #lead>
      <template v-if="isGuestSession(session)">{{ t("remoteGuestLead") }}</template>
      <template v-else>{{ t("remoteLead") }}</template>
    </template>

    <!-- 游客：先登录 -->
    <SettingsBlock v-if="isGuestSession(session)" :aria-label="t('remoteLoginGuide')">
      <div class="grid max-w-md gap-3">
        <p class="m-0 text-sm text-foreground">{{ t("remoteGuestBody") }}</p>
        <button
          type="button"
          class="inline-flex min-h-8 items-center justify-center rounded-lg bg-accent px-3 text-sm font-semibold text-white transition duration-200 hover:bg-accent-deep"
          @click="beginBrowserLogin"
        >
          {{ t("menuLogin") }}
        </button>
      </div>
    </SettingsBlock>

    <template v-else>
      <!-- 允许手机连接开关 -->
      <SettingsBlock :aria-label="t('remoteAllow')">
        <div class="flex items-center justify-between gap-4">
          <div class="min-w-0">
            <h2 class="m-0 text-sm font-semibold text-foreground">{{ t("remoteAllow") }}</h2>
            <p class="mb-0 mt-1 text-xs leading-snug text-muted-foreground">
              {{ t("remoteAllowHint") }}
            </p>
          </div>
          <AppSwitch
            :model-value="enabled"
            :disabled="busy"
            :ariaLabel="t('remoteAllow')"
            data-testid="remote-allow-switch"
            @update:model-value="onToggle"
          />
        </div>
        <p class="mb-0 mt-3 text-xs text-muted-foreground" data-testid="remote-status">
          {{ statusText() }}
          <span v-if="deviceId" class="text-foreground"> · {{ deviceId }}</span>
        </p>
      </SettingsBlock>

      <!-- 已登记设备：可软撤销（手机端列表同步消失） -->
      <SettingsBlock
        v-if="deviceId"
        :title="t('remoteRevokeTitle')"
        :description="t('remoteRevokeHint')"
        :aria-label="t('remoteRevokeTitle')"
      >
        <button
          type="button"
          class="inline-flex min-h-8 items-center justify-center rounded-lg border border-rule bg-paper px-3 text-sm font-medium text-foreground transition hover:bg-muted disabled:opacity-50"
          :disabled="busy"
          data-testid="remote-revoke"
          @click="revokeDevice"
        >
          {{ t("remoteRevokeAction") }}
        </button>
      </SettingsBlock>

      <!-- 扫码 / 复制链接（仅开启后） -->
      <SettingsBlock
        v-if="enabled && online"
        :title="t('remotePairTitle')"
        :description="t('remotePairHint')"
        :aria-label="t('remotePairTitle')"
      >
        <div class="grid max-w-lg gap-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-start">
          <!-- 二维码 -->
          <div
            class="flex size-44 items-center justify-center overflow-hidden rounded-xl border border-rule bg-bubble p-2"
            data-testid="remote-qr"
            v-html="qrSvg || ''"
          />
          <div class="grid min-w-0 gap-3">
            <p
              class="m-0 break-all rounded-lg border border-rule bg-paper px-3 py-2 font-mono text-xs leading-relaxed text-foreground"
              data-testid="remote-app-url"
            >
              {{ appUrl || t("remoteLinkPending") }}
            </p>
            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                class="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-rule bg-paper px-3 text-sm font-medium text-foreground transition hover:bg-muted disabled:opacity-50"
                :disabled="linkBusy"
                @click="copyLink"
              >
                <CopyIcon class="size-3.5" aria-hidden="true" />
                {{ t("remoteCopyLink") }}
              </button>
              <button
                type="button"
                class="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-rule bg-paper px-3 text-sm font-medium text-foreground transition hover:bg-muted disabled:opacity-50"
                :disabled="linkBusy"
                @click="openLink"
              >
                <ExternalLinkIcon class="size-3.5" aria-hidden="true" />
                {{ t("remoteOpenLink") }}
              </button>
              <button
                type="button"
                class="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-rule bg-paper px-3 text-sm font-medium text-foreground transition hover:bg-muted disabled:opacity-50"
                :disabled="linkBusy"
                @click="refreshLink"
              >
                <RefreshCwIcon
                  class="size-3.5"
                  :class="{ 'animate-spin': linkBusy }"
                  aria-hidden="true"
                />
                {{ t("remoteRefreshLink") }}
              </button>
            </div>
            <p class="m-0 flex items-start gap-1.5 text-xs text-muted-foreground">
              <SmartphoneIcon class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {{ t("remoteKeepAwakeHint") }}
            </p>
          </div>
        </div>
      </SettingsBlock>
    </template>
  </SettingsSectionShell>
</template>
