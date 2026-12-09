<script setup lang="ts">
import { computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import SettingsSidebar from "./components/SettingsSidebar.vue";
import AboutSettings from "./components/sections/app-settings/AboutSettings.vue";
import AccountSettings from "./components/sections/app-settings/AccountSettings.vue";
import GeneralSettings from "./components/sections/app-settings/GeneralSettings.vue";
import NetworkSettings from "./components/sections/app-settings/NetworkSettings.vue";
import ProviderSettings from "./components/sections/app-settings/ProviderSettings.vue";
import RemoteSettings from "./components/sections/app-settings/RemoteSettings.vue";

type SectionId = "account" | "general" | "provider" | "about" | "remote" | "network";

const SECTIONS = new Set<SectionId>([
  "account",
  "general",
  "provider",
  "about",
  "remote",
  "network",
]);
const MOVED_TO_AGENTS = new Set(["assistant", "skills", "rules", "mcp"]);

const route = useRoute();
const router = useRouter();

watch(
  () => route.query.section,
  (value) => {
    if (typeof value === "string" && MOVED_TO_AGENTS.has(value)) {
      void router.replace({ name: "agents-assistant" });
    }
  },
  { immediate: true },
);

const section = computed<SectionId>({
  get() {
    const value = route.query.section;
    // 旧链：model → provider；appearance → general
    if (value === "model") return "provider";
    if (value === "appearance") return "general";
    return typeof value === "string" && SECTIONS.has(value as SectionId)
      ? (value as SectionId)
      : "general";
  },
  set(id) {
    void router.replace({ name: "settings", query: { section: id } });
  },
});
</script>

<template>
  <div
    class="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-background min-[730px]:grid-cols-[14rem_minmax(0,1fr)] min-[730px]:grid-rows-1"
  >
    <!-- 设置侧栏 -->
    <aside class="flex min-h-0 min-w-0 flex-col border-r border-rule bg-paper text-foreground">
      <SettingsSidebar :active="section" @select="section = $event" />
    </aside>

    <AccountSettings v-if="section === 'account'" />
    <ProviderSettings v-else-if="section === 'provider'" />
    <AboutSettings v-else-if="section === 'about'" />
    <RemoteSettings v-else-if="section === 'remote'" />
    <NetworkSettings v-else-if="section === 'network'" />
    <GeneralSettings v-else />
  </div>
</template>
