<script setup lang="ts">
import {
  ClockIcon,
  EllipsisIcon,
  InfoIcon,
  LoaderCircleIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "@lucide/vue";
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import { useDesktop } from "../../app/desktop";
import { unreadLabel } from "../conversation/model/sidebar/conversation-row";
import { DesktopApi } from "../../shared/api/runtime";
import type { GroupRoom } from "../../shared/api/runtime/groups";
import type { ScheduleDto } from "../../shared/api/runtime/schedules";
import AppDialog from "../../shared/components/AppDialog.vue";
import AppDropdownMenu, {
  type AppDropdownItem,
} from "../../shared/components/AppDropdownMenu.vue";
import AgentAvatar from "../../shared/components/avatar/AgentAvatar.vue";
import GroupAvatar from "../../shared/components/avatar/GroupAvatar.vue";
import AppSwitch from "../../shared/components/AppSwitch.vue";
import PageChromeHeader from "../../shared/components/PageChromeHeader.vue";
import UiSkeleton from "../../shared/components/UiSkeleton.vue";
import { showToast } from "../../shared/model/ui/toast";
import { t, tf, uiLocale } from "../../shared/model/ui/ui-locale";
import { readScheduleUnread } from "./model/schedule-unread";
import {
  formatScheduleModelLabel,
  formatScheduleStatusLabel,
  formatScheduleTimestamp,
  formatScheduleTrigger,
  resolveScheduleTargetDisplay,
} from "./model/schedule-view";

const route = useRoute();
const router = useRouter();
const desktop = useDesktop();
const api = desktop.api ?? new DesktopApi();
const {
  session,
  conversations,
  pulseGroups,
  runningScheduleIds,
  schedulePulseTick,
  unread,
} = desktop;

const items = ref<ScheduleDto[]>([]);
const localGroups = ref<GroupRoom[]>([]);
const loading = ref(true);
const loadError = ref("");
const tabFilter = ref<"all" | "agent" | "group">("all");
const togglingIds = ref<Set<string>>(new Set());
const testingIds = ref<Set<string>>(new Set());
const pendingDelete = ref<ScheduleDto | null>(null);
const deleting = ref(false);

// 从路由 query 读取单聊或群聊上下文筛选
const queryAgentId = computed(() =>
  typeof route.query.agentId === "string" ? route.query.agentId.trim() : "",
);
const queryGroupId = computed(() =>
  typeof route.query.groupId === "string" ? route.query.groupId.trim() : "",
);

watch(
  [queryAgentId, queryGroupId],
  ([aid, gid]) => {
    if (gid) tabFilter.value = "group";
    else if (aid) tabFilter.value = "agent";
  },
  { immediate: true },
);

const allGroups = computed(() =>
  localGroups.value.length > 0 ? localGroups.value : pulseGroups.value,
);

const runningSet = computed(() => new Set(runningScheduleIds.value));

// 筛选后的列表：兼顾路由精确会话筛选与顶部分类切换
const filteredItems = computed(() => {
  return items.value.filter((item) => {
    if (queryAgentId.value) {
      return item.scope?.type === "agent" && item.scope.agentId === queryAgentId.value;
    }
    if (queryGroupId.value) {
      return item.scope?.type === "group" && item.scope.groupId === queryGroupId.value;
    }
    if (tabFilter.value === "agent") return item.scope?.type === "agent";
    if (tabFilter.value === "group") return item.scope?.type === "group";
    return true;
  });
});

// 当前精确会话筛选标签（用于顶部筛选药丸展示与清除）
const activeScopeChipLabel = computed(() => {
  if (queryAgentId.value) {
    const found = conversations.value.find((a) => a.agentId === queryAgentId.value);
    return found ? found.remark?.trim() || found.name : queryAgentId.value;
  }
  if (queryGroupId.value) {
    const found = allGroups.value.find((g) => g.id === queryGroupId.value);
    return found?.title?.trim() || queryGroupId.value;
  }
  return "";
});

let fetchTicket = 0;

async function loadSchedules(silent = false): Promise<void> {
  const cur = session.value;
  if (!cur) {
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
    const [schedList, grpList] = await Promise.all([
      api.listSchedules(cur.token, cur.userId),
      api.listGroups(cur.token, cur.userId).catch(() => pulseGroups.value),
    ]);
    if (ticket !== fetchTicket) return;
    items.value = schedList;
    localGroups.value = grpList;
    // 全量列表对账：回收已删除任务残留的孤儿未读红点
    void desktop.pruneScheduleUnread?.(schedList.map((s) => s.id));
  } catch (err) {
    if (ticket !== fetchTicket) return;
    loadError.value = err instanceof Error ? err.message : "Failed to load";
  } finally {
    if (ticket === fetchTicket) loading.value = false;
  }
}

watch(
  () => session.value?.userId,
  () => {
    items.value = [];
    void loadSchedules(false);
  },
  { immediate: true },
);

// 脉冲提示定时任务运行态变化时静默刷新列表
watch(schedulePulseTick, () => {
  void loadSchedules(true);
});

function selectTab(next: "all" | "agent" | "group"): void {
  tabFilter.value = next;
  if (queryAgentId.value || queryGroupId.value) {
    void router.replace({ name: "schedules" });
  }
}

function clearSpecificFilter(): void {
  tabFilter.value = "all";
  void router.replace({ name: "schedules" });
}

function goCreate(): void {
  const query: Record<string, string> = {};
  if (queryAgentId.value) query.agentId = queryAgentId.value;
  else if (queryGroupId.value) query.groupId = queryGroupId.value;
  void router.push({ name: "schedules-new", query });
}

function openDetail(scheduleId: string): void {
  void router.push({ name: "schedules-detail", params: { scheduleId } });
}

function isItemRunning(item: ScheduleDto): boolean {
  return item.running || runningSet.value.has(item.id);
}

function rowMenuItems(item: ScheduleDto): AppDropdownItem[] {
  return [
    { id: "edit", label: t("schedulesEdit"), icon: PencilIcon },
    {
      id: "test",
      label:
        testingIds.value.has(item.id) || isItemRunning(item)
          ? t("schedulesRunningNow")
          : t("schedulesTest"),
      icon: PlayIcon,
      disabled: testingIds.value.has(item.id) || isItemRunning(item),
    },
    {
      id: "delete",
      label: t("schedulesDelete"),
      icon: Trash2Icon,
      danger: true,
    },
  ];
}

function onRowMenu(item: ScheduleDto, id: string): void {
  if (id === "test") {
    void handleTest(item);
    return;
  }
  if (id === "edit") {
    void router.push({
      name: "schedules-edit",
      params: { scheduleId: item.id },
    });
    return;
  }
  if (id === "delete") {
    pendingDelete.value = item;
  }
}

function itemUnreadBadge(item: ScheduleDto): string {
  if (isItemRunning(item)) return "";
  return unreadLabel(readScheduleUnread(unread?.value, item.id));
}

// 列表行菜单「测试」：触发一次后进详情看结果
async function handleTest(item: ScheduleDto): Promise<void> {
  const cur = session.value;
  if (!cur || testingIds.value.has(item.id) || isItemRunning(item)) return;
  const nextSet = new Set(testingIds.value);
  nextSet.add(item.id);
  testingIds.value = nextSet;
  try {
    await api.runScheduleNow(cur.token, cur.userId, item.id, uiLocale.value);
    showToast(t("schedulesRunTriggered"), "success");
    void desktop.pullPulse?.();
    openDetail(item.id);
  } catch (err) {
    showToast(err instanceof Error ? err.message : "执行失败", "error");
  } finally {
    const cleared = new Set(testingIds.value);
    cleared.delete(item.id);
    testingIds.value = cleared;
  }
}

async function confirmDelete(): Promise<void> {
  const cur = session.value;
  const target = pendingDelete.value;
  if (!cur || !target || deleting.value) return;
  deleting.value = true;
  try {
    await api.deleteSchedule(cur.token, cur.userId, target.id, uiLocale.value);
    void desktop.clearScheduleUnread?.(target.id);
    items.value = items.value.filter((x) => x.id !== target.id);
    pendingDelete.value = null;
    showToast(t("schedulesDeletedToast"), "success");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "删除失败", "error");
  } finally {
    deleting.value = false;
  }
}

async function toggleEnabled(item: ScheduleDto, enabled: boolean): Promise<void> {
  const cur = session.value;
  if (!cur || togglingIds.value.has(item.id)) return;
  const nextSet = new Set(togglingIds.value);
  nextSet.add(item.id);
  togglingIds.value = nextSet;
  try {
    const updated = await api.updateSchedule(
      cur.token,
      cur.userId,
      item.id,
      { enabled },
      uiLocale.value,
    );
    items.value = items.value.map((x) => (x.id === item.id ? updated : x));
  } catch (err) {
    showToast(err instanceof Error ? err.message : "操作失败", "error");
  } finally {
    const after = new Set(togglingIds.value);
    after.delete(item.id);
    togglingIds.value = after;
  }
}

function statusBadgeClass(item: ScheduleDto): string {
  if (isItemRunning(item) || item.lastRunStatus === "running") {
    return "bg-accent/15 text-accent";
  }
  if (item.lastRunStatus === "failed") {
    return "bg-destructive/15 text-destructive";
  }
  return "bg-muted text-muted-foreground";
}
</script>

<template>
  <main class="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background">
    <!-- 定时任务主顶栏 -->
    <PageChromeHeader :title="t('schedulesTitle')">
      <template #actions>
        <button
          type="button"
          data-testid="schedules-create-button"
          class="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-sm font-semibold text-white outline-none transition hover:bg-accent-deep focus-visible:ring-2 focus-visible:ring-accent/40"
          @click="goCreate"
        >
          <PlusIcon class="size-4" aria-hidden="true" />
          <span>{{ t("schedulesCreateBtn") }}</span>
        </button>
      </template>
    </PageChromeHeader>

    <div class="min-h-0 flex-1 overflow-auto">
      <div class="mx-auto flex w-full max-w-4xl flex-col gap-4 px-4 py-5">
        <!-- 合盖即停温和提示条 -->
        <div
          class="flex items-start gap-2.5 rounded-xl border border-rule bg-paper px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground"
        >
          <InfoIcon class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>{{ t("schedulesNoticeBanner") }}</span>
        </div>

        <!-- 顶部分类筛选条（灰阶激活） -->
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="inline-flex items-center gap-1 rounded-lg border border-rule bg-paper p-0.5">
            <button
              type="button"
              data-testid="schedules-filter-all"
              class="min-h-7 rounded-md px-3 text-xs font-medium transition"
              :class="
                tabFilter === 'all' && !queryAgentId && !queryGroupId
                  ? 'bg-muted font-semibold text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              "
              @click="selectTab('all')"
            >
              {{ t("schedulesFilterAll") }}
            </button>
            <button
              type="button"
              data-testid="schedules-filter-agent"
              class="min-h-7 rounded-md px-3 text-xs font-medium transition"
              :class="
                tabFilter === 'agent'
                  ? 'bg-muted font-semibold text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              "
              @click="selectTab('agent')"
            >
              {{ t("schedulesFilterAgent") }}
            </button>
            <button
              type="button"
              data-testid="schedules-filter-group"
              class="min-h-7 rounded-md px-3 text-xs font-medium transition"
              :class="
                tabFilter === 'group'
                  ? 'bg-muted font-semibold text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              "
              @click="selectTab('group')"
            >
              {{ t("schedulesFilterGroup") }}
            </button>
          </div>

          <!-- 从单聊/群聊进入时的精确筛选芯片 -->
          <button
            v-if="activeScopeChipLabel"
            type="button"
            data-testid="schedules-active-scope-chip"
            class="inline-flex min-h-7 items-center gap-1.5 rounded-lg border border-rule bg-muted px-2.5 text-xs font-medium text-foreground transition hover:bg-paper"
            :title="t('schedulesFilterClear')"
            @click="clearSpecificFilter"
          >
            <span class="max-w-48 truncate">{{ activeScopeChipLabel }}</span>
            <XIcon class="size-3.5 text-muted-foreground" aria-hidden="true" />
          </button>
        </div>

        <!-- 定时任务卡片列表 -->
        <div v-if="filteredItems.length > 0" class="flex flex-col gap-2.5">
          <div
            v-for="item in filteredItems"
            :key="item.id"
            :data-testid="`schedule-row-${item.id}`"
            class="group flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-rule bg-paper p-3.5 transition hover:border-foreground/15"
            @click="openDetail(item.id)"
          >
            <div class="flex min-w-0 flex-1 items-start gap-3">
              <!-- 归属头像（单聊 Agent 或群拼图）+ 运行动画 / 完成未读红点 -->
              <div class="relative mt-0.5 shrink-0">
                <template
                  v-if="resolveScheduleTargetDisplay(item, conversations, allGroups).kind === 'group'"
                >
                  <GroupAvatar
                    :faces="resolveScheduleTargetDisplay(item, conversations, allGroups).groupFaces ?? []"
                    :user-avatar-url="session?.avatarUrl ?? ''"
                  />
                </template>
                <template v-else>
                  <AgentAvatar
                    size="md"
                    :name="resolveScheduleTargetDisplay(item, conversations, allGroups).label"
                    :avatar-url="resolveScheduleTargetDisplay(item, conversations, allGroups).avatarUrl"
                  />
                </template>
                <span
                  v-if="isItemRunning(item)"
                  class="pointer-events-none absolute -top-1 -right-1 grid size-4.5 place-items-center rounded-full bg-paper text-accent shadow-sm ring-1 ring-rule"
                  aria-hidden="true"
                >
                  <LoaderCircleIcon class="size-3 animate-spin motion-reduce:animate-none" />
                </span>
                <span
                  v-else-if="itemUnreadBadge(item)"
                  :data-testid="`schedule-row-unread-${item.id}`"
                  class="pointer-events-none absolute -top-1.5 -right-1.5 grid min-h-4.5 min-w-4.5 place-items-center rounded-full bg-destructive px-1 text-[11px] leading-none font-semibold text-white"
                  aria-hidden="true"
                >
                  {{ itemUnreadBadge(item) }}
                </span>
              </div>

              <div class="flex min-w-0 flex-1 flex-col gap-1">
                <div class="flex flex-wrap items-center gap-2">
                  <h2 class="m-0 truncate text-sm font-semibold text-foreground">
                    {{ item.title || "—" }}
                  </h2>
                  <span
                    class="inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium"
                    :class="statusBadgeClass(item)"
                  >
                    {{ formatScheduleStatusLabel(item.lastRunStatus, isItemRunning(item)) }}
                  </span>
                </div>

                <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span class="truncate font-medium text-foreground/80">
                    {{ resolveScheduleTargetDisplay(item, conversations, allGroups).label }}
                  </span>
                  <span>·</span>
                  <span>{{ formatScheduleTrigger(item.trigger) }}</span>
                  <span>·</span>
                  <span>
                    {{
                      item.enabled && item.nextRunAt
                        ? tf("schedulesNextRun", { time: formatScheduleTimestamp(item.nextRunAt) })
                        : t("schedulesNextRunPaused")
                    }}
                  </span>
                </div>

                <!-- 执行次数 + 模型摘要 + 依赖文件数 -->
                <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span data-testid="schedule-row-run-count">
                    {{ tf("schedulesRunCount", { count: item.runCount ?? 0 }) }}
                  </span>
                  <span>·</span>
                  <span data-testid="schedule-row-model" class="truncate">
                    {{ formatScheduleModelLabel(item.model, item.executionMode) }}
                  </span>
                  <template v-if="(item.files?.length ?? 0) > 0">
                    <span>·</span>
                    <span data-testid="schedule-row-files-count">
                      {{ tf("schedulesFilesCountChip", { count: item.files.length }) }}
                    </span>
                  </template>
                </div>
              </div>
            </div>

            <!-- ⋯ 菜单（测试/编辑/删除）+ 启用开关 -->
            <div class="flex shrink-0 items-center gap-1.5" @click.stop>
              <AppSwitch
                :model-value="item.enabled"
                :disabled="togglingIds.has(item.id)"
                :ariaLabel="item.enabled ? t('schedulesToggleDisable') : t('schedulesToggleEnable')"
                @update:model-value="toggleEnabled(item, $event)"
              />
              <AppDropdownMenu
                :items="rowMenuItems(item)"
                @select="onRowMenu(item, $event)"
              >
                <template #trigger>
                  <button
                    type="button"
                    :data-testid="`schedule-row-menu-${item.id}`"
                    class="grid size-8 shrink-0 place-items-center rounded-lg border-0 bg-transparent text-muted-foreground outline-none transition hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/40"
                    :aria-label="tf('schedulesManageAria', { title: item.title || item.id })"
                  >
                    <EllipsisIcon class="size-3.5" aria-hidden="true" />
                  </button>
                </template>
              </AppDropdownMenu>
            </div>
          </div>
        </div>

        <!-- 首屏骨架图占位 -->
        <div
          v-else-if="loading"
          role="status"
          aria-busy="true"
          :aria-label="t('schedulesLoading')"
          class="flex flex-col gap-2.5"
        >
          <div
            v-for="idx in 3"
            :key="idx"
            class="flex items-center justify-between gap-4 rounded-xl border border-rule bg-paper p-3.5"
          >
            <div class="flex flex-1 items-center gap-3">
              <UiSkeleton rounded="lg" class="size-8" />
              <div class="flex flex-1 flex-col gap-2">
                <UiSkeleton rounded="md" class="h-4 w-40" />
                <UiSkeleton rounded="md" class="h-3 w-64" />
              </div>
            </div>
            <UiSkeleton rounded="full" class="h-6 w-11" />
          </div>
        </div>

        <!-- 空态展示 -->
        <div
          v-else
          data-testid="schedules-empty-state"
          class="flex flex-col items-center justify-center gap-3 rounded-xl border border-rule bg-paper px-6 py-14 text-center"
        >
          <div class="grid size-11 place-items-center rounded-xl bg-muted text-muted-foreground">
            <ClockIcon class="size-5" aria-hidden="true" />
          </div>
          <h2 class="m-0 text-sm font-semibold text-foreground">
            {{
              items.length > 0
                ? t("schedulesFilterEmpty")
                : t("schedulesEmptyTitle")
            }}
          </h2>
          <p v-if="items.length === 0" class="m-0 max-w-md text-xs leading-relaxed text-muted-foreground">
            {{ t("schedulesEmptyDesc") }}
          </p>
          <button
            type="button"
            class="mt-1 inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-sm font-semibold text-white outline-none transition hover:bg-accent-deep focus-visible:ring-2 focus-visible:ring-accent/40"
            @click="goCreate"
          >
            <PlusIcon class="size-4" aria-hidden="true" />
            <span>{{ t("schedulesCreateBtn") }}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- 列表删除二次确认 -->
    <AppDialog
      :open="Boolean(pendingDelete)"
      :title="t('schedulesDeleteTitle')"
      :description="
        pendingDelete
          ? tf('schedulesDeleteBody', { title: pendingDelete.title || pendingDelete.id })
          : ''
      "
      @update:open="(open) => !open && (pendingDelete = null)"
    >
      <template #footer>
        <button
          type="button"
          class="inline-flex min-h-8 items-center rounded-lg border border-rule bg-paper px-3 text-sm font-medium text-foreground outline-none transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40"
          :disabled="deleting"
          @click="pendingDelete = null"
        >
          {{ t("cancel") }}
        </button>
        <button
          type="button"
          data-testid="schedule-list-delete-confirm"
          class="inline-flex min-h-8 items-center rounded-lg bg-destructive px-3 text-sm font-semibold text-white outline-none transition hover:opacity-90 focus-visible:ring-2 focus-visible:ring-destructive/40 disabled:opacity-45"
          :disabled="deleting"
          @click="confirmDelete"
        >
          {{ t("schedulesDelete") }}
        </button>
      </template>
    </AppDialog>
  </main>
</template>
