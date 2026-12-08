<script setup lang="ts">
import { useAuiState } from "@assistant-ui/vue";
import {
  EllipsisVerticalIcon,
  IdCardIcon,
  MessageSquarePlusIcon,
  PanelRightIcon,
  RefreshCwIcon,
  Settings2Icon,
  SettingsIcon,
  UserMinusIcon,
} from "@lucide/vue";
import { computed, inject, ref } from "vue";
import { useRouter } from "vue-router";

import { useDesktop } from "../../../../../app/desktop";
import AppDialog from "../../../../../shared/components/AppDialog.vue";
import AppDropdownMenu, { type AppDropdownItem } from "../../../../../shared/components/AppDropdownMenu.vue";
import { stubAgentCard } from "../../../../../shared/components/agent/agent-profile";
import { agentProfileHostKey } from "../../../../../shared/components/agent/agent-profile-host";
import { showToast } from "../../../../../shared/model/ui/toast";
import { t } from "../../../../../shared/model/ui/ui-locale";
import {
  rememberSkipClearContextConfirm,
  shouldSkipClearContextConfirm,
} from "../../../model/thread/clear-context-confirm";
import { injectThreadActions } from "../../../model/thread/thread-actions";
import { injectThreadAgentId } from "../../../model/thread/thread-agent-id";
import { injectThreadApproval } from "../../../model/thread/thread-approval";
import { injectThreadAskUser } from "../../../model/thread/thread-ask-user";
import { injectThreadBusyTurn } from "../../../model/thread/thread-busy-turn";
import { injectThreadExtras } from "../../../model/thread/thread-extras";
import PreviewHeaderEntry from "../space/preview/PreviewHeaderEntry.vue";
import ChatHeader from "../chat/ChatHeader.vue";

defineProps<{
  workspaceOpen?: boolean;
  chatSettingsOpen?: boolean;
}>();

const emit = defineEmits<{
  "toggle-workspace": [];
  "open-chat-settings": [];
}>();

const router = useRouter();
const { session, conversations, start } = useDesktop();
const extras = injectThreadExtras();
const actions = injectThreadActions();
const agentId = injectThreadAgentId();
/** 会话页统一资料弹窗；顶栏 ⋯ 也可开当前 Agent 详情卡 */
const profileHost = inject(agentProfileHostKey, null);
const name = computed(() => extras.value.name);
const remark = computed(() => extras.value.remark);
const role = computed(() => extras.value.role);
const title = computed(() => remark.value || name.value || t("threadPick"));
const syncedVersion = computed(() => extras.value.syncedVersion);
const isRunning = useAuiState((state) => state.thread.isRunning);
// AskUser / 审批 / wake 等待时也视为忙碌（此时 isRunning 常为 false）
const askUser = injectThreadAskUser();
const approval = injectThreadApproval();
const busyTurn = injectThreadBusyTurn();
const turnBusy = computed(
  () =>
    isRunning.value ||
    Boolean(askUser?.value || approval?.value) ||
    busyTurn?.value?.phase === "wake",
);
const confirmOpen = ref(false);
const skipConfirm = ref(false);
const confirmDismiss = ref(false);

/** 当前线程对应名片；顶栏更新入口不再走侧栏。 */
const currentAgent = computed(() =>
  agentId ? conversations.value.find((item) => item.agentId === agentId) : undefined,
);
/** 市场包有新版本时顶栏菜单带红点；私人助理无此入口。 */
const hasUpdate = computed(() => {
  const agent = currentAgent.value;
  if (!agent || agent.kind === "personal") return false;
  return agent.latestVersion > agent.localVersion;
});

/** 仅私人助理 / 本机 Local 可进 Agent 配置；招募来的（含自有再招募）置灰。 */
const agentSettingsLocked = computed(() => {
  const kind = extras.value.kind;
  return kind !== "personal" && kind !== "local";
});

const clearDisabled = computed(
  () =>
    !name.value ||
    !syncedVersion.value ||
    extras.value.busy ||
    (actions?.value.clearing ?? false) ||
    (actions?.value.clearingHistory ?? false) ||
    // AskUser 等待时可开新对话（会收起浮层）；仅真正 stream 中禁用
    isRunning.value,
);

const menuItems = computed<AppDropdownItem[]>(() => {
  const items: AppDropdownItem[] = [
    {
      id: "view-profile",
      label: t("threadViewProfile"),
      icon: IdCardIcon,
      disabled: !name.value || !agentId,
    },
    {
      id: "chat-settings",
      label: t("threadChatSettings"),
      icon: Settings2Icon,
      disabled: !name.value,
    },
    {
      id: "agent-settings",
      label: t("threadAgentSettings"),
      icon: SettingsIcon,
      disabled: !name.value || agentSettingsLocked.value,
      hint: agentSettingsLocked.value ? t("threadAgentSettingsLocked") : undefined,
    },
  ];
  if (!extras.value.personal) {
    items.push({
      id: "update",
      label: extras.value.busy ? t("sidePreparing") : t("sideUpdate"),
      icon: RefreshCwIcon,
      disabled: !name.value || extras.value.busy || !hasUpdate.value,
      dot: hasUpdate.value && !extras.value.busy,
    });
    items.push({
      id: "dismiss",
      label: extras.value.busy ? t("threadDismissing") : t("threadDismiss"),
      icon: UserMinusIcon,
      disabled: !name.value || extras.value.busy,
      danger: true,
    });
  }
  return items;
});

const menuAriaLabel = computed(() =>
  hasUpdate.value ? t("threadMenuUpdate") : t("threadMenu"),
);

function onSelect(id: string): void {
  if (id === "view-profile") {
    openAgentProfile();
    return;
  }
  if (id === "chat-settings") {
    emit("open-chat-settings");
    return;
  }
  if (id === "agent-settings") {
    openAgentSettings();
    return;
  }
  if (id === "update") {
    const agent = currentAgent.value;
    if (agent) void start(agent);
    return;
  }
  if (id === "dismiss") confirmDismiss.value = true;
}

/** 优先用花名册完整卡；否则用线程 extras 拼 stub，由会话页 host 再合并 */
function openAgentProfile(): void {
  if (!profileHost || !agentId) return;
  if (currentAgent.value) {
    profileHost.open({ agent: currentAgent.value });
    return;
  }
  const kind =
    extras.value.kind === "personal" ||
    extras.value.kind === "local" ||
    extras.value.kind === "recruited"
      ? extras.value.kind
      : undefined;
  profileHost.open({
    agent: stubAgentCard({
      agentId,
      name: extras.value.name || agentId,
      role: extras.value.role,
      remark: extras.value.remark,
      background: extras.value.background,
      avatarUrl: extras.value.avatarUrl,
      kind,
      recruited: extras.value.recruited,
    }),
  });
}

function openAgentSettings(): void {
  if (agentSettingsLocked.value) return;
  if (extras.value.personal || extras.value.kind === "personal") {
    void router.push({ name: "agents-assistant" });
    return;
  }
  if (extras.value.kind === "local" && agentId) {
    void router.push({ name: "agents-local-edit", params: { agentId } });
  }
}

function openClearConfirm(): void {
  if (clearDisabled.value || !actions) return;
  const userId = session.value?.userId ?? "";
  if (shouldSkipClearContextConfirm(userId)) {
    void runClearContext();
    return;
  }
  skipConfirm.value = false;
  confirmOpen.value = true;
}

async function confirmClear(): Promise<void> {
  if (!actions) return;
  const userId = session.value?.userId ?? "";
  if (skipConfirm.value) rememberSkipClearContextConfirm(userId);
  confirmOpen.value = false;
  await runClearContext();
}

async function runClearContext(): Promise<void> {
  if (!actions) return;
  try {
    await actions.value.clearContext();
  } catch (error) {
    showToast(error instanceof Error && error.message ? error.message : t("threadNewFailed"), "error");
  }
}

async function confirmDismissAction(): Promise<void> {
  if (!actions) return;
  confirmDismiss.value = false;
  try {
    await actions.value.dismiss();
  } catch (error) {
    showToast(error instanceof Error && error.message ? error.message : t("threadDismissFailed"), "error");
  }
}
</script>

<template>
  <ChatHeader>
    <template #title>
      <h1 class="m-0 truncate text-base font-semibold tracking-tight text-foreground">{{ title }}</h1>
    </template>
    <template #subtitle>
      <p v-if="name && (role || remark || turnBusy)" class="m-0 truncate text-xs text-muted-foreground">
        <span v-if="role">{{ role }}</span>
        <span v-if="remark">{{ role ? " · " : "" }}{{ name }}</span>
        <span v-if="turnBusy">{{ role || remark ? " · " : "" }}{{ t("threadReplying") }}</span>
      </p>
    </template>
    <template #actions>
      <!-- 有 Launch Recipe 时露出预览入口 -->
      <PreviewHeaderEntry />
      <!-- 顺序：新对话 → ⋯菜单 → 互动列开关（侧栏图标） -->
      <button
        v-if="name && actions"
        type="button"
        class="app-no-drag inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg border-0 bg-transparent px-3 text-sm font-medium text-foreground outline-none transition duration-200 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-accent/40"
        :disabled="clearDisabled"
        @click="openClearConfirm"
      >
        <MessageSquarePlusIcon class="size-3.5" aria-hidden="true" />
        {{ actions.clearing ? t("threadCreating") : t("threadNew") }}
      </button>
      <AppDropdownMenu v-if="name && actions" :items="menuItems" @select="onSelect">
        <template #trigger>
          <button
            type="button"
            class="app-no-drag relative grid size-8 shrink-0 place-items-center rounded-lg border-0 bg-transparent text-muted-foreground outline-none transition duration-200 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/40"
            :aria-label="menuAriaLabel"
          >
            <EllipsisVerticalIcon class="size-4" />
            <!-- 有包更新时顶栏 actions 红点，入口已从侧栏迁来 -->
            <span
              v-if="hasUpdate && !extras.busy"
              class="absolute top-1 right-1 size-1.5 rounded-full bg-destructive"
              aria-hidden="true"
            />
          </button>
        </template>
      </AppDropdownMenu>
      <!-- 互动列已开时由侧栏自身收起，顶栏不再重复放开关 -->
      <button
        v-if="name && actions && !workspaceOpen"
        type="button"
        class="app-no-drag grid size-8 shrink-0 place-items-center rounded-lg border-0 bg-transparent text-muted-foreground outline-none transition duration-200 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/40"
        :aria-label="t('threadWorkspace')"
        @click="emit('toggle-workspace')"
      >
        <PanelRightIcon class="size-4" aria-hidden="true" />
      </button>
    </template>
  </ChatHeader>
  <AppDialog
      :open="confirmOpen"
      :title="t('threadNewTitle')"
      :description="t('threadNewBody')"
      @update:open="confirmOpen = $event"
    >
      <!-- 不再提醒 -->
      <label class="flex cursor-pointer items-center gap-2 text-sm text-foreground">
        <input
          v-model="skipConfirm"
          type="checkbox"
          class="size-4 rounded border-rule text-accent accent-accent"
        />
        <span>{{ t("threadDontAsk") }}</span>
      </label>
      <template #footer>
        <button
          type="button"
          class="min-h-8 rounded-lg border border-rule px-3 text-sm font-medium transition duration-200 hover:bg-paper-deep"
          @click="confirmOpen = false"
        >
          {{ t("cancel") }}
        </button>
        <button
          type="button"
          class="min-h-8 rounded-lg bg-accent px-3 text-sm font-semibold text-white transition duration-200 hover:bg-accent-deep"
          @click="confirmClear"
        >
          {{ t("threadNew") }}
        </button>
      </template>
    </AppDialog>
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
</template>
