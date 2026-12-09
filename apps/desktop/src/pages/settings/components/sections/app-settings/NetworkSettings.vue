<script setup lang="ts">
import { t } from "../../../../../shared/model/ui/ui-locale";
import { useNetworkSettings } from "../../../composables/useNetworkSettings";
import SettingsBlock from "../../SettingsBlock.vue";
import SettingsChoice from "../../SettingsChoice.vue";
import SettingsSectionShell from "../../SettingsSectionShell.vue";
import UiFormSkeleton from "../../../../../shared/components/UiFormSkeleton.vue";

const {
  loaded,
  busy,
  mode,
  proxyUrl,
  modeOptions,
  showCustomFields,
  selectMode,
  saveCustom,
} = useNetworkSettings();

const inputClass =
  "min-h-8 w-full rounded-lg border border-rule bg-background px-3 text-sm text-foreground outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/15 disabled:opacity-60";
</script>

<template>
  <SettingsSectionShell :title="t('networkTitle')">
    <template #lead>
      {{ t("networkLead") }}
    </template>

    <!-- 加载骨架 -->
    <UiFormSkeleton v-if="!loaded" :fields="2" />

    <template v-else>
      <!-- 代理模式 -->
      <SettingsBlock :title="t('networkProxyMode')" :aria-label="t('networkProxyMode')">
        <div class="grid gap-2 sm:grid-cols-3">
          <SettingsChoice
            v-for="option in modeOptions"
            :key="option.id"
            :selected="mode === option.id"
            :disabled="busy"
            :hint="option.hint"
            @click="selectMode(option.id)"
          >
            {{ option.label }}
          </SettingsChoice>
        </div>
      </SettingsBlock>

      <!-- 自定义：只填一个代理 URL -->
      <SettingsBlock
        v-if="showCustomFields"
        :title="t('networkProxyUrl')"
        :aria-label="t('networkCustomBlock')"
      >
        <div class="grid max-w-xl gap-3">
          <label class="grid gap-1">
            <span class="text-xs font-medium text-muted-foreground">{{
              t("networkProxyUrlHint")
            }}</span>
            <input
              v-model="proxyUrl"
              type="text"
              autocomplete="off"
              spellcheck="false"
              :placeholder="t('networkProxyPlaceholder')"
              :disabled="busy"
              :class="inputClass"
              :aria-label="t('networkProxyUrl')"
            />
          </label>
          <div class="flex justify-end">
            <button
              type="button"
              class="inline-flex min-h-8 items-center justify-center rounded-lg bg-accent px-3 text-sm font-semibold text-white transition hover:bg-accent-deep disabled:opacity-60"
              :disabled="busy"
              @click="saveCustom"
            >
              {{ t("networkSave") }}
            </button>
          </div>
        </div>
      </SettingsBlock>
    </template>
  </SettingsSectionShell>
</template>
