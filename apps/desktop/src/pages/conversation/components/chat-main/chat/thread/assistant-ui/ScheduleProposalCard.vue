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
  ScheduleLinkedSurfaceDto,
  ScheduleTriggerDto,
} from "../../../../../../../shared/api/runtime/schedules";
import { showToast } from "../../../../../../../shared/model/ui/toast";
import { t, uiLocale } from "../../../../../../../shared/model/ui/ui-locale";
import { setPendingScheduleDraft } from "../../../../../../schedules/model/schedule-draft";
import {
  formatScheduleTrigger,
  parseTriggerToPreset,
} from "../../../../../../schedules/model/schedule-view";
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

type EditableUpdate = {
  title: string;
  command: string;
  prompt: string;
  triggers: ScheduleTriggerDto[];
};

// 每张提议卡独立维护创建确认、更新草稿、Prompt 展开态、提交态与本地乐观完成态
const cardState = reactive<
  Record<
    string,
    {
      acked: boolean;
      expanded: boolean;
      submitting: boolean;
      appliedScheduleId: string;
      localDeleted: boolean;
      update?: EditableUpdate;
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
  const draft = editableUpdateFor(item);
  if (draft) return draft.command.trim();
  if (item.command?.trim()) return item.command.trim();
  return findTargetSchedule(item.scheduleId)?.command?.trim() ?? "";
}

function displayPrompt(item: ProposedScheduleItem): string {
  const draft = editableUpdateFor(item);
  if (draft) return draft.prompt;
  if (item.prompt.trim()) return item.prompt;
  return findTargetSchedule(item.scheduleId)?.prompt ?? "";
}

/** 确认/调整配置时带上 OR 触发器列表；暂存目录由确认接口整树提交到任务 home。 */
function displayTriggers(item: ProposedScheduleItem): ScheduleTriggerDto[] {
  const draft = editableUpdateFor(item);
  if (draft) return draft.triggers;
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

function cloneTriggers(triggers: ScheduleTriggerDto[]): ScheduleTriggerDto[] {
  return triggers.map((trigger) => ({ ...trigger }));
}

/** 更新卡片可一次微调：本地草稿仅影响本次确认，不会回写 Agent 原始提议。 */
function editableUpdateFor(item: ProposedScheduleItem): EditableUpdate | null {
  if (item.action !== "update") return null;
  const state = stateFor(item.id);
  if (!state.update) {
    state.update = {
      title: item.title,
      command: item.command?.trim() || findTargetSchedule(item.scheduleId)?.command?.trim() || "",
      prompt: item.prompt.trim() || findTargetSchedule(item.scheduleId)?.prompt || "",
      triggers: cloneTriggers(displayProposalTriggers(item)),
    };
  }
  return state.update;
}

function displayProposalTriggers(item: ProposedScheduleItem): ScheduleTriggerDto[] {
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

function displayTitle(item: ProposedScheduleItem): string {
  return editableUpdateFor(item)?.title ?? item.title;
}

function editableDailyTime(item: ProposedScheduleItem): string {
  const trigger = editableUpdateFor(item)?.triggers[0];
  if (!trigger || trigger.kind !== "cron") return "";
  const parsed = parseTriggerToPreset(trigger);
  return parsed.preset === "daily" ? parsed.time : "";
}

function setEditableDailyTime(item: ProposedScheduleItem, value: string): void {
  const draft = editableUpdateFor(item);
  if (!draft || !/^\d{2}:\d{2}$/.test(value)) return;
  const trigger = draft.triggers[0];
  if (!trigger || trigger.kind !== "cron" || parseTriggerToPreset(trigger).preset !== "daily") return;
  const [hour, minute] = value.split(":").map(Number);
  trigger.expr = `${minute} ${hour} * * *`;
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

/** 默认收起；有命令 / 说明 / 探针 / 文件 / 可就地改稿时才出「查看详情」 */
function hasExpandableDetails(item: ProposedScheduleItem): boolean {
  if (item.action === "delete") return false;
  if (item.files.length > 0 || (item.removeFiles?.length ?? 0) > 0) return true;
  if (displayConditionCommands(item).length > 0) return true;
  if (displayCommand(item)) return true;
  if (displayPrompt(item).trim()) return true;
  return item.action === "update" && isPendingPhase(resolveCardPhase(item));
}

function toggleDetailsExpanded(id: string): void {
  const st = stateFor(id);
  st.expanded = !st.expanded;
}

// 确认时只带当前会话的展示挂靠，不指定群内执行者。
function resolveLinkedSurfaces(item: ProposedScheduleItem): ScheduleLinkedSurfaceDto[] {
  if (item.linkedSurfaces && item.linkedSurfaces.length > 0) return item.linkedSurfaces;
  if (groupCtx?.groupId) return [{ type: "group", groupId: groupCtx.groupId }];
  const agentId = threadAgentId || props.authorAgentId || "personal-assistant";
  return [{ type: "agent", agentId }];
}

function onCustomize(item: ProposedScheduleItem): void {
  const linkedSurfaces = resolveLinkedSurfaces(item);
  const execMode = effectiveExecutionMode(item);
  const cmdText = displayCommand(item);
  const promptText = displayPrompt(item);
  const triggerList = displayTriggers(item);
  setPendingScheduleDraft({
    title: displayTitle(item),
    executionMode: execMode,
    ...(cmdText ? { command: cmdText } : {}),
    prompt: promptText,
    trigger: triggerList[0]!,
    ...(triggerList.length > 1 ? { triggers: triggerList } : {}),
    ...(typeof item.enabled === "boolean" ? { enabled: item.enabled } : {}),
    linkedSurfaces,
    proposalKey: proposalKeyOf(item),
    ...(item.stagingDir ? { stagingDir: item.stagingDir } : {}),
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
  const surface = linkedSurfaces[0];
  if (surface?.type === "group") query.groupId = surface.groupId;
  else if (surface?.type === "agent") query.agentId = surface.agentId;
  void router.push({
    name: "schedules-new",
    query: withScheduleFromConversation(query),
  });
}

async function onConfirmCreateOrUpdate(item: ProposedScheduleItem): Promise<void> {
  const st = stateFor(item.id);
  const cur = desktop.session.value;
  if (!cur || (item.action === "create" && !st.acked) || st.submitting) return;
  st.submitting = true;
  const pKey = proposalKeyOf(item);
  try {
    const linkedSurfaces = resolveLinkedSurfaces(item);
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
          title: displayTitle(item),
          ...(item.executionMode ? { executionMode: item.executionMode } : {}),
          // 更新卡允许清空可选命令或脚本备注，不能因空字符串保留旧值。
          command: cmdText,
          prompt: promptText,
          trigger: triggerList[0]!,
          ...(triggerList.length > 1 ? { triggers: triggerList } : {}),
          ...(typeof item.enabled === "boolean" ? { enabled: item.enabled } : {}),
          proposalKey: pKey,
          ...(item.stagingDir ? { stagingDir: item.stagingDir } : {}),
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
          title: displayTitle(item),
          linkedSurfaces,
          executionMode: execMode,
          ...(cmdText ? { command: cmdText } : {}),
          prompt: item.prompt,
          trigger: triggerList[0]!,
          ...(triggerList.length > 1 ? { triggers: triggerList } : {}),
          unattendedAck: true,
          proposalKey: pKey,
          ...(item.stagingDir ? { stagingDir: item.stagingDir } : {}),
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
        <!-- 顶栏：动作 + 标题；时间只出现一次（可编辑或摘要芯片二选一） -->
        <div class="flex min-w-0 flex-col gap-2">
          <div class="flex min-w-0 items-start gap-2">
            <span
              class="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md"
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
            <div class="flex min-w-0 flex-1 flex-col gap-1.5">
              <div class="flex min-w-0 flex-wrap items-center gap-1.5">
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
                <span
                  v-if="item.action === 'update' && typeof item.enabled === 'boolean'"
                  class="shrink-0 rounded border border-rule bg-paper px-1.5 py-0.5 text-[11px] font-medium text-foreground"
                >
                  {{
                    item.enabled
                      ? t("schedulesProposalStatusEnable")
                      : t("schedulesProposalStatusPause")
                  }}
                </span>
              </div>
              <!-- 更新卡可直接改标题 -->
              <input
                v-if="item.action === 'update' && isPendingPhase(resolveCardPhase(item))"
                v-model="editableUpdateFor(item)!.title"
                data-testid="schedule-proposal-update-title"
                type="text"
                maxlength="120"
                :disabled="stateFor(item.id).submitting"
                class="min-h-8 w-full rounded-md border border-rule bg-paper px-2 text-sm font-semibold text-foreground outline-none focus:ring-2 focus:ring-accent/15"
              />
              <span v-else class="min-w-0 break-words text-sm font-semibold text-foreground">
                {{ displayTitle(item) }}
              </span>
            </div>
          </div>

          <!-- 每天可改：只留「每天 + 时间」；其它触发：只留一条摘要芯片 -->
          <label
            v-if="item.action === 'update' && isPendingPhase(resolveCardPhase(item)) && editableDailyTime(item)"
            class="flex flex-wrap items-center gap-2 pl-8 text-xs text-muted-foreground"
          >
            <span>{{ t("schedulesFlowDaily") }}</span>
            <input
              :value="editableDailyTime(item)"
              data-testid="schedule-proposal-update-time"
              type="time"
              :disabled="stateFor(item.id).submitting"
              class="min-h-7 rounded-md border border-rule bg-paper px-1.5 text-xs text-foreground outline-none focus:ring-2 focus:ring-accent/15"
              @input="setEditableDailyTime(item, ($event.target as HTMLInputElement).value)"
            />
          </label>
          <span
            v-else
            data-testid="schedule-proposal-trigger"
            class="max-w-full self-start truncate rounded-md bg-paper px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
            :class="item.action === 'delete' ? '' : 'ml-8'"
            :title="displayTriggerSummary(item)"
          >
            {{ displayTriggerSummary(item) }}
          </span>
        </div>

        <button
          v-if="hasExpandableDetails(item)"
          type="button"
          data-testid="schedule-proposal-toggle-details"
          :aria-expanded="stateFor(item.id).expanded"
          class="inline-flex items-center gap-1 self-start rounded px-0.5 text-[11px] font-medium text-muted-foreground outline-none transition hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/40"
          :class="item.action === 'delete' ? '' : 'ml-8'"
          @click="toggleDetailsExpanded(item.id)"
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
                ? t("schedulesProposalCollapseDetails")
                : t("schedulesProposalExpandDetails")
            }}
          </span>
        </button>
        <!-- 展开：命令 / 说明 / 探针 / 文件 / 更新草稿编辑 -->
        <div
          v-if="stateFor(item.id).expanded && hasExpandableDetails(item)"
          data-testid="schedule-proposal-details"
          class="flex min-w-0 flex-col gap-2"
        >
          <!-- 更新草稿：命令与指令均在本卡编辑，本次确认只提交本地修改 -->
          <div
            v-if="item.action === 'update' && isPendingPhase(resolveCardPhase(item))"
            class="flex min-w-0 flex-col gap-2 rounded-lg border border-rule/70 bg-paper px-2.5 py-2"
          >
            <label class="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-muted-foreground">
              {{ t("schedulesFieldCommand") }}
              <textarea
                v-model="editableUpdateFor(item)!.command"
                data-testid="schedule-proposal-update-command"
                rows="2"
                :disabled="stateFor(item.id).submitting"
                class="min-h-14 w-full resize-y rounded-md border border-rule bg-background px-2 py-1.5 font-mono text-xs font-normal text-foreground outline-none focus:ring-2 focus:ring-accent/15 disabled:resize-none"
              />
            </label>
            <label class="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-muted-foreground">
              {{ t("schedulesFieldPrompt") }}
              <textarea
                v-model="editableUpdateFor(item)!.prompt"
                data-testid="schedule-proposal-update-prompt"
                rows="3"
                :disabled="stateFor(item.id).submitting"
                class="min-h-16 w-full resize-y rounded-md border border-rule bg-background px-2 py-1.5 text-xs font-normal leading-relaxed text-foreground outline-none focus:ring-2 focus:ring-accent/15 disabled:resize-none"
              />
            </label>
          </div>

          <!-- 非更新卡：只读命令（脚本） -->
          <div
            v-else-if="effectiveExecutionMode(item) === 'script' && displayCommand(item)"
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

          <!-- 非更新卡：说明 / Prompt -->
          <div
            v-if="item.action !== 'update' && displayPrompt(item).trim()"
            class="flex min-w-0 flex-col gap-1 rounded-lg border border-rule/70 bg-paper px-2.5 py-2"
          >
            <span class="text-[11px] font-medium text-muted-foreground">
              {{ t("schedulesFieldPrompt") }}
            </span>
            <p
              data-testid="schedule-proposal-prompt"
              class="m-0 max-h-72 min-w-0 overflow-y-auto break-words whitespace-pre-wrap text-xs leading-relaxed text-foreground/90 select-text"
            >
              {{ displayPrompt(item) }}
            </p>
          </div>

          <!-- 条件探针命令 -->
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

          <!-- 依赖文件 -->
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
              <span class="min-w-0 break-all">home/{{ file.bundlePath }}</span>
            </span>
          </div>

          <!-- 待移除文件 -->
          <div v-if="item.removeFiles?.length" class="flex min-w-0 flex-wrap items-center gap-1.5">
            <span class="shrink-0 text-[11px] text-muted-foreground">
              {{ t("schedulesProposalRemoveFilesLabel") }}:
            </span>
            <span
              v-for="rmName in item.removeFiles"
              :key="rmName"
              class="inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-0.5 font-mono text-[11px] text-destructive line-through"
            >
              <span class="min-w-0 break-all">home/{{ rmName }}</span>
            </span>
          </div>
        </div>

        <!-- 创建必须确认无人值守；已有任务的安全微调直接在卡上一次确认 -->
        <label
          v-if="
            item.action === 'create' &&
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
