<script setup lang="ts">
import {
  CopyIcon,
  EllipsisIcon,
  FolderOpenIcon,
  MessageSquareIcon,
  RefreshCwIcon,
  UserMinusIcon,
  UserPlusIcon,
  UsersIcon,
} from "@lucide/vue";
import { computed, ref } from "vue";

import AppDialog from "../../../../shared/components/AppDialog.vue";
import AppDropdownMenu, { type AppDropdownItem } from "../../../../shared/components/AppDropdownMenu.vue";
import AgentCatalogCard from "../../../../shared/components/agent/AgentCatalogCard.vue";
import type { AgentCard } from "../../../../shared/model/runtime/runtime";
import { showToast } from "../../../../shared/model/ui/toast";
import { t, tf } from "../../../../shared/model/ui/ui-locale";
import AgentProfileDialog from "../AgentProfileDialog.vue";

const props = withDefaults(
  defineProps<{
    agent: AgentCard;
    busy: boolean;
    /** market：招募；manage：开目录与解雇；roster：团队弹窗花名册（无单招/次数） */
    surface?: "market" | "manage" | "roster";
  }>(),
  { surface: "market" },
);
const emit = defineEmits<{
  recruit: [agentId: string];
  open: [agentId: string];
  dismiss: [agentId: string];
  chat: [agent: AgentCard];
  update: [agentId: string];
}>();

const confirmDismiss = ref(false);
const profileOpen = ref(false);

const showManageMenu = computed(() => props.surface === "manage" && props.agent.recruited);
const showMarketMenu = computed(() => props.surface === "market");
const showRecruit = computed(() => props.surface === "market" && !props.agent.recruited);
const showRecruited = computed(() => props.surface === "market" && props.agent.recruited);
const showFooterStats = computed(() => props.surface !== "roster");
/** 市场包远端版本高于本机已同步版本 */
const hasUpdate = computed(
  () => props.agent.recruited && props.agent.latestVersion > props.agent.localVersion,
);
const showUpdateBadge = computed(() => props.surface === "manage" && hasUpdate.value);
const manageMenuAria = computed(() =>
  hasUpdate.value
    ? tf("agentsManageUpdateAria", { name: props.agent.name })
    : tf("agentsManageAria", { name: props.agent.name }),
);
const profileScene = computed(() => {
  // 团队花名册只读看资料，不提供单招 CTA
  if (props.surface === "roster") return "readonly";
  return props.surface === "manage" || props.agent.recruited ? "recruited" : "market";
});

// 已招募管理菜单：有远端更新时插入更新项（红点），解雇仍置底
const manageMenuItems = computed((): AppDropdownItem[] => {
  const items: AppDropdownItem[] = [
    { id: "chat", label: t("agentsLocalChat"), icon: MessageSquareIcon, disabled: props.busy },
    { id: "open", label: t("agentsOpenDir"), icon: FolderOpenIcon, disabled: props.busy },
    { id: "copy-id", label: t("agentsCopyId"), icon: CopyIcon },
  ];
  if (hasUpdate.value) {
    items.push({
      id: "update",
      label: props.busy ? t("sidePreparing") : t("sideUpdate"),
      icon: RefreshCwIcon,
      disabled: props.busy,
      dot: !props.busy,
    });
  }
  items.push({
    id: "dismiss",
    label: props.busy ? t("threadDismissing") : t("threadDismiss"),
    icon: UserMinusIcon,
    disabled: props.busy,
    danger: true,
  });
  return items;
});

/** 市场卡：已招募也可从菜单进对话；未招募仅复制 ID */
const marketMenuItems = computed((): AppDropdownItem[] => {
  const items: AppDropdownItem[] = [];
  if (props.agent.recruited) {
    items.push({
      id: "chat",
      label: t("agentsLocalChat"),
      icon: MessageSquareIcon,
      disabled: props.busy,
    });
  }
  items.push({ id: "copy-id", label: t("agentsCopyId"), icon: CopyIcon });
  return items;
});

async function copyAgentId(): Promise<void> {
  try {
    await navigator.clipboard.writeText(props.agent.agentId);
    showToast(t("agentsCopyIdDone"), "success");
  } catch {
    showToast(t("agentsCopyIdFailed"), "error");
  }
}

function onSelect(id: string): void {
  if (id === "chat") {
    emit("chat", props.agent);
    return;
  }
  if (id === "copy-id") {
    void copyAgentId();
    return;
  }
  if (id === "open") {
    emit("open", props.agent.agentId);
    return;
  }
  if (id === "update") {
    emit("update", props.agent.agentId);
    return;
  }
  if (id === "dismiss") confirmDismiss.value = true;
}

function confirmDismissAction(): void {
  confirmDismiss.value = false;
  emit("dismiss", props.agent.agentId);
}
</script>

<template>
  <AgentCatalogCard
    :agent="agent"
    :title-id="`agent-card-${agent.agentId}`"
    @view-profile="profileOpen = true"
  >
    <template v-if="showRecruited || showUpdateBadge" #badge>
      <!-- 市场已招角标；管理页用「有更新」标远端包落后 -->
      <span
        v-if="showRecruited"
        class="inline-flex shrink-0 items-center rounded-md bg-success-soft px-1.5 py-0.5 text-[10px] font-semibold leading-none text-success-foreground"
        :aria-label="t('agentsRecruited')"
      >
        {{ t("agentsRecruited") }}
      </span>
      <span
        v-else-if="showUpdateBadge"
        class="inline-flex shrink-0 items-center rounded-md bg-warning-soft px-1.5 py-0.5 text-[10px] font-semibold leading-none text-warning-foreground"
        :aria-label="t('agentsUpdateAvailable')"
      >
        {{ t("agentsUpdateAvailable") }}
      </span>
    </template>
    <template v-if="showManageMenu || showMarketMenu" #trailing>
      <AppDropdownMenu
        :items="showManageMenu ? manageMenuItems : marketMenuItems"
        @select="onSelect"
      >
        <template #trigger>
          <button
            type="button"
            :disabled="busy"
            class="relative grid size-7 shrink-0 cursor-pointer place-items-center rounded-md border-0 bg-transparent text-muted-foreground outline-none transition duration-200 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed disabled:opacity-45"
            :aria-label="showManageMenu ? manageMenuAria : tf('agentsMoreAria', { name: agent.name })"
          >
            <EllipsisIcon class="size-3.5" aria-hidden="true" />
            <!-- 有包更新时管理菜单红点，对齐会话顶栏 -->
            <span
              v-if="showUpdateBadge && !busy"
              class="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-destructive"
              aria-hidden="true"
            />
          </button>
        </template>
      </AppDropdownMenu>
    </template>
    <template v-if="showFooterStats" #footer>
      <span
        class="inline-flex min-w-0 flex-1 items-center gap-1 truncate text-[11px] tabular-nums text-muted-foreground"
        :aria-label="tf('agentsRecruitCount', { n: agent.recruitCount })"
      >
        <UsersIcon class="size-3 shrink-0 opacity-70" aria-hidden="true" />
        {{ tf("agentsRecruitCount", { n: agent.recruitCount }) }}
      </span>
      <button
        v-if="showRecruit"
        type="button"
        :disabled="busy"
        class="inline-flex min-h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-accent px-2.5 text-xs font-semibold text-white transition duration-200 hover:bg-accent-deep focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed disabled:opacity-45"
        :aria-label="tf('agentsRecruitAria', { name: agent.name })"
        @click="$emit('recruit', agent.agentId)"
      >
        <UserPlusIcon class="size-3.5 shrink-0" aria-hidden="true" />
        {{ busy ? t("agentsRecruiting") : t("agentsRecruit") }}
      </button>
    </template>
  </AgentCatalogCard>

  <AppDialog
    :open="confirmDismiss"
    :title="t('threadDismissTitle')"
    :description="t('threadDismissBody')"
    @update:open="confirmDismiss = $event"
  >
    <template #footer>
      <button
        type="button"
        class="min-h-8 cursor-pointer rounded-lg border border-rule px-3 text-sm font-medium transition duration-200 hover:bg-paper-deep"
        @click="confirmDismiss = false"
      >
        {{ t("cancel") }}
      </button>
      <button
        type="button"
        class="min-h-8 cursor-pointer rounded-lg bg-destructive px-3 text-sm font-semibold text-white transition duration-200 hover:opacity-90"
        @click="confirmDismissAction"
      >
        {{ t("threadDismiss") }}
      </button>
    </template>
  </AppDialog>
  <AgentProfileDialog
    :open="profileOpen"
    :agent="agent"
    :scene="profileScene"
    :busy="busy"
    @update:open="profileOpen = $event"
    @recruit="$emit('recruit', $event)"
    @chat="$emit('chat', $event)"
  />
</template>
