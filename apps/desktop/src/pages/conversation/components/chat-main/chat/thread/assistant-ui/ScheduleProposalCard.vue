<script setup lang="ts">
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  ExternalLinkIcon,
  FileCode2Icon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from "@lucide/vue";
import { computed, reactive, watch } from "vue";
import { useRouter } from "vue-router";

import { useDesktop } from "../../../../../../../app/desktop";
import { DesktopApi } from "../../../../../../../shared/api/runtime";
import type {
  ScheduleDto,
  ScheduleExecutionModeDto,
  ScheduleScopeDto,
  ScheduleTriggerDto,
} from "../../../../../../../shared/api/runtime/schedules";
import { showToast } from "../../../../../../../shared/model/ui/toast";
import { t, uiLocale } from "../../../../../../../shared/model/ui/ui-locale";
import { setPendingScheduleDraft } from "../../../../../../schedules/model/schedule-draft";
import { formatScheduleTrigger } from "../../../../../../schedules/model/schedule-view";
import {
  getSessionSchedulesBucket,
  refreshSessionSchedulesBucket,
} from "../../../../../../schedules/model/session-schedules-cache";
import type {
  AgentUpScheduleProposal,
  ProposedScheduleItem,
} from "../../../../../model/message/message-schedule-proposal";
import { injectInteractionSpaces } from "../../../../../model/space/interaction-spaces";
import { withScheduleFromConversation } from "../../../../../../schedules/model/schedule-nav";
import {
  injectThreadAgentId,
  injectThreadGroupContext,
} from "../../../../../model/thread/thread-agent-id";

const props = defineProps<{
  proposal: AgentUpScheduleProposal;
  messageId?: string;
  authorAgentId?: string;
}>();

const router = useRouter();
const desktop = useDesktop();
const api = desktop.api ?? new DesktopApi();
const threadAgentId = injectThreadAgentId();
const groupCtx = injectThreadGroupContext();

// 当前会话作用域筛选条件（用于对账本会话已有定时任务）
const scopeFilter = computed(() => {
  if (groupCtx?.groupId) {
    return { groupId: groupCtx.groupId };
  }
  return {
    agentId: threadAgentId || props.authorAgentId || "personal-assistant",
  };
});

const sessionBucket = computed(() =>
  getSessionSchedulesBucket(desktop.session.value?.userId ?? "guest", scopeFilter.value),
);
const sessionSchedules = computed<ScheduleDto[]>(() => sessionBucket.value.items.value);
const schedulesLoaded = computed<boolean>(() => sessionBucket.value.loaded.value);

watch(
  [
    () => desktop.session.value?.userId,
    () => scopeFilter.value.agentId,
    () => scopeFilter.value.groupId,
  ],
  () => {
    const cur = desktop.session.value;
    if (!cur) return;
    void refreshSessionSchedulesBucket(api, cur.token, cur.userId, scopeFilter.value);
  },
  { immediate: true },
);

watch(
  () => desktop.schedulePulseTick?.value,
  () => {
    const cur = desktop.session.value;
    if (!cur) return;
    void refreshSessionSchedulesBucket(api, cur.token, cur.userId, scopeFilter.value, {
      force: true,
    });
  },
);

// 每张提议卡独立维护无人值守勾选（默认勾选）、Prompt 展开态、提交态与本地乐观完成态
const cardState = reactive<
  Record<
    string,
    {
      acked: boolean;
      expanded: boolean;
      submitting: boolean;
      appliedScheduleId: string;
      localDeleted: boolean;
    }
  >
>({});

function stateFor(id: string) {
  if (!cardState[id]) {
    cardState[id] = {
      acked: true,
      expanded: false,
      submitting: false,
      appliedScheduleId: "",
      localDeleted: false,
    };
  }
  return cardState[id]!;
}

function proposalKeyOf(item: ProposedScheduleItem): string {
  const mid = props.messageId?.trim();
  return mid ? `${mid}:${item.id}` : item.id;
}

function findTargetSchedule(scheduleId?: string): ScheduleDto | undefined {
  if (!scheduleId) return undefined;
  return sessionSchedules.value.find((s) => s.id === scheduleId);
}

type CardPhase =
  | { kind: "pending_create" }
  | { kind: "created"; scheduleId: string }
  | { kind: "pending_update"; target?: ScheduleDto }
  | { kind: "updated"; scheduleId: string }
  | { kind: "pending_delete"; target?: ScheduleDto }
  | { kind: "deleted" }
  | { kind: "target_gone" };

function resolveCardPhase(item: ProposedScheduleItem): CardPhase {
  const st = stateFor(item.id);
  const pKey = proposalKeyOf(item);
  const list = sessionSchedules.value;
  const loaded = schedulesLoaded.value;

  if (item.action === "delete") {
    const target = findTargetSchedule(item.scheduleId);
    if (st.localDeleted || (loaded && !target)) {
      return { kind: "deleted" };
    }
    return { kind: "pending_delete", target };
  }

  if (item.action === "update") {
    const target = findTargetSchedule(item.scheduleId);
    if (st.appliedScheduleId && (!loaded || target)) {
      return { kind: "updated", scheduleId: st.appliedScheduleId };
    }
    if (
      target &&
      (target.appliedProposalKeys?.includes(pKey) ||
        target.appliedProposalKeys?.includes(item.id))
    ) {
      return { kind: "updated", scheduleId: target.id };
    }
    if (loaded && !target) {
      return { kind: "target_gone" };
    }
    return { kind: "pending_update", target };
  }

  // action === "create"
  if (
    st.appliedScheduleId &&
    (!loaded || list.some((s) => s.id === st.appliedScheduleId))
  ) {
    return { kind: "created", scheduleId: st.appliedScheduleId };
  }
  const byKey = list.find(
    (s) =>
      s.appliedProposalKeys?.includes(pKey) ||
      s.appliedProposalKeys?.includes(item.id),
  );
  if (byKey) {
    return { kind: "created", scheduleId: byKey.id };
  }
  // 兼容旧版未记录 appliedProposalKeys 的已建任务：同会话内标题一致即视为已创建
  const legacyByTitle = list.find(
    (s) =>
      (!s.appliedProposalKeys || s.appliedProposalKeys.length === 0) &&
      s.title.trim() === item.title.trim(),
  );
  if (legacyByTitle) {
    return { kind: "created", scheduleId: legacyByTitle.id };
  }
  return { kind: "pending_create" };
}

function isPendingPhase(phase: CardPhase): boolean {
  return (
    phase.kind === "pending_create" ||
    phase.kind === "pending_update" ||
    phase.kind === "pending_delete"
  );
}

function effectiveExecutionMode(item: ProposedScheduleItem): ScheduleExecutionModeDto {
  if (item.executionMode === "script" || item.executionMode === "agent") {
    return item.executionMode;
  }
  const existing = findTargetSchedule(item.scheduleId);
  if (existing?.executionMode === "script") return "script";
  if (item.command?.trim() && !item.prompt.trim()) return "script";
  return "agent";
}

function displayCommand(item: ProposedScheduleItem): string {
  if (item.command?.trim()) return item.command.trim();
  return findTargetSchedule(item.scheduleId)?.command?.trim() ?? "";
}

function displayPrompt(item: ProposedScheduleItem): string {
  if (item.prompt.trim()) return item.prompt;
  return findTargetSchedule(item.scheduleId)?.prompt ?? "";
}

/** 确认/调整配置时带上 OR 触发器列表 */
function displayTriggers(item: ProposedScheduleItem): ScheduleTriggerDto[] {
  if (item.hasExplicitTrigger === false) {
    const existing = findTargetSchedule(item.scheduleId);
    if (existing) {
      return Array.isArray(existing.triggers) && existing.triggers.length > 0
        ? existing.triggers
        : [existing.trigger];
    }
  }
  if (Array.isArray(item.triggers) && item.triggers.length > 0) return item.triggers;
  return [item.trigger];
}

/** 顶栏频率摘要：多触发器用 · 连接；条件不含探针命令正文 */
function displayTriggerSummary(item: ProposedScheduleItem): string {
  const list = displayTriggers(item);
  if (list.length === 0) return formatScheduleTrigger(item.trigger);
  if (list.length === 1) return formatScheduleTrigger(list[0]!);
  return list.map((tr) => formatScheduleTrigger(tr)).join(" · ");
}

/** 条件探针命令列表（与执行 command 分开展示，避免顶栏溢出） */
function displayConditionCommands(item: ProposedScheduleItem): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tr of displayTriggers(item)) {
    if (tr.kind !== "condition") continue;
    const cmd = tr.command?.trim();
    if (!cmd || seen.has(cmd)) continue;
    seen.add(cmd);
    out.push(cmd);
  }
  return out;
}

// 超过 3 行或较长文本时展示「展开完整指令 / 收起指令」按钮
function isPromptCollapsible(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (trimmed.length > 120) return true;
  return trimmed.split(/\r?\n/).length > 3;
}

function togglePromptExpanded(id: string): void {
  const st = stateFor(id);
  st.expanded = !st.expanded;
}

function resolveScope(item: ProposedScheduleItem): ScheduleScopeDto {
  if (item.scope) {
    if (item.scope.type === "group") {
      return {
        type: "group",
        groupId: item.scope.groupId,
        executorAgentId:
          item.scope.executorAgentId ||
          item.executorAgentId ||
          props.authorAgentId ||
          groupCtx?.defaultExecutorId ||
          "",
      };
    }
    return item.scope;
  }
  if (groupCtx?.groupId) {
    return {
      type: "group",
      groupId: groupCtx.groupId,
      executorAgentId:
        item.executorAgentId ||
        props.authorAgentId ||
        groupCtx.defaultExecutorId ||
        "",
    };
  }
  return {
    type: "agent",
    agentId: threadAgentId || props.authorAgentId || "personal-assistant",
  };
}

function onCustomize(item: ProposedScheduleItem): void {
  const scope = resolveScope(item);
  const execMode = effectiveExecutionMode(item);
  const cmdText = displayCommand(item);
  const promptText = displayPrompt(item);
  const triggerList = displayTriggers(item);
  setPendingScheduleDraft({
    title: item.title,
    executionMode: execMode,
    ...(cmdText ? { command: cmdText } : {}),
    prompt: promptText,
    trigger: triggerList[0]!,
    ...(triggerList.length > 1 ? { triggers: triggerList } : {}),
    ...(typeof item.enabled === "boolean" ? { enabled: item.enabled } : {}),
    scope,
    proposalKey: proposalKeyOf(item),
    workspaceFiles: item.files.map((f) => ({
      sourcePath: f.sourcePath,
      targetPath: f.bundlePath,
    })),
    ...(item.removeFiles?.length ? { removeFiles: item.removeFiles } : {}),
  });
  if (item.action === "update" && item.scheduleId) {
    void router.push({
      name: "schedules-edit",
      params: { scheduleId: item.scheduleId },
      query: withScheduleFromConversation(),
    });
    return;
  }
  const query: Record<string, string> = {};
  if (scope.type === "group") query.groupId = scope.groupId;
  else query.agentId = scope.agentId;
  void router.push({
    name: "schedules-new",
    query: withScheduleFromConversation(query),
  });
}

async function onConfirmCreateOrUpdate(item: ProposedScheduleItem): Promise<void> {
  const st = stateFor(item.id);
  const cur = desktop.session.value;
  if (!cur || !st.acked || st.submitting) return;
  st.submitting = true;
  const pKey = proposalKeyOf(item);
  try {
    const scope = resolveScope(item);
    const execMode = effectiveExecutionMode(item);
    const cmdText = displayCommand(item);
    const triggerList = displayTriggers(item);
    if (item.action === "update" && item.scheduleId) {
      const promptText = displayPrompt(item);
      const updated = await api.updateSchedule(
        cur.token,
        cur.userId,
        item.scheduleId,
        {
          title: item.title,
          ...(item.executionMode ? { executionMode: item.executionMode } : {}),
          ...(cmdText ? { command: cmdText } : {}),
          ...(promptText ? { prompt: promptText } : {}),
          trigger: triggerList[0]!,
          ...(triggerList.length > 1 ? { triggers: triggerList } : {}),
          ...(typeof item.enabled === "boolean" ? { enabled: item.enabled } : {}),
          ...(item.executorAgentId && scope.type === "group" ? { scope } : {}),
          proposalKey: pKey,
          ...(item.files.length > 0
            ? {
                workspaceFiles: item.files.map((f) => ({
                  sourcePath: f.sourcePath,
                  targetPath: f.bundlePath,
                })),
              }
            : {}),
          ...(item.removeFiles?.length ? { removeFiles: item.removeFiles } : {}),
        },
        uiLocale.value,
      );
      st.appliedScheduleId = updated.id;
      await refreshSessionSchedulesBucket(api, cur.token, cur.userId, scopeFilter.value, {
        force: true,
      });
      showToast(t("schedulesSavedToast"), "success");
    } else {
      const created = await api.createSchedule(
        cur.token,
        cur.userId,
        {
          title: item.title,
          scope,
          executionMode: execMode,
          ...(cmdText ? { command: cmdText } : {}),
          prompt: item.prompt,
          trigger: triggerList[0]!,
          ...(triggerList.length > 1 ? { triggers: triggerList } : {}),
          unattendedAck: true,
          proposalKey: pKey,
          ...(item.files.length > 0
            ? {
                workspaceFiles: item.files.map((f) => ({
                  sourcePath: f.sourcePath,
                  targetPath: f.bundlePath,
                })),
              }
            : {}),
        },
        uiLocale.value,
      );
      st.appliedScheduleId = created.id;
      await refreshSessionSchedulesBucket(api, cur.token, cur.userId, scopeFilter.value, {
        force: true,
      });
      showToast(t("schedulesCreatedToast"), "success");
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : "操作失败", "error");
  } finally {
    st.submitting = false;
  }
}

async function onConfirmDelete(item: ProposedScheduleItem): Promise<void> {
  const st = stateFor(item.id);
  const cur = desktop.session.value;
  if (!cur || !item.scheduleId || st.submitting) return;
  st.submitting = true;
  try {
    await api.deleteSchedule(cur.token, cur.userId, item.scheduleId, uiLocale.value);
    void desktop.clearScheduleUnread?.(item.scheduleId);
    st.localDeleted = true;
    await refreshSessionSchedulesBucket(api, cur.token, cur.userId, scopeFilter.value, {
      force: true,
    });
    showToast(t("schedulesDeletedToast"), "success");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "删除失败", "error");
  } finally {
    st.submitting = false;
  }
}

const spaces = injectInteractionSpaces();

function onViewSchedule(scheduleId: string): void {
  if (!scheduleId) return;
  // 先打开互动列日常任务；详情页返回可回对话区
  spaces?.openOrFocus("routines");
  void router.push({
    name: "schedules-detail",
    params: { scheduleId },
    query: withScheduleFromConversation(),
  });
}
</script>

<template>
  <!-- 气泡脚：Agent 提议的定时任务确认卡（新建 / 编辑 / 启停 / 删除 + 持久完成态） -->
  <div
    v-if="proposal.proposals.length > 0"
    class="mb-2 w-full min-w-0 select-none"
    data-copy-ignore
    role="group"
    :aria-label="t('schedulesProposalBadge')"
  >
    <ul class="m-0 flex list-none flex-col gap-2.5 p-0">
      <li
        v-for="item in proposal.proposals"
        :key="item.id"
        data-testid="schedule-proposal-card"
        class="flex min-w-0 flex-col gap-2.5 overflow-hidden rounded-xl border border-rule bg-bubble p-3.5"
      >
        <!-- 顶栏：动作标签 + 任务标题；频率摘要单独一行，避免长文挤爆 -->
        <div class="flex min-w-0 flex-col gap-1.5">
          <div class="flex min-w-0 items-center gap-2">
            <span
              class="grid size-6 shrink-0 place-items-center rounded-md"
              :class="
                item.action === 'delete'
                  ? 'bg-destructive/15 text-destructive'
                  : 'bg-muted text-foreground'
              "
            >
              <Trash2Icon
                v-if="item.action === 'delete'"
                class="size-3.5"
                aria-hidden="true"
              />
              <ClockIcon v-else class="size-3.5" aria-hidden="true" />
            </span>
            <span
              v-if="item.action === 'update'"
              class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground"
            >
              {{ t("schedulesProposalUpdateTag") }}
            </span>
            <span
              v-else-if="item.action === 'delete'"
              class="shrink-0 rounded bg-destructive/15 px-1.5 py-0.5 text-[11px] font-medium text-destructive"
            >
              {{ t("schedulesProposalDeleteTag") }}
            </span>
            <span
              v-if="item.action !== 'delete' && effectiveExecutionMode(item) === 'script'"
              data-testid="schedule-proposal-script-badge"
              class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground"
            >
              {{ t("schedulesModeScriptBadge") }}
            </span>
            <span class="min-w-0 truncate text-xs font-semibold text-foreground">
              {{ item.title }}
            </span>
          </div>
          <span
            data-testid="schedule-proposal-trigger"
            class="max-w-full self-start truncate rounded-md bg-paper px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
            :title="displayTriggerSummary(item)"
          >
            {{ displayTriggerSummary(item) }}
          </span>
        </div>

        <!-- 启停变更标记（update 显式修改 enabled 时展示） -->
        <div
          v-if="item.action === 'update' && typeof item.enabled === 'boolean'"
          class="inline-flex self-start rounded-md border border-rule bg-paper px-2 py-0.5 text-[11px] font-medium text-foreground"
        >
          {{
            item.enabled
              ? t("schedulesProposalStatusEnable")
              : t("schedulesProposalStatusPause")
          }}
        </div>

        <!-- 条件探针命令（与顶栏摘要分离；长路径 break-all） -->
        <div
          v-for="(probeCmd, probeIdx) in displayConditionCommands(item)"
          :key="`probe-${probeIdx}-${probeCmd.slice(0, 24)}`"
          class="flex min-w-0 flex-col gap-1 rounded-lg border border-rule/70 bg-paper px-2.5 py-2"
        >
          <span class="text-[11px] font-medium text-muted-foreground">
            {{ t("schedulesConditionCommand") }}
          </span>
          <code
            data-testid="schedule-proposal-condition-command"
            class="block min-w-0 overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs text-foreground select-text"
          >
            {{ probeCmd }}
          </code>
        </div>

        <!-- 纯脚本直跑模式命令预览（确认前清晰展示实际执行的 Shell 命令） -->
        <div
          v-if="item.action !== 'delete' && effectiveExecutionMode(item) === 'script' && displayCommand(item)"
          class="flex min-w-0 flex-col gap-1 rounded-lg border border-rule/70 bg-paper px-2.5 py-2"
        >
          <span class="text-[11px] font-medium text-muted-foreground">
            {{ t("schedulesFieldCommand") }}
          </span>
          <code
            data-testid="schedule-proposal-command"
            class="block min-w-0 overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs text-foreground select-text"
          >
            {{ displayCommand(item) }}
          </code>
        </div>

        <!-- 提议指令预览（外层留 padding 避免 line-clamp 露半截字，长指令可展开阅读全文） -->
        <div
          v-if="displayPrompt(item)"
          class="flex min-w-0 flex-col gap-1.5 rounded-lg border border-rule/70 bg-paper px-2.5 py-2"
        >
          <p
            data-testid="schedule-proposal-prompt"
            class="m-0 min-w-0 break-words text-xs leading-relaxed text-foreground/90 whitespace-pre-wrap select-text"
            :class="
              stateFor(item.id).expanded
                ? 'max-h-72 overflow-y-auto'
                : 'line-clamp-3 overflow-hidden'
            "
          >
            {{ displayPrompt(item) }}
          </p>
          <button
            v-if="isPromptCollapsible(displayPrompt(item))"
            type="button"
            data-testid="schedule-proposal-toggle-prompt"
            :aria-expanded="stateFor(item.id).expanded"
            class="inline-flex items-center gap-1 self-start rounded px-0.5 pt-0.5 text-[11px] font-medium text-muted-foreground outline-none transition hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/40"
            @click="togglePromptExpanded(item.id)"
          >
            <ChevronUpIcon
              v-if="stateFor(item.id).expanded"
              class="size-3.5"
              aria-hidden="true"
            />
            <ChevronDownIcon v-else class="size-3.5" aria-hidden="true" />
            <span>
              {{
                stateFor(item.id).expanded
                  ? t("schedulesProposalCollapsePrompt")
                  : t("schedulesProposalExpandPrompt")
              }}
            </span>
          </button>
        </div>

        <!-- 携带或更新的任务依赖文件列表 -->
        <div v-if="item.files.length > 0" class="flex min-w-0 flex-wrap items-center gap-1.5">
          <span class="shrink-0 text-[11px] text-muted-foreground">
            {{ t("schedulesProposalFilesLabel") }}:
          </span>
          <span
            v-for="file in item.files"
            :key="file.sourcePath"
            data-testid="schedule-proposal-file-chip"
            class="inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border border-rule bg-paper px-2 py-0.5 font-mono text-[11px] text-foreground"
          >
            <FileCode2Icon class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span class="min-w-0 break-all">ATTACHMENTS/{{ file.bundlePath }}</span>
          </span>
        </div>

        <!-- 待移除的依赖文件芯片（update） -->
        <div v-if="item.removeFiles?.length" class="flex min-w-0 flex-wrap items-center gap-1.5">
          <span class="shrink-0 text-[11px] text-muted-foreground">
            {{ t("schedulesProposalRemoveFilesLabel") }}:
          </span>
          <span
            v-for="rmName in item.removeFiles"
            :key="rmName"
            class="inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-0.5 font-mono text-[11px] text-destructive line-through"
          >
            <span class="min-w-0 break-all">ATTACHMENTS/{{ rmName }}</span>
          </span>
        </div>

        <!-- 无人值守确认勾选（新建与编辑待确认时展示，默认已勾选；删除不需此项） -->
        <label
          v-if="
            item.action !== 'delete' &&
            isPendingPhase(resolveCardPhase(item))
          "
          class="flex min-w-0 cursor-pointer items-start gap-2 rounded-lg bg-paper/70 px-2.5 py-2 text-xs text-muted-foreground transition hover:text-foreground"
        >
          <input
            v-model="stateFor(item.id).acked"
            type="checkbox"
            data-testid="schedule-proposal-ack"
            :disabled="stateFor(item.id).submitting"
            class="mt-0.5 size-3.5 shrink-0 rounded border-rule accent-accent"
          />
          <span class="min-w-0 leading-snug">{{ t("schedulesProposalAckLabel") }}</span>
        </label>

        <!-- 底部状态与操作栏（shrink-0：不被上方长内容挤压叠层） -->
        <div class="flex shrink-0 flex-wrap items-center justify-end gap-2 pt-0.5">
          <!-- 已创建持久态 -->
          <template v-if="resolveCardPhase(item).kind === 'created'">
            <span
              data-testid="schedule-proposal-status-created"
              class="inline-flex items-center gap-1 text-xs font-medium text-foreground"
            >
              <CheckCircle2Icon class="size-3.5 text-success-foreground" aria-hidden="true" />
              <span>{{ t("schedulesProposalCreated") }}</span>
            </span>
            <button
              type="button"
              data-testid="schedule-proposal-view-button"
              class="inline-flex min-h-8 items-center gap-1 rounded-lg border border-rule bg-paper px-2.5 text-xs font-medium text-foreground transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40"
              @click="
                onViewSchedule(
                  (resolveCardPhase(item) as { kind: 'created'; scheduleId: string }).scheduleId,
                )
              "
            >
              <span>{{ t("schedulesProposalViewTask") }}</span>
              <ExternalLinkIcon class="size-3.5" aria-hidden="true" />
            </button>
          </template>

          <!-- 已更新持久态 -->
          <template v-else-if="resolveCardPhase(item).kind === 'updated'">
            <span
              data-testid="schedule-proposal-status-updated"
              class="inline-flex items-center gap-1 text-xs font-medium text-foreground"
            >
              <CheckCircle2Icon class="size-3.5 text-success-foreground" aria-hidden="true" />
              <span>{{ t("schedulesProposalUpdated") }}</span>
            </span>
            <button
              type="button"
              data-testid="schedule-proposal-view-button"
              class="inline-flex min-h-8 items-center gap-1 rounded-lg border border-rule bg-paper px-2.5 text-xs font-medium text-foreground transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40"
              @click="
                onViewSchedule(
                  (resolveCardPhase(item) as { kind: 'updated'; scheduleId: string }).scheduleId,
                )
              "
            >
              <span>{{ t("schedulesProposalViewTask") }}</span>
              <ExternalLinkIcon class="size-3.5" aria-hidden="true" />
            </button>
          </template>

          <!-- 已删除持久态 -->
          <template v-else-if="resolveCardPhase(item).kind === 'deleted'">
            <span
              data-testid="schedule-proposal-status-deleted"
              class="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground"
            >
              <CheckCircle2Icon class="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span>{{ t("schedulesProposalDeleted") }}</span>
            </span>
          </template>

          <!-- 目标任务已删除（历史编辑卡兜底） -->
          <template v-else-if="resolveCardPhase(item).kind === 'target_gone'">
            <span
              data-testid="schedule-proposal-status-gone"
              class="text-xs text-muted-foreground"
            >
              {{ t("schedulesProposalTargetGone") }}
            </span>
          </template>

          <!-- 待确认删除操作 -->
          <template v-else-if="resolveCardPhase(item).kind === 'pending_delete'">
            <button
              type="button"
              data-testid="schedule-proposal-delete-button"
              class="inline-flex min-h-8 items-center gap-1 rounded-lg bg-destructive px-3 text-xs font-semibold text-white transition hover:opacity-90 focus-visible:ring-2 focus-visible:ring-destructive/40 disabled:opacity-45"
              :disabled="stateFor(item.id).submitting"
              @click="onConfirmDelete(item)"
            >
              <span>
                {{
                  stateFor(item.id).submitting
                    ? t("schedulesProposalDeleting")
                    : t("schedulesProposalConfirmDelete")
                }}
              </span>
            </button>
          </template>

          <!-- 待确认创建或更新操作 -->
          <template v-else>
            <button
              type="button"
              data-testid="schedule-proposal-customize-button"
              class="inline-flex min-h-8 items-center gap-1 rounded-lg border border-rule bg-paper px-2.5 text-xs font-medium text-foreground transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50"
              :disabled="stateFor(item.id).submitting"
              @click="onCustomize(item)"
            >
              <SlidersHorizontalIcon class="size-3.5" aria-hidden="true" />
              <span>{{ t("schedulesProposalCustomize") }}</span>
            </button>
            <button
              type="button"
              data-testid="schedule-proposal-confirm-button"
              class="inline-flex min-h-8 items-center gap-1 rounded-lg bg-accent px-3 text-xs font-semibold text-white transition hover:bg-accent-deep focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-45"
              :disabled="!stateFor(item.id).acked || stateFor(item.id).submitting"
              @click="onConfirmCreateOrUpdate(item)"
            >
              <span>
                {{
                  stateFor(item.id).submitting
                    ? item.action === "update"
                      ? t("schedulesProposalUpdating")
                      : t("schedulesProposalCreating")
                    : item.action === "update"
                      ? t("schedulesProposalConfirmUpdate")
                      : t("schedulesProposalConfirm")
                }}
              </span>
            </button>
          </template>
        </div>
      </li>
    </ul>
  </div>
</template>
