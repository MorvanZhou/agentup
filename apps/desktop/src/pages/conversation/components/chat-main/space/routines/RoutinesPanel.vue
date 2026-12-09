<script setup lang="ts">
import {
  BotIcon,
  ChevronDownIcon,
  ClockIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "@lucide/vue";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from "reka-ui";
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { useDesktop } from "../../../../../../app/desktop";
import { DesktopApi } from "../../../../../../shared/api/runtime";
import type { ScheduleDto } from "../../../../../../shared/api/runtime/schedules";
import AppDialog from "../../../../../../shared/components/AppDialog.vue";
import AppSwitch from "../../../../../../shared/components/AppSwitch.vue";
import UiSkeleton from "../../../../../../shared/components/UiSkeleton.vue";
import { PERSONAL_ASSISTANT_ID } from "../../../../../../shared/model/runtime/runtime";
import { showToast } from "../../../../../../shared/model/ui/toast";
import { t, tf, uiLocale } from "../../../../../../shared/model/ui/ui-locale";
import { setPendingComposerInject } from "../../../../model/composer/pending-composer-inject";
import { injectInteractionSpaces } from "../../../../model/space/interaction-spaces";
import { withScheduleFromConversation } from "../../../../../schedules/model/schedule-nav";
import { buildTaskInjectText } from "../../../../../schedules/model/task-inject-text";
import {
  formatScheduleStatusLabel,
  formatScheduleTrigger,
} from "../../../../../schedules/model/schedule-view";

const props = defineProps<{
  token: string;
  userId: string;
  /** 单聊 agent；与 groupId 互斥优先 group。 */
  agentId?: string;
  groupId?: string;
}>();

const router = useRouter();
const desktop = useDesktop();
const api = desktop.api ?? new DesktopApi();
const { runningScheduleIds, schedulePulseTick, conversations, openAgentChat } = desktop;
const spaces = injectInteractionSpaces();
const createMenuOpen = ref(false);

const items = ref<ScheduleDto[]>([]);
const loading = ref(true);
const loadError = ref("");
const togglingIds = ref<Set<string>>(new Set());
const pendingDelete = ref<ScheduleDto | null>(null);
const deleting = ref(false);

const runningSet = computed(() => new Set(runningScheduleIds.value));

const scopedItems = computed(() =>
  items.value.filter((item) => {
    if (props.groupId) {
      return (item.linkedSurfaces ?? []).some(
        (surface) => surface.type === "group" && surface.groupId === props.groupId,
      );
    }
    if (props.agentId) {
      return (item.linkedSurfaces ?? []).some(
        (surface) => surface.type === "agent" && surface.agentId === props.agentId,
      );
    }
    return false;
  }),
);

let fetchTicket = 0;

async function loadList(silent = false): Promise<void> {
  if (!props.token || !props.userId) {
    items.value = [];
    loading.value = false;
    return;
  }
  const ticket = ++fetchTicket;
  if (!silent) {
    loading.value = true;
    loadError.value = "";
  }
  try {
    const list = await api.listSchedules(props.token, props.userId);
    if (ticket !== fetchTicket) return;
    items.value = list;
  } catch (err) {
    if (ticket !== fetchTicket) return;
    loadError.value = err instanceof Error ? err.message : t("spaceRoutinesLoadFailed");
  } finally {
    if (ticket === fetchTicket) loading.value = false;
  }
}

watch(
  () => [props.token, props.userId, props.agentId, props.groupId] as const,
  () => {
    items.value = [];
    void loadList(false);
  },
  { immediate: true },
);

watch(schedulePulseTick, () => {
  void loadList(true);
});

function scopeQuery(): Record<string, string> {
  const query: Record<string, string> = {};
  if (props.groupId) query.groupId = props.groupId;
  else if (props.agentId) query.agentId = props.agentId;
  return withScheduleFromConversation(query);
}

function goCreate(): void {
  createMenuOpen.value = false;
  // from=conversation：详情/编辑页返回键回对话区
  void router.push({ name: "schedules-new", query: scopeQuery() });
}

/** 与任务列表页一致：打开小A，预填创建前缀，不自动发送 */
function goCreateWithAgent(): void {
  createMenuOpen.value = false;
  const prefix = t("schedulesCreateWithAgentPrefix");
  setPendingComposerInject({ kind: "agent", agentId: PERSONAL_ASSISTANT_ID }, prefix);
  const agent = conversations.value.find((item) => item.agentId === PERSONAL_ASSISTANT_ID);
  if (agent) openAgentChat(agent);
  spaces?.collapse();
  void router.push({ name: "conversation" });
}

function openDetail(scheduleId: string): void {
  void router.push({
    name: "schedules-detail",
    params: { scheduleId },
    query: withScheduleFromConversation(),
  });
}

/** 把任务摘要注入本会话 Composer，收起互动列让用户继续用对话改 */
function improveInChat(item: ScheduleDto): void {
  const text = buildTaskInjectText(item);
  if (props.groupId) {
    setPendingComposerInject({ kind: "group", groupId: props.groupId }, text);
  } else if (props.agentId) {
    setPendingComposerInject({ kind: "agent", agentId: props.agentId }, text);
  } else {
    const surface = item.linkedSurfaces?.[0];
    if (surface?.type === "group") {
      setPendingComposerInject({ kind: "group", groupId: surface.groupId }, text);
    } else {
      const agentId = surface?.type === "agent" ? surface.agentId : PERSONAL_ASSISTANT_ID;
      setPendingComposerInject({ kind: "agent", agentId }, text);
    }
  }
  spaces?.collapse();
}

function openEdit(scheduleId: string): void {
  void router.push({
    name: "schedules-edit",
    params: { scheduleId },
    query: scopeQuery(),
  });
}

function isItemRunning(item: ScheduleDto): boolean {
  return item.running || runningSet.value.has(item.id);
}

async function toggleEnabled(item: ScheduleDto, enabled: boolean): Promise<void> {
  if (togglingIds.value.has(item.id)) return;
  const nextSet = new Set(togglingIds.value);
  nextSet.add(item.id);
  togglingIds.value = nextSet;
  try {
    const updated = await api.updateSchedule(
      props.token,
      props.userId,
      item.id,
      { enabled },
      uiLocale.value,
    );
    items.value = items.value.map((x) => (x.id === item.id ? updated : x));
  } catch (err) {
    showToast(err instanceof Error ? err.message : t("spaceRoutinesToggleFailed"), "error");
  } finally {
    const after = new Set(togglingIds.value);
    after.delete(item.id);
    togglingIds.value = after;
  }
}

async function confirmDelete(): Promise<void> {
  const target = pendingDelete.value;
  if (!target || deleting.value) return;
  deleting.value = true;
  try {
    await api.deleteSchedule(props.token, props.userId, target.id, uiLocale.value);
    void desktop.clearScheduleUnread?.(target.id);
    items.value = items.value.filter((x) => x.id !== target.id);
    pendingDelete.value = null;
    showToast(t("schedulesDeletedToast"), "success");
  } catch (err) {
    showToast(err instanceof Error ? err.message : t("spaceRoutinesDeleteFailed"), "error");
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <!-- 本会话日常任务列表（数据仍走 schedules API） -->
  <div class="flex h-full min-h-0 flex-col bg-paper text-foreground">
    <div class="flex shrink-0 items-center gap-2 border-b border-rule px-3 py-2">
      <h2 class="m-0 min-w-0 flex-1 truncate text-sm font-semibold">{{ t("spaceKindRoutines") }}</h2>
      <!-- 新建：主按钮手动创建 + 下拉可选让小A帮忙（对齐任务列表页） -->
      <div class="flex overflow-hidden rounded-lg bg-accent">
        <button
          type="button"
          data-testid="routines-create-button"
          class="inline-flex min-h-8 items-center gap-1.5 px-2.5 text-sm font-semibold text-white outline-none transition hover:bg-accent-deep focus-visible:ring-2 focus-visible:ring-accent/40"
          @click="goCreate"
        >
          <PlusIcon class="size-3.5" aria-hidden="true" />
          {{ t("spaceRoutinesNew") }}
        </button>
        <DropdownMenuRoot v-model:open="createMenuOpen">
          <DropdownMenuTrigger
            data-testid="routines-create-menu"
            class="inline-flex min-h-8 w-8 items-center justify-center border-l border-white/25 text-white outline-none transition hover:bg-accent-deep focus-visible:ring-2 focus-visible:ring-accent/40"
            :aria-label="t('schedulesCreateMore')"
            @keydown.enter.prevent.stop
          >
            <ChevronDownIcon
              class="size-3.5 transition"
              :class="createMenuOpen ? 'rotate-180' : ''"
              aria-hidden="true"
            />
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent
              align="end"
              :side-offset="6"
              class="z-50 min-w-48 rounded-lg border border-rule bg-paper p-1 text-foreground shadow-md"
            >
              <DropdownMenuItem
                data-testid="routines-create-manual"
                class="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm outline-none transition data-[highlighted]:bg-muted"
                @select="goCreate"
              >
                <PlusIcon class="size-3.5 shrink-0" aria-hidden="true" />
                <span>{{ t("schedulesCreateManual") }}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                data-testid="routines-create-with-agent"
                class="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm outline-none transition data-[highlighted]:bg-muted"
                @select="goCreateWithAgent"
              >
                <BotIcon class="size-3.5 shrink-0" aria-hidden="true" />
                <span>{{ t("schedulesCreateWithAgent") }}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenuRoot>
      </div>
    </div>

    <div
      v-if="loading"
      class="flex flex-col gap-2 p-3"
      role="status"
      aria-busy="true"
      :aria-label="t('spaceRoutinesLoading')"
    >
      <UiSkeleton v-for="n in 4" :key="n" class="h-14 w-full rounded-xl" />
    </div>

    <div v-else-if="loadError" class="p-4 text-sm text-destructive">{{ loadError }}</div>

    <div
      v-else-if="scopedItems.length === 0"
      class="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center"
    >
      <ClockIcon class="size-8 text-muted-foreground" aria-hidden="true" />
      <p class="m-0 text-sm text-muted-foreground">{{ t("spaceRoutinesEmpty") }}</p>
      <button
        type="button"
        class="mt-1 min-h-8 rounded-lg border border-rule px-3 text-sm font-medium transition duration-200 hover:bg-muted"
        @click="goCreate"
      >
        {{ t("spaceRoutinesNew") }}
      </button>
    </div>

    <ul v-else class="m-0 min-h-0 flex-1 list-none overflow-y-auto p-2">
      <li
        v-for="item in scopedItems"
        :key="item.id"
        class="mb-1.5 rounded-xl border border-rule bg-bubble p-2.5"
      >
        <button
          type="button"
          class="w-full text-left outline-none"
          @click="openDetail(item.id)"
        >
          <div class="flex items-start gap-2">
            <div class="min-w-0 flex-1">
              <p class="m-0 truncate text-sm font-semibold">{{ item.title || item.id }}</p>
              <p class="m-0 mt-0.5 truncate text-xs text-muted-foreground">
                {{ formatScheduleTrigger(item.trigger) }}
              </p>
              <p class="m-0 mt-1 text-xs text-muted-foreground">
                {{ formatScheduleStatusLabel(item.lastRunStatus, isItemRunning(item)) }}
              </p>
            </div>
            <AppSwitch
              :model-value="item.enabled"
              :disabled="togglingIds.has(item.id)"
              :ariaLabel="item.enabled ? t('schedulesToggleDisable') : t('schedulesToggleEnable')"
              @update:model-value="(v) => toggleEnabled(item, v)"
            />
          </div>
        </button>
        <div class="mt-2 flex items-center justify-end gap-1">
          <!-- 气泡：注入 Composer，让当前 Agent 继续改任务 -->
          <button
            type="button"
            data-testid="routines-improve-in-chat"
            class="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            :aria-label="t('schedulesImproveInChat')"
            :title="t('schedulesImproveInChat')"
            @click="improveInChat(item)"
          >
            <MessageSquareIcon class="size-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            :aria-label="t('schedulesEdit')"
            @click="openEdit(item.id)"
          >
            <PencilIcon class="size-3.5" />
          </button>
          <button
            type="button"
            class="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-danger-soft hover:text-destructive"
            :aria-label="t('schedulesDelete')"
            @click="pendingDelete = item"
          >
            <Trash2Icon class="size-3.5" />
          </button>
        </div>
      </li>
    </ul>

    <AppDialog
      :open="Boolean(pendingDelete)"
      :title="t('schedulesDeleteTitle')"
      :description="
        pendingDelete
          ? tf('schedulesDeleteBody', { title: pendingDelete.title || pendingDelete.id })
          : ''
      "
      @update:open="(open) => { if (!open) pendingDelete = null }"
    >
      <template #footer>
        <button
          type="button"
          class="min-h-8 rounded-lg border border-rule px-3 text-sm font-medium hover:bg-paper-deep"
          @click="pendingDelete = null"
        >
          {{ t("cancel") }}
        </button>
        <button
          type="button"
          class="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-destructive px-3 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
          :disabled="deleting"
          @click="confirmDelete"
        >
          <LoaderCircleIcon v-if="deleting" class="size-3.5 animate-spin" />
          {{ t("schedulesDelete") }}
        </button>
      </template>
    </AppDialog>
  </div>
</template>
