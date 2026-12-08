<script setup lang="ts">
import { BotIcon, ClockIcon, MessageSquareIcon, SettingsIcon, StoreIcon } from "@lucide/vue";
import { computed } from "vue";
import { RouterLink, useRoute } from "vue-router";

import {
  totalConversationUnread,
  unreadLabel,
} from "../../pages/conversation/model/sidebar/conversation-row";
import { totalScheduleUnread } from "../../pages/schedules/model/schedule-unread";
import { t } from "../../shared/model/ui/ui-locale";
import { useDesktop } from "../desktop";
import RemoteNavPopover from "./RemoteNavPopover.vue";

const route = useRoute();
const desktop = useDesktop();
const { blockedCount, conversationAttentionCount, unread } = desktop;
/** 数字角标与侧栏各行汇总数一致（会话未读 + 本会话 HITL，排除定时任务未读）。 */
const conversationBadge = computed(() => unreadLabel(conversationAttentionCount.value));
const conversationUnreadCount = computed(() => totalConversationUnread(unread.value));
/** 定时任务完成未读数字角标。 */
const scheduleUnreadCount = computed(
  () => desktop.scheduleAttentionCount?.value ?? totalScheduleUnread(unread.value),
);
const scheduleBadge = computed(() => unreadLabel(scheduleUnreadCount.value));

const items = computed(() => [
  { id: "conversation" as const, to: { name: "conversation" as const }, label: t("navMessages"), icon: MessageSquareIcon },
  { id: "market" as const, to: { name: "market" as const }, label: t("navMarket"), icon: StoreIcon },
  { id: "agents" as const, to: { name: "agents-local" as const }, label: t("navAgents"), icon: BotIcon },
  { id: "schedules" as const, to: { name: "schedules" as const }, label: t("navSchedules"), icon: ClockIcon },
]);

function itemActive(id: "conversation" | "market" | "agents" | "schedules"): boolean {
  const name = String(route.name ?? "");
  if (id === "conversation") return name === "conversation";
  if (id === "market") return name === "market";
  if (id === "schedules") return name === "schedules" || name.startsWith("schedules-");
  return name === "agents" || name.startsWith("agents-") || name.startsWith("teams-");
}

function itemAriaLabel(item: { id: string; label: string }): string {
  if (item.id === "schedules") {
    const parts = [item.label];
    if (scheduleUnreadCount.value > 0) {
      parts.push(`${scheduleUnreadCount.value} ${t("navUnread")}`);
    }
    return parts.join("，");
  }
  if (item.id !== "conversation") return item.label;
  const parts = [item.label];
  if (blockedCount.value > 0) parts.push(`${unreadLabel(blockedCount.value)} ${t("navBlocked")}`);
  if (conversationUnreadCount.value > 0) {
    parts.push(`${conversationUnreadCount.value} ${t("navUnread")}`);
  }
  return parts.join("，");
}
</script>

<template>
  <!-- 主导航 -->
  <nav
    class="app-no-drag flex min-w-0 items-center gap-1 max-[729px]:flex-1 max-[729px]:justify-center min-[730px]:min-h-0 min-[730px]:w-full min-[730px]:flex-1 min-[730px]:flex-col min-[730px]:gap-3.5"
  >
    <RouterLink
      v-for="item in items"
      :key="item.id"
      :to="item.to"
      class="app-no-drag relative grid size-12 place-items-center rounded-lg text-shell-muted no-underline transition duration-200 hover:bg-muted hover:text-shell-foreground"
      active-class=""
      exact-active-class=""
      :class="{ 'bg-muted! text-shell-foreground!': itemActive(item.id) }"
      :aria-label="itemAriaLabel(item)"
      :aria-current="itemActive(item.id) ? 'page' : undefined"
      :title="item.label"
    >
      <component :is="item.icon" class="size-6" />
      <span
        v-if="item.id === 'conversation' && conversationBadge"
        data-testid="nav-conversation-badge"
        class="absolute top-1.5 right-1.5 grid min-h-4 min-w-4 place-items-center rounded-full bg-destructive px-0.5 text-xs leading-none font-semibold text-white"
        aria-hidden="true"
      >
        {{ conversationBadge }}
      </span>
      <span
        v-else-if="item.id === 'schedules' && scheduleBadge"
        data-testid="nav-schedules-badge"
        class="absolute top-1.5 right-1.5 grid min-h-4 min-w-4 place-items-center rounded-full bg-destructive px-0.5 text-xs leading-none font-semibold text-white"
        aria-hidden="true"
      >
        {{ scheduleBadge }}
      </span>
    </RouterLink>
    <!-- 底部组：手机远程 + 设置；宽屏整组沉底 -->
    <div
      class="app-no-drag flex items-center gap-1 min-[730px]:mt-auto min-[730px]:w-full min-[730px]:flex-col min-[730px]:gap-3.5"
    >
      <RemoteNavPopover />
      <RouterLink
        :to="{ name: 'settings', query: { section: 'provider' } }"
        class="app-no-drag relative grid size-12 place-items-center rounded-lg text-shell-muted no-underline transition duration-200 hover:bg-muted hover:text-shell-foreground"
        active-class=""
        exact-active-class=""
        :class="{ 'bg-muted! text-shell-foreground!': route.name === 'settings' }"
        :aria-label="t('navSettings')"
        :aria-current="route.name === 'settings' ? 'page' : undefined"
        :title="t('navSettings')"
      >
        <SettingsIcon class="size-6" />
      </RouterLink>
    </div>
  </nav>
</template>
