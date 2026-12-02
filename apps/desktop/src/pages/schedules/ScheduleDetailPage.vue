<script setup lang="ts">
import {
  FileCode2Icon,
  FileTextIcon,
  FolderOpenIcon,
  PencilIcon,
  PlayIcon,
  Trash2Icon,
} from "@lucide/vue";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import { useDesktop } from "../../app/desktop";
import { DesktopApi } from "../../shared/api/runtime";
import type { GroupRoom } from "../../shared/api/runtime/groups";
import type {
  ScheduleArtifactDto,
  ScheduleDto,
  ScheduleRunDto,
} from "../../shared/api/runtime/schedules";
import AppDialog from "../../shared/components/AppDialog.vue";
import AppSwitch from "../../shared/components/AppSwitch.vue";
import AgentAvatar from "../../shared/components/avatar/AgentAvatar.vue";
import GroupAvatar from "../../shared/components/avatar/GroupAvatar.vue";
import PageEditorHeader from "../../shared/components/PageEditorHeader.vue";
import MarkdownBody from "../../shared/components/preview/MarkdownBody.vue";
import UiSkeleton from "../../shared/components/UiSkeleton.vue";
import {
  detectDesktopPlatform,
  revealInFolderLabel,
} from "../../shared/model/ui/reveal-in-folder";
import { showToast } from "../../shared/model/ui/toast";
import { t, tf, uiLocale } from "../../shared/model/ui/ui-locale";
import {
  conversationReturnRoute,
  isScheduleFromConversation,
  withScheduleFromConversation,
} from "./model/schedule-nav";
import {
  formatFileSize,
  formatRunDuration,
  formatScheduleStatusLabel,
  formatScheduleTimestamp,
  formatScheduleTrigger,
  resolveScheduleTargetDisplay,
} from "./model/schedule-view";

const props = defineProps<{
  scheduleId?: string;
}>();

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
  setBannerSurface,
  pullPulse,
} = desktop;

const scheduleId = computed(() =>
  props.scheduleId?.trim() ||
  (typeof route.params.scheduleId === "string" ? route.params.scheduleId.trim() : ""),
);

const schedule = ref<ScheduleDto | null>(null);
const runs = ref<ScheduleRunDto[]>([]);
const selectedRunId = ref<string>("");
const localGroups = ref<GroupRoom[]>([]);
const loading = ref(true);
const loadError = ref("");
const toggling = ref(false);
const triggering = ref(false);
const confirmDeleteOpen = ref(false);
const deleting = ref(false);

const revealLabel = computed(() => revealInFolderLabel(detectDesktopPlatform()));
const allGroups = computed(() =>
  localGroups.value.length > 0 ? localGroups.value : pulseGroups.value,
);

const isRunning = computed(() => {
  if (!schedule.value) return false;
  return (
    schedule.value.running ||
    runningScheduleIds.value.includes(schedule.value.id) ||
    runs.value.some((r) => r.status === "running")
  );
});

const selectedRun = computed<ScheduleRunDto | null>(() => {
  if (runs.value.length === 0) return null;
  return runs.value.find((r) => r.id === selectedRunId.value) ?? runs.value[0] ?? null;
});

const targetDisplay = computed(() =>
  schedule.value
    ? resolveScheduleTargetDisplay(schedule.value, conversations.value, allGroups.value)
    : null,
);

// 前台正查看该任务详情页时抑制重复系统横幅，并进入即消掉该任务的完成未读红点
onMounted(() => {
  if (scheduleId.value) {
    setBannerSurface({ kind: "schedule", id: scheduleId.value });
    void desktop.clearScheduleUnread?.(scheduleId.value);
  }
});

onBeforeUnmount(() => {
  setBannerSurface(null);
});

let detailTicket = 0;
// 创建页「创建并测试」跳转带 ?test=1，详情加载后自动触发一次
let autoTestConsumed = false;

async function loadDetail(silent = false): Promise<void> {
  const cur = session.value;
  const id = scheduleId.value;
  if (!cur || !id) {
    loading.value = false;
    return;
  }
  const ticket = ++detailTicket;
  if (!silent) {
    loading.value = true;
    loadError.value = "";
  }
  try {
    const [sched, runList, grpList] = await Promise.all([
      api.getSchedule(cur.token, cur.userId, id, uiLocale.value),
      api.listScheduleRuns(cur.token, cur.userId, id, 50, uiLocale.value),
      api.listGroups(cur.token, cur.userId).catch(() => pulseGroups.value),
    ]);
    if (ticket !== detailTicket) return;
    schedule.value = sched;
    runs.value = runList;
    localGroups.value = grpList;
    if (!selectedRunId.value || !runList.some((r) => r.id === selectedRunId.value)) {
      selectedRunId.value = runList[0]?.id ?? "";
    }
    // 从创建页「创建并测试」带入 ?test=1：首屏加载完自动触发一次，并清掉 query 避免刷新重复跑
    if (
      !silent &&
      !autoTestConsumed &&
      route.query.test === "1" &&
      sched &&
      !sched.running
    ) {
      autoTestConsumed = true;
      void router.replace({
        name: "schedules-detail",
        params: { scheduleId: id },
      });
      void handleRunNow();
    }
  } catch (err) {
    if (ticket !== detailTicket) return;
    loadError.value = err instanceof Error ? err.message : "加载失败";
  } finally {
    if (ticket === detailTicket) loading.value = false;
  }
}

watch(
  [() => session.value?.userId, scheduleId],
  ([, id]) => {
    schedule.value = null;
    runs.value = [];
    selectedRunId.value = "";
    autoTestConsumed = false;
    if (id) {
      setBannerSurface({ kind: "schedule", id });
      void desktop.clearScheduleUnread?.(id);
    }
    void loadDetail(false);
  },
  { immediate: true },
);

watch(schedulePulseTick, () => {
  void loadDetail(true);
});

// 运行期间局部轮询详情，并在运行收尾瞬间拉取脉冲，保证后台及时弹系统通知、前台及时静默消化
let localPollTimer: ReturnType<typeof setInterval> | undefined;
watch(
  isRunning,
  (running, wasRunning) => {
    if (localPollTimer) {
      clearInterval(localPollTimer);
      localPollTimer = undefined;
    }
    if (running) {
      localPollTimer = setInterval(() => {
        void loadDetail(true);
      }, 1500);
    } else if (wasRunning) {
      void pullPulse?.();
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  if (localPollTimer) clearInterval(localPollTimer);
});

function goBack(): void {
  // 从会话互动列进来：返回对话区，而不是全页任务列表
  if (isScheduleFromConversation(route.query)) {
    void router.push(conversationReturnRoute());
    return;
  }
  void router.push({ name: "schedules" });
}

function goEdit(): void {
  if (!schedule.value) return;
  const query = isScheduleFromConversation(route.query)
    ? withScheduleFromConversation()
    : {};
  void router.push({
    name: "schedules-edit",
    params: { scheduleId: schedule.value.id },
    query,
  });
}

async function handleToggle(enabled: boolean): Promise<void> {
  const cur = session.value;
  if (!cur || !schedule.value || toggling.value) return;
  toggling.value = true;
  try {
    schedule.value = await api.updateSchedule(
      cur.token,
      cur.userId,
      schedule.value.id,
      { enabled },
      uiLocale.value,
    );
  } catch (err) {
    showToast(err instanceof Error ? err.message : "操作失败", "error");
  } finally {
    toggling.value = false;
  }
}

async function handleRunNow(): Promise<void> {
  const cur = session.value;
  if (!cur || !schedule.value || triggering.value || isRunning.value) return;
  triggering.value = true;
  try {
    const run = await api.runScheduleNow(
      cur.token,
      cur.userId,
      schedule.value.id,
      uiLocale.value,
    );
    runs.value = [run, ...runs.value.filter((r) => r.id !== run.id)];
    selectedRunId.value = run.id;
    schedule.value = { ...schedule.value, running: true, lastRunStatus: "running" };
    showToast(t("schedulesRunTriggered"), "success");
    void pullPulse();
  } catch (err) {
    showToast(err instanceof Error ? err.message : "执行失败", "error");
  } finally {
    triggering.value = false;
  }
}

async function confirmDelete(): Promise<void> {
  const cur = session.value;
  if (!cur || !schedule.value || deleting.value) return;
  deleting.value = true;
  const targetId = schedule.value.id;
  try {
    await api.deleteSchedule(cur.token, cur.userId, targetId, uiLocale.value);
    void desktop.clearScheduleUnread?.(targetId);
    confirmDeleteOpen.value = false;
    showToast(t("schedulesDeletedToast"), "success");
    await router.replace({ name: "schedules" });
  } catch (err) {
    showToast(err instanceof Error ? err.message : "删除失败", "error");
  } finally {
    deleting.value = false;
  }
}

function revealArtifact(art: ScheduleArtifactDto): void {
  const bridge = typeof window !== "undefined" ? window.agentUp : undefined;
  if (typeof bridge?.revealInFolder === "function") {
    void bridge.revealInFolder(art.fullPath);
  }
}

function openArtifact(art: ScheduleArtifactDto): void {
  const bridge = typeof window !== "undefined" ? window.agentUp : undefined;
  if (typeof bridge?.openHostPath === "function") {
    void bridge.openHostPath(art.fullPath);
  } else if (typeof bridge?.openPath === "function") {
    void bridge.openPath(art.fullPath);
  }
}

function runStatusBadgeClass(status: ScheduleRunDto["status"]): string {
  if (status === "running") return "bg-accent/15 text-accent";
  if (status === "failed") return "bg-destructive/15 text-destructive";
  return "bg-muted text-muted-foreground";
}
</script>

<template>
  <main class="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background">
    <!-- 详情页顶栏：返回列表 + 立即执行 / 编辑 / 删除操作 -->
    <PageEditorHeader :title="schedule?.title || t('schedulesTitle')" @back="goBack">
      <template v-if="schedule" #actions>
        <!-- 测试运行为次要操作：灰阶描边，不用 accent 主按钮黄/橙 -->
        <button
          type="button"
          data-testid="schedule-run-now-button"
          class="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-rule bg-paper px-3 text-sm font-medium text-foreground outline-none transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-45"
          :disabled="triggering || isRunning"
          @click="handleRunNow"
        >
          <PlayIcon class="size-3.5" aria-hidden="true" />
          <span>{{ isRunning ? t("schedulesRunningNow") : t("schedulesRunNow") }}</span>
        </button>
        <button
          type="button"
          data-testid="schedule-edit-button"
          class="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-rule bg-paper px-3 text-sm font-medium text-foreground outline-none transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40"
          @click="goEdit"
        >
          <PencilIcon class="size-3.5" aria-hidden="true" />
          <span>{{ t("schedulesEdit") }}</span>
        </button>
        <button
          type="button"
          data-testid="schedule-delete-button"
          class="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-rule bg-paper px-3 text-sm font-medium text-destructive outline-none transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40"
          @click="confirmDeleteOpen = true"
        >
          <Trash2Icon class="size-3.5" aria-hidden="true" />
          <span>{{ t("schedulesDelete") }}</span>
        </button>
      </template>
    </PageEditorHeader>

    <div class="min-h-0 flex-1 overflow-auto">
      <div class="mx-auto flex w-full max-w-5xl flex-col gap-5 px-4 py-5">
        <!-- 详情骨架屏 -->
        <div
          v-if="loading && !schedule"
          role="status"
          aria-busy="true"
          :aria-label="t('schedulesLoading')"
          class="flex flex-col gap-4"
        >
          <div class="flex flex-col gap-3 rounded-xl border border-rule bg-paper p-4">
            <UiSkeleton rounded="md" class="h-5 w-48" />
            <UiSkeleton rounded="md" class="h-4 w-72" />
            <UiSkeleton rounded="lg" class="h-16 w-full" />
          </div>
          <div class="grid gap-4 md:grid-cols-[16rem_minmax(0,1fr)]">
            <UiSkeleton rounded="xl" class="h-56 w-full" />
            <UiSkeleton rounded="xl" class="h-56 w-full" />
          </div>
        </div>

        <!-- 错误回退提示 -->
        <div
          v-else-if="!schedule"
          class="rounded-xl border border-rule bg-paper p-6 text-center text-sm text-muted-foreground"
        >
          {{ loadError || t("schedulesEmptyTitle") }}
        </div>

        <template v-else>
          <!-- 上半区：任务配置概览卡片 -->
          <section class="flex flex-col gap-3.5 rounded-xl border border-rule bg-paper p-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div class="flex min-w-0 items-center gap-3">
                <template v-if="targetDisplay?.kind === 'group'">
                  <GroupAvatar
                    :faces="targetDisplay.groupFaces ?? []"
                    :user-avatar-url="session?.avatarUrl ?? ''"
                  />
                </template>
                <template v-else-if="targetDisplay">
                  <AgentAvatar
                    size="md"
                    :name="targetDisplay.label"
                    :avatar-url="targetDisplay.avatarUrl"
                  />
                </template>
                <div class="flex min-w-0 flex-col">
                  <span class="truncate text-sm font-semibold text-foreground">
                    {{ targetDisplay?.label }}
                  </span>
                  <span class="text-xs text-muted-foreground">
                    {{ formatScheduleTrigger(schedule.trigger) }} ·
                    {{
                      schedule.enabled && schedule.nextRunAt
                        ? tf("schedulesNextRun", {
                            time: formatScheduleTimestamp(schedule.nextRunAt),
                          })
                        : t("schedulesNextRunPaused")
                    }}
                  </span>
                </div>
              </div>

              <div class="flex items-center gap-2.5">
                <span class="text-xs text-muted-foreground">
                  {{ schedule.enabled ? t("schedulesEnabled") : t("schedulesPaused") }}
                </span>
                <AppSwitch
                  :model-value="schedule.enabled"
                  :disabled="toggling"
                  :ariaLabel="
                    schedule.enabled ? t('schedulesToggleDisable') : t('schedulesToggleEnable')
                  "
                  @update:model-value="handleToggle"
                />
              </div>
            </div>

            <!-- 纯脚本直跑模式命令块 / AI 任务指令原文 -->
            <div
              v-if="schedule.executionMode === 'script' && schedule.command"
              data-testid="schedule-detail-command"
              class="flex flex-col gap-1.5 rounded-lg border border-rule bg-background px-3.5 py-2.5"
            >
              <div class="flex items-center gap-2">
                <span class="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                  {{ t("schedulesModeScriptBadge") }}
                </span>
                <span class="text-[11px] text-muted-foreground">
                  {{ t("schedulesFieldCommand") }}
                </span>
              </div>
              <code class="block whitespace-pre-wrap break-all font-mono text-xs text-foreground">
                {{ schedule.command }}
              </code>
            </div>

            <div
              v-if="schedule.prompt || schedule.executionMode !== 'script'"
              class="rounded-lg border border-rule bg-background px-3.5 py-2.5"
            >
              <p class="m-0 whitespace-pre-wrap text-xs leading-relaxed text-foreground/90">
                {{ schedule.prompt }}
              </p>
            </div>

            <!-- 任务依赖文件列表（存在绑定文件时展示） -->
            <div
              v-if="(schedule.files?.length ?? 0) > 0"
              data-testid="schedule-detail-files"
              class="flex flex-col gap-2 border-t border-rule pt-3"
            >
              <span class="text-xs font-semibold text-muted-foreground">
                {{ t("schedulesDetailFiles") }}
              </span>
              <div class="flex flex-col gap-1.5">
                <div
                  v-for="file in schedule.files"
                  :key="file.path"
                  :data-testid="`schedule-detail-file-${file.path}`"
                  class="flex items-center justify-between gap-3 rounded-lg border border-rule bg-background px-3 py-2"
                >
                  <div class="flex min-w-0 items-center gap-2">
                    <FileCode2Icon class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span class="truncate font-mono text-xs font-medium text-foreground">
                      ATTACHMENTS/{{ file.path }}
                    </span>
                    <span class="shrink-0 text-[11px] text-muted-foreground">
                      {{ formatFileSize(file.size) }}
                    </span>
                  </div>
                  <div class="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      class="inline-flex min-h-7 items-center gap-1 rounded-md border border-rule bg-paper px-2 text-xs text-foreground transition hover:bg-muted"
                      @click="openArtifact(file)"
                    >
                      {{ t("schedulesOpenFile") }}
                    </button>
                    <button
                      type="button"
                      class="inline-flex min-h-7 items-center gap-1 rounded-md border border-rule bg-paper px-2 text-xs text-foreground transition hover:bg-muted"
                      :title="revealLabel"
                      @click="revealArtifact(file)"
                    >
                      <FolderOpenIcon class="size-3.5" aria-hidden="true" />
                      <span>{{ revealLabel }}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <!-- 下半区：历史运行记录与选中记录详情 -->
          <section class="flex flex-col gap-3">
            <h2 class="m-0 text-sm font-semibold text-foreground">
              {{ t("schedulesDetailRuns") }}
            </h2>

            <!-- 尚无历史运行记录 -->
            <div
              v-if="runs.length === 0"
              data-testid="schedule-runs-empty"
              class="rounded-xl border border-rule bg-paper px-6 py-10 text-center text-xs text-muted-foreground"
            >
              {{ t("schedulesRunsEmpty") }}
            </div>

            <!-- 左侧时间线列表 + 右侧结果与产物面板 -->
            <div v-else class="grid gap-4 md:grid-cols-[17rem_minmax(0,1fr)]">
              <!-- Runs 列表（灰阶激活 bg-muted） -->
              <div class="flex flex-col gap-1.5 rounded-xl border border-rule bg-paper p-2">
                <button
                  v-for="run in runs"
                  :key="run.id"
                  type="button"
                  :data-testid="`schedule-run-item-${run.id}`"
                  class="flex flex-col gap-1 rounded-lg px-3 py-2.5 text-left transition"
                  :class="
                    selectedRun?.id === run.id
                      ? 'bg-muted text-foreground'
                      : 'text-foreground hover:bg-muted/60'
                  "
                  @click="selectedRunId = run.id"
                >
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-xs font-medium">
                      {{ formatScheduleTimestamp(run.startedAt) }}
                    </span>
                    <span
                      class="rounded-md px-1.5 py-0.5 text-[11px] font-medium"
                      :class="runStatusBadgeClass(run.status)"
                    >
                      {{ formatScheduleStatusLabel(run.status) }}
                    </span>
                  </div>
                  <div class="flex items-center gap-2 text-[11px] text-muted-foreground">
                    <span>
                      {{
                        run.triggerSource === "manual"
                          ? t("schedulesRunSourceManual")
                          : t("schedulesRunSourceTimer")
                      }}
                    </span>
                    <span v-if="formatRunDuration(run.startedAt, run.finishedAt)">
                      · {{ tf("schedulesRunDuration", { duration: formatRunDuration(run.startedAt, run.finishedAt) }) }}
                    </span>
                  </div>
                </button>
              </div>

              <!-- 选中 Run 终态摘要与 ARTIFACT 产物 -->
              <div
                v-if="selectedRun"
                data-testid="schedule-run-detail"
                class="flex min-w-0 flex-col gap-4 rounded-xl border border-rule bg-bubble p-4"
              >
                <div class="flex flex-wrap items-center justify-between gap-2 border-b border-rule pb-3">
                  <div class="flex items-center gap-2">
                    <span
                      class="rounded-md px-2 py-0.5 text-xs font-medium"
                      :class="runStatusBadgeClass(selectedRun.status)"
                    >
                      {{ formatScheduleStatusLabel(selectedRun.status) }}
                    </span>
                    <span class="text-xs text-muted-foreground">
                      {{ formatScheduleTimestamp(selectedRun.startedAt) }}
                    </span>
                  </div>
                  <span v-if="selectedRun.modelRef" class="text-xs text-muted-foreground">
                    {{
                      tf("schedulesRunModel", {
                        model: `${selectedRun.modelRef.templateId} / ${selectedRun.modelRef.modelId}`,
                      })
                    }}
                  </span>
                  <span
                    v-else-if="schedule.executionMode === 'script'"
                    class="rounded bg-muted px-2 py-0.5 text-[11px] font-medium text-foreground"
                  >
                    {{ t("schedulesModeScriptBadge") }}
                  </span>
                </div>

                <!-- 错误原因提示 -->
                <div
                  v-if="selectedRun.error"
                  class="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
                >
                  {{ selectedRun.error }}
                </div>

                <!-- 终态 Markdown 回复摘要 -->
                <div class="flex flex-col gap-2">
                  <h3 class="m-0 text-xs font-semibold text-muted-foreground">
                    {{ t("schedulesRunSummary") }}
                  </h3>
                  <div v-if="selectedRun.summary" class="text-sm text-foreground">
                    <MarkdownBody :source="selectedRun.summary" />
                  </div>
                  <p v-else class="m-0 text-xs text-muted-foreground">
                    {{ t("schedulesRunNoSummary") }}
                  </p>
                </div>

                <!-- ARTIFACT 产物文件列表 -->
                <div class="flex flex-col gap-2 border-t border-rule pt-3">
                  <h3 class="m-0 text-xs font-semibold text-muted-foreground">
                    {{ t("schedulesRunArtifacts") }}
                  </h3>
                  <div
                    v-if="selectedRun.artifacts.length === 0"
                    class="text-xs text-muted-foreground"
                  >
                    {{ t("schedulesRunNoArtifacts") }}
                  </div>
                  <div v-else class="flex flex-col gap-1.5">
                    <div
                      v-for="art in selectedRun.artifacts"
                      :key="art.path"
                      class="flex items-center justify-between gap-3 rounded-lg border border-rule bg-paper px-3 py-2"
                    >
                      <div class="flex min-w-0 items-center gap-2">
                        <FileTextIcon class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span class="truncate text-xs font-medium text-foreground">
                          {{ art.path }}
                        </span>
                        <span class="shrink-0 text-[11px] text-muted-foreground">
                          {{ formatFileSize(art.size) }}
                        </span>
                      </div>
                      <div class="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          class="inline-flex min-h-7 items-center gap-1 rounded-md border border-rule bg-bubble px-2 text-xs text-foreground transition hover:bg-muted"
                          @click="openArtifact(art)"
                        >
                          {{ t("schedulesOpenFile") }}
                        </button>
                        <button
                          type="button"
                          class="inline-flex min-h-7 items-center gap-1 rounded-md border border-rule bg-bubble px-2 text-xs text-foreground transition hover:bg-muted"
                          :title="revealLabel"
                          @click="revealArtifact(art)"
                        >
                          <FolderOpenIcon class="size-3.5" aria-hidden="true" />
                          <span>{{ revealLabel }}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </template>
      </div>
    </div>

    <!-- 删除任务确认对话框 -->
    <AppDialog
      :open="confirmDeleteOpen"
      :title="t('schedulesDeleteTitle')"
      :description="tf('schedulesDeleteBody', { title: schedule?.title ?? '' })"
      @update:open="confirmDeleteOpen = $event"
    >
      <template #footer>
        <button
          type="button"
          class="min-h-8 rounded-lg border border-rule px-3 text-sm font-medium transition hover:bg-paper-deep"
          @click="confirmDeleteOpen = false"
        >
          {{ t("cancel") }}
        </button>
        <button
          type="button"
          data-testid="schedule-confirm-delete-button"
          class="min-h-8 rounded-lg bg-destructive px-3 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
          :disabled="deleting"
          @click="confirmDelete"
        >
          {{ t("schedulesDelete") }}
        </button>
      </template>
    </AppDialog>
  </main>
</template>
