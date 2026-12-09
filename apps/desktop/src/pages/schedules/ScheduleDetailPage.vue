<script setup lang="ts">
import {
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  DownloadIcon,
  EllipsisIcon,
  FileTextIcon,
  FolderOpenIcon,
  MessageSquareIcon,
  PencilIcon,
  PlayIcon,
  RadarIcon,
  TerminalIcon,
  Trash2Icon,
} from "@lucide/vue";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from "reka-ui";
import { computed, onBeforeUnmount, onMounted, ref, watch, type Component } from "vue";
import { useRoute, useRouter } from "vue-router";

import { useDesktop } from "../../app/desktop";
import { DesktopApi } from "../../shared/api/runtime";
import type { GroupRoom } from "../../shared/api/runtime/groups";
import type {
  ScheduleArtifactDto,
  ScheduleDto,
  ScheduleLaunchTargetDto,
  ScheduleProbeDto,
  ScheduleRunDto,
  ScheduleTriggerDto,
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
import { setPendingComposerInject } from "../conversation/model/composer/pending-composer-inject";
import {
  conversationReturnRoute,
  isScheduleFromConversation,
  withScheduleFromConversation,
} from "./model/schedule-nav";
import { humanizeJsonSummary, looksLikeJsonSummary } from "./model/run-summary-display";
import { buildTaskInjectText } from "./model/task-inject-text";
import {
  formatFileSize,
  formatRunDuration,
  formatScheduleProbeOutcomeLabel,
  formatScheduleProbeSkipReasonLabel,
  formatScheduleRunLabel,
  formatScheduleTimestamp,
  parseTriggerToPreset,
  resolveScheduleTargetDisplay,
  scheduleHasConditionTrigger,
} from "./model/schedule-view";

/** 配置流节点：触发 / 执行类型，一眼可读；归属在左侧 meta */
type FlowNode = {
  id: string;
  kind: "trigger" | "executor";
  icon: Component;
  label: string;
  hint: string;
};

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
  openAgentChat,
} = desktop;

/** Approval 式运行下拉：仅模型型可进所属会话 */
const runMenuOpen = ref(false);
const canRunInThread = computed(
  () => schedule.value != null && (schedule.value.executionMode ?? "agent") !== "script",
);

const scheduleId = computed(() =>
  props.scheduleId?.trim() ||
  (typeof route.params.scheduleId === "string" ? route.params.scheduleId.trim() : ""),
);

const schedule = ref<ScheduleDto | null>(null);
const runs = ref<ScheduleRunDto[]>([]);
const probes = ref<ScheduleProbeDto[]>([]);
const selectedRunId = ref<string>("");
const selectedProbeId = ref<string>("");
/** 详情下半区：执行 run 历史 / 条件探针日志 */
const logSection = ref<"runs" | "probes">("runs");
const localGroups = ref<GroupRoom[]>([]);
const loading = ref(true);
const loadError = ref("");
const toggling = ref(false);
const triggering = ref(false);
const confirmDeleteOpen = ref(false);
const deleting = ref(false);
const exporting = ref(false);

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

const hasConditionTrigger = computed(() => scheduleHasConditionTrigger(schedule.value));

const selectedProbe = computed<ScheduleProbeDto | null>(() => {
  if (probes.value.length === 0) return null;
  return probes.value.find((p) => p.id === selectedProbeId.value) ?? probes.value[0] ?? null;
});

const targetDisplay = computed(() =>
  schedule.value
    ? resolveScheduleTargetDisplay(schedule.value, conversations.value, allGroups.value)
    : null,
);

/** 触发器短标签：只标类型，不写表达式/命令正文 */
function triggerFlowLabel(tr: ScheduleTriggerDto): { label: string; hint: string; icon: Component } {
  if (tr.kind === "manual") {
    return {
      label: t("schedulesTriggerManualOnly"),
      hint: t("schedulesSectionTrigger"),
      icon: ClockIcon,
    };
  }
  if (tr.kind === "condition") {
    return {
      label: t("schedulesFlowCondition"),
      hint: t("schedulesSectionTrigger"),
      icon: RadarIcon,
    };
  }
  if (tr.kind === "interval") {
    return {
      label: t("schedulesFlowInterval"),
      hint: t("schedulesSectionTrigger"),
      icon: ClockIcon,
    };
  }
  const preset = parseTriggerToPreset(tr).preset;
  if (preset === "daily") {
    return { label: t("schedulesFlowDaily"), hint: t("schedulesSectionTrigger"), icon: ClockIcon };
  }
  if (preset === "weekly") {
    return { label: t("schedulesFlowWeekly"), hint: t("schedulesSectionTrigger"), icon: ClockIcon };
  }
  return { label: t("schedulesFlowCron"), hint: t("schedulesSectionTrigger"), icon: ClockIcon };
}

/** 上半区串联节点：触发（可多个 OR）→ 执行 → 归属 */
const flowStages = computed(() => {
  const cur = schedule.value;
  if (!cur) return [] as FlowNode[][];
  const triggers = (cur.triggers?.length ? cur.triggers : [cur.trigger]).filter(Boolean);
  const triggerNodes: FlowNode[] = triggers.map((tr, index) => {
    const meta = triggerFlowLabel(tr);
    return {
      id: `trigger-${index}`,
      kind: "trigger",
      icon: meta.icon,
      label: meta.label,
      hint: meta.hint,
    };
  });
  const isScript = (cur.executionMode ?? "agent") === "script";
  const executorNode: FlowNode = {
    id: "executor",
    kind: "executor",
    icon: isScript ? TerminalIcon : BotIcon,
    label: isScript ? t("schedulesFlowCode") : t("schedulesFlowModel"),
    hint: t("schedulesSectionExecutor"),
  };
  // 归属已在左侧 meta（头像/名称），流程只标触发类型 → 执行类型
  return [triggerNodes, [executorNode]];
});

const nextRunLabel = computed(() => {
  const cur = schedule.value;
  if (!cur) return "";
  if (!cur.enabled) return t("schedulesNextRunPaused");
  if (cur.nextRunAt) {
    return tf("schedulesNextRun", { time: formatScheduleTimestamp(cur.nextRunAt) });
  }
  if (cur.conditionNextAt) {
    return tf("schedulesNextRun", { time: formatScheduleTimestamp(cur.conditionNextAt) });
  }
  return t("schedulesNextRunPaused");
});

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
    // 有条件触发器时顺带拉探针；切到探针段或 silent 刷新时保持最新
    if (scheduleHasConditionTrigger(sched)) {
      try {
        const probeList = await api.listScheduleProbes(
          cur.token,
          cur.userId,
          id,
          50,
          uiLocale.value,
        );
        if (ticket !== detailTicket) return;
        probes.value = probeList;
        if (!selectedProbeId.value || !probeList.some((p) => p.id === selectedProbeId.value)) {
          selectedProbeId.value = probeList[0]?.id ?? "";
        }
      } catch {
        if (ticket !== detailTicket) return;
        probes.value = [];
      }
    } else {
      probes.value = [];
      selectedProbeId.value = "";
      if (logSection.value === "probes") logSection.value = "runs";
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
    probes.value = [];
    selectedRunId.value = "";
    selectedProbeId.value = "";
    logSection.value = "runs";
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

/** 把任务摘要预填进所属会话 Composer，方便用对话继续改（不自动发送） */
function improveInChat(): void {
  const cur = schedule.value;
  if (!cur) return;
  const text = buildTaskInjectText(cur);
  const surface = cur.linkedSurfaces?.[0];
  if (surface?.type === "group") {
    setPendingComposerInject({ kind: "group", groupId: surface.groupId }, text);
    void router.push({ name: "conversation", query: { group: surface.groupId } });
    return;
  }
  const agentId = surface?.type === "agent" ? surface.agentId : "personal-assistant";
  setPendingComposerInject({ kind: "agent", agentId }, text);
  const agent = conversations.value.find((item) => item.agentId === agentId);
  if (agent) openAgentChat(agent);
  void router.push({ name: "conversation" });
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

/** 手动运行：默认独立工作区；下拉可选投递所属会话（仅模型型） */
async function handleRunNow(launchTarget: ScheduleLaunchTargetDto = "isolated"): Promise<void> {
  const cur = session.value;
  if (!cur || !schedule.value || triggering.value || isRunning.value) return;
  if (launchTarget === "thread" && !canRunInThread.value) return;
  triggering.value = true;
  runMenuOpen.value = false;
  const surface = schedule.value.linkedSurfaces?.[0];
  try {
    const run = await api.runScheduleNow(
      cur.token,
      cur.userId,
      schedule.value.id,
      uiLocale.value,
      launchTarget,
    );
    runs.value = [run, ...runs.value.filter((r) => r.id !== run.id)];
    selectedRunId.value = run.id;
    schedule.value = { ...schedule.value, running: true, lastRunStatus: "running" };
    showToast(
      launchTarget === "thread" ? t("schedulesRunThreadTriggered") : t("schedulesRunTriggered"),
      "success",
    );
    void pullPulse();
    // thread：跳到所属会话，方便用户看到刚投递的那一轮
    if (launchTarget === "thread") {
      if (surface?.type === "group") {
        void router.push({ name: "conversation", query: { group: surface.groupId } });
      } else {
        const agentId = surface?.type === "agent" ? surface.agentId : "";
        const agent = conversations.value.find((item) => item.agentId === agentId);
        if (agent) openAgentChat(agent);
        void router.push({ name: "conversation" });
      }
    }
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

/** 导出可移植任务包：浏览器下载 .task-template.zip，不经过远端市场。 */
async function exportTemplate(): Promise<void> {
  const cur = session.value;
  const current = schedule.value;
  if (!cur || !current || exporting.value) return;
  exporting.value = true;
  try {
    const packed = await api.exportTaskTemplate(cur.token, cur.userId, current.id, uiLocale.value);
    const fileCount = packed.fileCount;
    const blob = new Blob([packed.bytes], { type: "application/zip" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const fileStem = (packed.title || current.title || current.id)
      .replace(/[\\/:*?"<>|]+/g, "-")
      .trim() || "task-template";
    link.href = url;
    link.download = `${fileStem}.task-template.zip`;
    link.click();
    URL.revokeObjectURL(url);
    // 导出包已含 home 依赖文件；toast 提示份数，避免以为只下了空配置
    showToast(
      fileCount > 0
        ? tf("schedulesTemplateExportedWithFiles", { count: String(fileCount) })
        : t("schedulesTemplateExported"),
      "success",
    );
  } catch (err) {
    showToast(err instanceof Error ? err.message : t("schedulesTemplateExportFailed"), "error");
  } finally {
    exporting.value = false;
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

function probeOutcomeBadgeClass(outcome: ScheduleProbeDto["outcome"]): string {
  if (outcome === "fired") return "bg-muted text-foreground";
  if (outcome === "error") return "bg-destructive/15 text-destructive";
  if (outcome === "skipped_busy") return "bg-muted text-muted-foreground";
  return "bg-muted text-muted-foreground";
}

function runStatusBadgeClass(run: Pick<ScheduleRunDto, "status" | "outcome">): string {
  if (run.status === "running") return "bg-accent/15 text-accent";
  // 需要看看：有输出但不是框架失败，不用红色
  if (run.outcome === "attention") return "bg-muted text-foreground";
  if (run.outcome === "failed" || (run.outcome == null && run.status === "failed")) {
    return "bg-destructive/15 text-destructive";
  }
  return "bg-muted text-muted-foreground";
}
</script>

<template>
  <main class="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background">
    <!-- 详情页顶栏：返回 + 测试运行 / 编辑 / 删除 -->
    <PageEditorHeader :title="schedule?.title || t('schedulesTitle')" @back="goBack">
      <template v-if="schedule" #actions>
        <!-- 测试运行：Approval 式主按钮（独立工作区）+ 模型型可下拉进所属会话 -->
        <div
          class="flex overflow-hidden rounded-lg border border-rule bg-paper"
          :class="triggering || isRunning ? 'opacity-45' : ''"
        >
          <button
            type="button"
            data-testid="schedule-run-now-button"
            class="inline-flex min-h-8 items-center gap-1.5 px-3 text-sm font-medium text-foreground outline-none transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40 disabled:pointer-events-none"
            :disabled="triggering || isRunning"
            @click="handleRunNow('isolated')"
          >
            <PlayIcon class="size-3.5" aria-hidden="true" />
            <span>{{ isRunning ? t("schedulesRunningNow") : t("schedulesRunNow") }}</span>
          </button>
          <DropdownMenuRoot v-if="canRunInThread" v-model:open="runMenuOpen">
            <DropdownMenuTrigger
              data-testid="schedule-run-now-menu"
              class="app-no-drag inline-flex min-h-8 w-8 items-center justify-center border-l border-rule text-muted-foreground outline-none transition hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/40 disabled:pointer-events-none"
              :disabled="triggering || isRunning"
              :aria-label="t('schedulesRunMore')"
              @keydown.enter.prevent.stop
            >
              <ChevronDownIcon
                class="size-3.5 transition"
                :class="runMenuOpen ? 'rotate-180' : ''"
                aria-hidden="true"
              />
            </DropdownMenuTrigger>
            <DropdownMenuPortal>
              <DropdownMenuContent
                align="end"
                :side-offset="6"
                class="app-no-drag z-50 min-w-44 rounded-lg border border-rule bg-paper p-1 text-foreground shadow-md"
              >
                <DropdownMenuItem
                  class="flex min-h-8 cursor-pointer items-center rounded-md px-2 text-sm outline-none transition data-[highlighted]:bg-muted"
                  @select="handleRunNow('isolated')"
                >
                  {{ t("schedulesRunInIsolated") }}
                </DropdownMenuItem>
                <DropdownMenuItem
                  data-testid="schedule-run-in-thread"
                  class="flex min-h-8 cursor-pointer items-center rounded-md px-2 text-sm outline-none transition data-[highlighted]:bg-muted"
                  @select="handleRunNow('thread')"
                >
                  {{ t("schedulesRunInThread") }}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenuPortal>
          </DropdownMenuRoot>
        </div>
        <!-- 让 Agent 修改：注入归属会话 Composer，不自动发送 -->
        <button
          type="button"
          data-testid="schedule-improve-in-chat"
          class="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-rule bg-paper px-3 text-sm font-medium text-foreground outline-none transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40"
          @click="improveInChat"
        >
          <MessageSquareIcon class="size-3.5" aria-hidden="true" />
          <span>{{ t("schedulesImproveInChat") }}</span>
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
        <!-- 更多：导出自动任务 / 删除 -->
        <DropdownMenuRoot>
          <DropdownMenuTrigger
            data-testid="schedule-more-menu"
            class="app-no-drag inline-flex min-h-8 w-8 items-center justify-center rounded-lg border border-rule bg-paper text-muted-foreground outline-none transition hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/40"
            :aria-label="t('schedulesMoreActions')"
          >
            <EllipsisIcon class="size-3.5" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent
              align="end"
              :side-offset="6"
              class="app-no-drag z-50 min-w-40 rounded-lg border border-rule bg-paper p-1 text-foreground shadow-md"
            >
              <DropdownMenuItem
                data-testid="schedule-export-template-button"
                class="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm outline-none transition data-[highlighted]:bg-muted data-[disabled]:opacity-50"
                :disabled="exporting"
                @select="exportTemplate"
              >
                <DownloadIcon class="size-3.5 shrink-0" aria-hidden="true" />
                <span>{{
                  exporting ? t("schedulesTemplateExporting") : t("schedulesTemplateExport")
                }}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                data-testid="schedule-delete-button"
                class="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm text-destructive outline-none transition data-[highlighted]:bg-muted"
                @select="confirmDeleteOpen = true"
              >
                <Trash2Icon class="size-3.5 shrink-0" aria-hidden="true" />
                <span>{{ t("schedulesDelete") }}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenuRoot>
      </template>
    </PageEditorHeader>

    <!-- 内容区：上半概览定高，下半历史主从分栏吃满剩余视口 -->
    <div class="min-h-0 flex-1 overflow-hidden">
      <div class="mx-auto flex h-full w-full max-w-6xl flex-col gap-6 px-5 py-5">
        <!-- 详情骨架屏 -->
        <div
          v-if="loading && !schedule"
          role="status"
          aria-busy="true"
          :aria-label="t('schedulesLoading')"
          class="flex min-h-0 flex-1 flex-col gap-6"
        >
          <div
            class="flex shrink-0 flex-col gap-3 rounded-xl border border-rule bg-paper px-3.5 py-3 md:flex-row md:items-center md:gap-4"
          >
            <div class="flex items-center gap-3 md:w-44">
              <UiSkeleton rounded="full" class="size-10" />
              <div class="flex flex-col gap-2">
                <UiSkeleton rounded="md" class="h-4 w-24" />
                <UiSkeleton rounded="md" class="h-3 w-28" />
              </div>
            </div>
            <div class="flex min-w-0 flex-1 gap-1.5">
              <UiSkeleton rounded="lg" class="h-11 flex-1" />
              <UiSkeleton rounded="lg" class="h-11 flex-1" />
              <UiSkeleton rounded="lg" class="h-11 flex-1" />
            </div>
            <UiSkeleton rounded="lg" class="h-8 w-28 shrink-0 self-end md:self-center" />
          </div>
          <div class="grid min-h-0 flex-1 gap-3 md:grid-cols-[18rem_minmax(0,1fr)]">
            <UiSkeleton rounded="xl" class="h-full min-h-40 w-full" />
            <UiSkeleton rounded="xl" class="h-full min-h-40 w-full" />
          </div>
        </div>

        <!-- 错误回退提示 -->
        <div
          v-else-if="!schedule"
          class="rounded-xl border border-rule bg-paper px-6 py-12 text-center text-sm text-muted-foreground"
        >
          {{ loadError || t("schedulesEmptyTitle") }}
        </div>

        <template v-else>
          <!-- 上半区：左归属 · 中均分类型流 · 右启停/编辑（单带横贯，避免空腔） -->
          <section
            data-testid="schedule-detail-overview"
            class="shrink-0 rounded-xl border border-rule bg-paper px-3.5 py-3"
          >
            <div
              class="flex flex-col gap-3 md:flex-row md:items-center md:gap-4"
            >
              <!-- 左：归属 meta（窄列，不与流程抢宽） -->
              <div class="flex min-w-0 shrink-0 items-center gap-3 md:w-40 lg:w-44">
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
                <div class="flex min-w-0 flex-col gap-0.5">
                  <span class="truncate text-sm font-semibold text-foreground">
                    {{ targetDisplay?.label }}
                  </span>
                  <span class="truncate text-xs text-muted-foreground">
                    {{ nextRunLabel }}
                  </span>
                </div>
              </div>

              <!-- 中：触发 → 执行 → 归属，阶段均分铺满 -->
              <div
                data-testid="schedule-detail-flow"
                class="flex min-w-0 flex-1 items-stretch gap-1.5"
                role="list"
                :aria-label="t('schedulesDetailFlowAria')"
              >
                <template v-for="(stage, stageIndex) in flowStages" :key="`stage-${stageIndex}`">
                  <ChevronRightIcon
                    v-if="stageIndex > 0"
                    class="mt-3 size-3.5 shrink-0 self-center text-muted-foreground/55"
                    aria-hidden="true"
                  />
                  <div
                    class="flex min-w-0 flex-1 flex-wrap items-stretch gap-1.5"
                    role="group"
                  >
                    <template v-for="(node, nodeIndex) in stage" :key="node.id">
                      <span
                        v-if="nodeIndex > 0"
                        class="self-center px-0.5 text-[10px] font-medium text-muted-foreground"
                      >
                        {{ t("schedulesFlowOr") }}
                      </span>
                      <div
                        role="listitem"
                        :data-testid="`schedule-flow-${node.kind}`"
                        class="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg border border-rule bg-background px-3 py-2.5"
                      >
                        <component
                          :is="node.icon"
                          class="size-4 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <div class="flex min-w-0 flex-col leading-tight">
                          <span class="text-[11px] text-muted-foreground">{{ node.hint }}</span>
                          <span class="truncate text-sm font-medium text-foreground">
                            {{ node.label }}
                          </span>
                        </div>
                      </div>
                    </template>
                  </div>
                </template>
              </div>

              <!-- 右：仅启停（编辑在顶栏） -->
              <div class="flex shrink-0 items-center justify-end gap-2.5 md:pl-1">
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
          </section>

          <!-- 下半区：执行 / 条件探针日志（有条件触发时分段） -->
          <section class="flex min-h-0 flex-1 flex-col gap-3">
            <div class="flex shrink-0 flex-wrap items-center justify-between gap-2">
              <h2 class="m-0 text-sm font-semibold text-foreground">
                {{
                  logSection === "probes"
                    ? t("schedulesDetailLogProbes")
                    : t("schedulesDetailRuns")
                }}
              </h2>
              <!-- 灰阶分段：仅条件任务显示探针 -->
              <div
                v-if="hasConditionTrigger"
                class="inline-flex rounded-lg border border-rule bg-paper p-0.5"
                role="tablist"
                data-testid="schedule-log-section-tabs"
                :aria-label="t('schedulesDetailLogAria')"
              >
                <button
                  type="button"
                  role="tab"
                  data-testid="schedule-log-section-runs"
                  class="min-h-7 rounded-md px-2.5 text-xs font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-accent/40"
                  :class="
                    logSection === 'runs'
                      ? 'bg-muted text-foreground'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  "
                  :aria-selected="logSection === 'runs'"
                  @click="logSection = 'runs'"
                >
                  {{ t("schedulesDetailLogRuns") }}
                </button>
                <button
                  type="button"
                  role="tab"
                  data-testid="schedule-log-section-probes"
                  class="min-h-7 rounded-md px-2.5 text-xs font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-accent/40"
                  :class="
                    logSection === 'probes'
                      ? 'bg-muted text-foreground'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  "
                  :aria-selected="logSection === 'probes'"
                  @click="logSection = 'probes'"
                >
                  {{ t("schedulesDetailLogProbes") }}
                </button>
              </div>
            </div>

            <!-- 执行：尚无历史运行记录 -->
            <div
              v-if="logSection === 'runs' && runs.length === 0"
              data-testid="schedule-runs-empty"
              class="flex min-h-0 flex-1 items-center justify-center rounded-xl border border-rule bg-paper px-6 py-16 text-center text-xs text-muted-foreground"
            >
              {{ t("schedulesRunsEmpty") }}
            </div>

            <!-- 探针：尚无记录 -->
            <div
              v-else-if="logSection === 'probes' && probes.length === 0"
              data-testid="schedule-probes-empty"
              class="flex min-h-0 flex-1 items-center justify-center rounded-xl border border-rule bg-paper px-6 py-16 text-center text-xs text-muted-foreground"
            >
              {{ t("schedulesProbesEmpty") }}
            </div>

            <!-- 探针：左列表 · 右详情 -->
            <div
              v-else-if="logSection === 'probes'"
              class="grid min-h-0 flex-1 gap-3 md:grid-cols-[18rem_minmax(0,1fr)]"
            >
              <div
                class="flex min-h-0 flex-col gap-2 overflow-y-auto pr-0.5"
                role="list"
                :aria-label="t('schedulesDetailLogProbes')"
              >
                <button
                  v-for="probe in probes"
                  :key="probe.id"
                  type="button"
                  role="listitem"
                  :data-testid="`schedule-probe-item-${probe.id}`"
                  class="flex shrink-0 flex-col gap-1.5 rounded-xl border border-rule px-3.5 py-3 text-left outline-none transition focus-visible:ring-2 focus-visible:ring-accent/40"
                  :class="
                    selectedProbe?.id === probe.id
                      ? 'bg-muted text-foreground'
                      : 'bg-paper text-foreground hover:bg-muted'
                  "
                  @click="selectedProbeId = probe.id"
                >
                  <div class="flex items-start justify-between gap-2">
                    <span class="text-xs font-medium leading-snug">
                      {{ formatScheduleTimestamp(probe.startedAt) }}
                    </span>
                    <span
                      class="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium"
                      :class="probeOutcomeBadgeClass(probe.outcome)"
                    >
                      {{ formatScheduleProbeOutcomeLabel(probe.outcome) }}
                    </span>
                  </div>
                  <span class="truncate text-[11px] text-muted-foreground" :title="probe.command">
                    {{ probe.command || "—" }}
                  </span>
                </button>
              </div>

              <div
                v-if="selectedProbe"
                data-testid="schedule-probe-detail"
                class="flex min-h-0 min-w-0 flex-col overflow-y-auto rounded-xl border border-rule bg-bubble"
              >
                <div
                  class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-rule px-5 py-3.5"
                >
                  <div class="flex flex-wrap items-center gap-2">
                    <span
                      class="rounded-md px-2 py-0.5 text-xs font-medium"
                      :class="probeOutcomeBadgeClass(selectedProbe.outcome)"
                    >
                      {{ formatScheduleProbeOutcomeLabel(selectedProbe.outcome) }}
                    </span>
                    <span class="text-xs text-muted-foreground">
                      {{ formatScheduleTimestamp(selectedProbe.startedAt) }}
                    </span>
                  </div>
                  <span
                    v-if="selectedProbe.exitCode != null"
                    class="text-xs text-muted-foreground"
                  >
                    {{ t("schedulesProbeExitCode") }}: {{ selectedProbe.exitCode }}
                  </span>
                </div>

                <div class="flex flex-col gap-5 px-5 py-4">
                  <div class="flex flex-col gap-2">
                    <h3 class="m-0 text-xs font-semibold text-muted-foreground">
                      {{ t("schedulesProbeCommand") }}
                    </h3>
                    <pre
                      class="m-0 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-rule bg-paper px-3 py-2 font-mono text-[11px] text-foreground"
                    >{{ selectedProbe.command || "—" }}</pre>
                    <p class="m-0 text-[11px] text-muted-foreground">
                      {{ t("schedulesProbeInterval") }}: {{ selectedProbe.interval || "—" }}
                    </p>
                  </div>

                  <div
                    v-if="selectedProbe.outcome === 'skipped_busy'"
                    class="flex flex-col gap-1"
                  >
                    <h3 class="m-0 text-xs font-semibold text-muted-foreground">
                      {{ t("schedulesProbeSkipReason") }}
                    </h3>
                    <p class="m-0 text-sm text-foreground">
                      {{ formatScheduleProbeSkipReasonLabel(selectedProbe.skipReason) || "—" }}
                    </p>
                  </div>

                  <div
                    v-if="selectedProbe.error"
                    class="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
                  >
                    <span class="font-medium">{{ t("schedulesProbeError") }}：</span>
                    {{ selectedProbe.error }}
                  </div>

                  <div class="flex flex-col gap-2">
                    <h3 class="m-0 text-xs font-semibold text-muted-foreground">
                      {{ t("schedulesProbeStdout") }}
                    </h3>
                    <pre
                      class="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-rule bg-paper px-3 py-2 font-mono text-[11px] text-foreground"
                    >{{ selectedProbe.stdout || t("schedulesProbeNoOutput") }}</pre>
                  </div>

                  <div class="flex flex-col gap-2 border-t border-rule pt-4">
                    <h3 class="m-0 text-xs font-semibold text-muted-foreground">
                      {{ t("schedulesProbeStderr") }}
                    </h3>
                    <pre
                      class="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-rule bg-paper px-3 py-2 font-mono text-[11px] text-foreground"
                    >{{ selectedProbe.stderr || t("schedulesProbeNoOutput") }}</pre>
                  </div>
                </div>
              </div>
            </div>

            <!-- 执行：左列表卡堆叠 · 右详情抬升面 -->
            <div
              v-else-if="logSection === 'runs'"
              class="grid min-h-0 flex-1 gap-3 md:grid-cols-[18rem_minmax(0,1fr)]"
            >
              <!-- Runs 列表：独立卡 + 灰阶激活 -->
              <div
                class="flex min-h-0 flex-col gap-2 overflow-y-auto pr-0.5"
                role="list"
                :aria-label="t('schedulesDetailRuns')"
              >
                <button
                  v-for="run in runs"
                  :key="run.id"
                  type="button"
                  role="listitem"
                  :data-testid="`schedule-run-item-${run.id}`"
                  class="flex shrink-0 flex-col gap-1.5 rounded-xl border border-rule px-3.5 py-3 text-left outline-none transition focus-visible:ring-2 focus-visible:ring-accent/40"
                  :class="
                    selectedRun?.id === run.id
                      ? 'bg-muted text-foreground'
                      : 'bg-paper text-foreground hover:bg-muted'
                  "
                  @click="selectedRunId = run.id"
                >
                  <div class="flex items-start justify-between gap-2">
                    <span class="text-xs font-medium leading-snug">
                      {{ formatScheduleTimestamp(run.startedAt) }}
                    </span>
                    <span
                      class="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium"
                      :class="runStatusBadgeClass(run)"
                    >
                      {{ formatScheduleRunLabel(run) }}
                    </span>
                  </div>
                  <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
                    <span>
                      {{
                        run.triggerSource === "manual"
                          ? t("schedulesRunSourceManual")
                          : t("schedulesRunSourceTimer")
                      }}
                    </span>
                    <template v-if="formatRunDuration(run.startedAt, run.finishedAt)">
                      <span aria-hidden="true">·</span>
                      <span>
                        {{
                          tf("schedulesRunDuration", {
                            duration: formatRunDuration(run.startedAt, run.finishedAt),
                          })
                        }}
                      </span>
                    </template>
                  </div>
                </button>
              </div>

              <!-- 选中 Run：摘要 + ARTIFACT -->
              <div
                v-if="selectedRun"
                data-testid="schedule-run-detail"
                class="flex min-h-0 min-w-0 flex-col overflow-y-auto rounded-xl border border-rule bg-bubble"
              >
                <div
                  class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-rule px-5 py-3.5"
                >
                  <div class="flex flex-wrap items-center gap-2">
                    <span
                      class="rounded-md px-2 py-0.5 text-xs font-medium"
                      :class="runStatusBadgeClass(selectedRun)"
                    >
                      {{ formatScheduleRunLabel(selectedRun) }}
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
                    class="rounded-md bg-muted px-2 py-0.5 text-[11px] font-medium text-foreground"
                  >
                    {{ t("schedulesModeScriptBadge") }}
                  </span>
                </div>

                <div class="flex flex-col gap-5 px-5 py-4">
                  <!-- 错误原因 -->
                  <div
                    v-if="selectedRun.error"
                    class="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
                  >
                    {{ selectedRun.error }}
                  </div>

                  <!-- 终态摘要：JSON 时优先人话字段，原始输出可折叠 -->
                  <div class="flex flex-col gap-2">
                    <h3 class="m-0 text-xs font-semibold text-muted-foreground">
                      {{ t("schedulesRunSummary") }}
                    </h3>
                    <template v-if="selectedRun.summary">
                      <div
                        v-if="looksLikeJsonSummary(selectedRun.summary)"
                        class="flex flex-col gap-2 text-sm leading-relaxed text-foreground"
                      >
                        <MarkdownBody
                          v-if="humanizeJsonSummary(selectedRun.summary)"
                          :source="humanizeJsonSummary(selectedRun.summary) || ''"
                        />
                        <details class="rounded-lg border border-rule bg-paper px-3 py-2">
                          <summary class="cursor-pointer text-xs text-muted-foreground">
                            {{ t("schedulesRunRawJson") }}
                          </summary>
                          <pre
                            class="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all text-[11px] text-muted-foreground"
                          >{{ selectedRun.summary }}</pre>
                        </details>
                      </div>
                      <div v-else class="text-sm leading-relaxed text-foreground">
                        <MarkdownBody :source="selectedRun.summary" />
                      </div>
                    </template>
                    <p v-else class="m-0 text-xs text-muted-foreground">
                      {{ t("schedulesRunNoSummary") }}
                    </p>
                  </div>

                  <!-- ARTIFACT 产物 -->
                  <div class="flex flex-col gap-2.5 border-t border-rule pt-4">
                    <h3 class="m-0 text-xs font-semibold text-muted-foreground">
                      {{ t("schedulesRunArtifacts") }}
                    </h3>
                    <div
                      v-if="selectedRun.artifacts.length === 0"
                      class="text-xs text-muted-foreground"
                    >
                      {{ t("schedulesRunNoArtifacts") }}
                    </div>
                    <div v-else class="flex flex-col gap-2">
                      <div
                        v-for="art in selectedRun.artifacts"
                        :key="art.path"
                        class="flex items-center justify-between gap-3 rounded-lg border border-rule bg-paper px-3 py-2.5"
                      >
                        <div class="flex min-w-0 items-center gap-2">
                          <FileTextIcon
                            class="size-4 shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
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
