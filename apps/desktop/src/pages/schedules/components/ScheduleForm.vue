<script setup lang="ts">
import {
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FileCode2Icon,
  PlusIcon,
  RadarIcon,
  TerminalIcon,
  UsersIcon,
  XIcon,
} from "@lucide/vue";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from "reka-ui";
import { computed, reactive, ref, watch, type Component } from "vue";

import type { GroupRoom } from "../../../shared/api/runtime/groups";
import type {
  ScheduleCreateInput,
  ScheduleDto,
  ScheduleFileDto,
  ScheduleModelSpecDto,
  ScheduleScopeDto,
  ScheduleTriggerDto,
  ScheduleUploadFileInputDto,
} from "../../../shared/api/runtime/schedules";
import AppSelect, { type AppSelectOption } from "../../../shared/components/AppSelect.vue";
import AppTimeSelect from "../../../shared/components/AppTimeSelect.vue";
import type { AgentCard, AvailableProviderModel } from "../../../shared/model/runtime/runtime";
import { showToast } from "../../../shared/model/ui/toast";
import { t } from "../../../shared/model/ui/ui-locale";
import type {
  PendingScheduleDraft,
  PendingScheduleWorkspaceFile,
} from "../model/schedule-draft";
import {
  buildTriggerFromPreset,
  formatFileSize,
  formatScheduleTrigger,
  localTimezone,
  parseTriggerToPreset,
  sortWeekdays,
  type FrequencyPreset,
  type ParsedFrequencyPreset,
  type WeekdayValue,
} from "../model/schedule-view";

export type ScheduleFormSubmitPayload = ScheduleCreateInput & {
  removeFiles?: string[];
};

type PendingUploadItem = {
  id: string;
  name: string;
  size: number;
  upload: ScheduleUploadFileInputDto;
};

const MAX_SINGLE_FILE_BYTES = 10 * 1024 * 1024;

const props = withDefaults(
  defineProps<{
    formId: string;
    mode?: "create" | "edit";
    initial?: ScheduleDto | null;
    draft?: PendingScheduleDraft | null;
    prefillAgentId?: string;
    prefillGroupId?: string;
    agents: AgentCard[];
    groups: GroupRoom[];
    enabledModels: AvailableProviderModel[];
    busy?: boolean;
  }>(),
  {
    mode: "create",
    initial: null,
    draft: null,
    prefillAgentId: "",
    prefillGroupId: "",
    busy: false,
  },
);

const emit = defineEmits<{
  "update:can-submit": [canSubmit: boolean];
  submit: [payload: ScheduleFormSubmitPayload];
}>();

// 解析初始归属：优先编辑初始值，其次对话提议草稿，再次路由预填 query，最后回落第一个会话 Agent
function initialScopeState() {
  const sourceScope = props.initial?.scope ?? props.draft?.scope;
  if (sourceScope) {
    if (sourceScope.type === "group") {
      return {
        scopeType: "group" as const,
        agentId: props.agents[0]?.agentId ?? "personal-assistant",
        groupId: sourceScope.groupId,
        executorAgentId: sourceScope.executorAgentId,
      };
    }
    return {
      scopeType: "agent" as const,
      agentId: sourceScope.agentId,
      groupId: props.groups[0]?.id ?? "",
      executorAgentId: props.groups[0]?.defaultHolderId ?? props.groups[0]?.members[0]?.agentId ?? "",
    };
  }
  if (props.prefillGroupId) {
    const grp = props.groups.find((g) => g.id === props.prefillGroupId) ?? props.groups[0];
    return {
      scopeType: "group" as const,
      agentId: props.agents[0]?.agentId ?? "personal-assistant",
      groupId: props.prefillGroupId,
      executorAgentId: grp?.defaultHolderId || grp?.members[0]?.agentId || "",
    };
  }
  return {
    scopeType: "agent" as const,
    agentId: props.prefillAgentId || props.agents[0]?.agentId || "personal-assistant",
    groupId: props.groups[0]?.id ?? "",
    executorAgentId: props.groups[0]?.defaultHolderId ?? props.groups[0]?.members[0]?.agentId ?? "",
  };
}

function serializeModelKey(ref: { templateId: string; connectionId?: string; modelId: string }): string {
  const conn = ref.connectionId?.trim() || ref.templateId;
  return `${ref.templateId}::${conn}::${ref.modelId}`;
}

const initScope = initialScopeState();
/** 并行触发草稿：定时 / Cron / 条件可重复添加，彼此 OR、无互斥 */
type TimeTriggerDraft = ParsedFrequencyPreset & {
  id: string;
  kind: "time";
};
type ConditionTriggerDraft = {
  id: string;
  kind: "condition";
  command: string;
  interval: string;
};
type TriggerDraft = TimeTriggerDraft | ConditionTriggerDraft;

function newTriggerId(): string {
  return `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function createTimeDraft(preset: FrequencyPreset = "daily"): TimeTriggerDraft {
  const base = parseTriggerToPreset(null);
  return {
    id: newTriggerId(),
    kind: "time",
    ...base,
    preset,
    timezone: base.timezone || localTimezone(),
  };
}

function createConditionDraft(
  seed?: { command?: string; interval?: string },
): ConditionTriggerDraft {
  return {
    id: newTriggerId(),
    kind: "condition",
    command: seed?.command ?? "",
    interval: seed?.interval?.trim() || "1m",
  };
}

function dtoToTriggerDraft(tr: ScheduleTriggerDto): TriggerDraft {
  if (tr.kind === "condition") {
    return createConditionDraft({ command: tr.command, interval: tr.interval });
  }
  const parsed = parseTriggerToPreset(tr);
  return { id: newTriggerId(), kind: "time", ...parsed };
}

function sourceTriggerList(): ScheduleTriggerDto[] {
  const fromDraft = props.draft?.triggers;
  if (Array.isArray(fromDraft) && fromDraft.length > 0) return fromDraft;
  const fromInitial = props.initial?.triggers;
  if (Array.isArray(fromInitial) && fromInitial.length > 0) return fromInitial;
  if (props.draft?.trigger) return [props.draft.trigger];
  if (props.initial?.trigger) return [props.initial.trigger];
  return [];
}

function initialTriggerDrafts(): TriggerDraft[] {
  const list = sourceTriggerList();
  if (list.length === 0) return [createTimeDraft("daily")];
  return list.map((tr) => dtoToTriggerDraft(tr));
}

const form = reactive({
  title: props.draft?.title || props.initial?.title || "",
  scopeType: initScope.scopeType as "agent" | "group",
  agentId: initScope.agentId,
  groupId: props.groups[0]?.id ? initScope.groupId : initScope.groupId,
  executorAgentId: initScope.executorAgentId,
  executionMode: (props.draft?.executionMode ??
    props.initial?.executionMode ??
    "agent") as "agent" | "script",
  command: props.draft?.command ?? props.initial?.command ?? "",
  prompt: props.draft?.prompt || props.initial?.prompt || "",
  modelMode: (props.initial?.model?.mode ?? "inherit") as "inherit" | "fixed",
  fixedModelKey:
    props.initial?.model?.mode === "fixed"
      ? serializeModelKey(props.initial.model.ref)
      : props.enabledModels[0]
        ? serializeModelKey(props.enabledModels[0])
        : "",
  // 编辑已有任务时已具备 unattendedAckAt，默认视为已确认；新建必须手动勾选
  unattendedAck: props.mode === "edit" ? true : false,
});

const triggerDrafts = ref<TriggerDraft[]>(initialTriggerDrafts());
const focusedTriggerId = ref<string>(triggerDrafts.value[0]?.id ?? "");

const focusedTrigger = computed(
  () => triggerDrafts.value.find((d) => d.id === focusedTriggerId.value) ?? null,
);

function triggerDraftTitle(draft: TriggerDraft): string {
  if (draft.kind === "condition") return t("schedulesFlowCondition");
  if (draft.preset === "daily") return t("schedulesFlowDaily");
  if (draft.preset === "weekly") return t("schedulesFlowWeekly");
  if (draft.preset === "interval") return t("schedulesFlowInterval");
  return t("schedulesFlowCron");
}

function triggerDraftIcon(draft: TriggerDraft): Component {
  return draft.kind === "condition" ? RadarIcon : ClockIcon;
}

/** 收起卡上一行摘要，让未聚焦节点也像「可点开编辑」的同构卡片 */
function triggerDraftSummary(draft: TriggerDraft): string {
  try {
    return formatScheduleTrigger(draftToTriggerDto(draft));
  } catch {
    return triggerDraftTitle(draft);
  }
}

const triggerRailNodes = computed(() =>
  triggerDrafts.value.map((draft) => ({
    id: draft.id,
    title: triggerDraftTitle(draft),
    icon: triggerDraftIcon(draft),
    kind: draft.kind,
  })),
);

function focusTriggerNode(id: string): void {
  focusedTriggerId.value = id;
}

function addTimeTrigger(preset: FrequencyPreset = "daily"): void {
  const next = createTimeDraft(preset);
  triggerDrafts.value = [...triggerDrafts.value, next];
  focusedTriggerId.value = next.id;
}

function addConditionTrigger(): void {
  const next = createConditionDraft();
  triggerDrafts.value = [...triggerDrafts.value, next];
  focusedTriggerId.value = next.id;
}

function removeFocusedTriggerNode(): void {
  if (triggerDrafts.value.length <= 1) return;
  const id = focusedTriggerId.value;
  const idx = triggerDrafts.value.findIndex((d) => d.id === id);
  if (idx < 0) return;
  const nextList = triggerDrafts.value.filter((d) => d.id !== id);
  triggerDrafts.value = nextList;
  const fallback = nextList[Math.min(idx, nextList.length - 1)];
  focusedTriggerId.value = fallback?.id ?? nextList[0]!.id;
}

function draftToTriggerDto(draft: TriggerDraft): ScheduleTriggerDto {
  if (draft.kind === "condition") {
    return {
      kind: "condition",
      command: draft.command.trim(),
      interval: draft.interval.trim() || "1m",
    };
  }
  return buildTriggerFromPreset(draft);
}

// 已保存的任务依赖文件（编辑模式）与待移除记录（含对话 update 草稿预标移除）
const draftRemoved = new Set(props.draft?.removeFiles ?? []);
const existingFiles = ref<ScheduleFileDto[]>(
  (props.initial?.files ?? []).filter((f) => !draftRemoved.has(f.path)),
);
const removedFilePaths = ref<string[]>([...draftRemoved]);
// 对话提议草稿带入的会话工作区依赖文件
const draftWorkspaceFiles = ref<PendingScheduleWorkspaceFile[]>([
  ...(props.draft?.workspaceFiles ?? []),
]);
// 本机文件选择器新增的待上传依赖文件
const pendingUploads = ref<PendingUploadItem[]>([]);
const fileInputRef = ref<HTMLInputElement | null>(null);

watch(
  () => props.initial,
  (next) => {
    existingFiles.value = [...(next?.files ?? [])];
    removedFilePaths.value = [];
  },
);

// 异步加载完 groups 后自动补齐默认群与默认执掌者
watch(
  () => props.groups,
  (list) => {
    if (!form.groupId && list.length > 0) {
      form.groupId = props.prefillGroupId || list[0]!.id;
    }
    const currentGroup = list.find((g) => g.id === form.groupId);
    if (currentGroup && !currentGroup.members.some((m) => m.agentId === form.executorAgentId)) {
      form.executorAgentId =
        currentGroup.defaultHolderId || currentGroup.members[0]?.agentId || "";
    }
  },
  { immediate: true },
);

watch(
  () => form.groupId,
  (gid) => {
    const grp = props.groups.find((g) => g.id === gid);
    if (grp && !grp.members.some((m) => m.agentId === form.executorAgentId)) {
      form.executorAgentId = grp.defaultHolderId || grp.members[0]?.agentId || "";
    }
  },
);

watch(
  () => props.enabledModels,
  (models) => {
    if (!form.fixedModelKey && models.length > 0) {
      form.fixedModelKey = serializeModelKey(models[0]!);
    }
  },
  { immediate: true },
);

const agentOptions = computed<AppSelectOption[]>(() =>
  props.agents.map((a) => ({
    value: a.agentId,
    label: a.remark?.trim() ? `${a.remark} (${a.name})` : a.name,
    hint: a.role,
  })),
);

const groupOptions = computed<AppSelectOption[]>(() =>
  props.groups.map((g) => ({
    value: g.id,
    label: g.title?.trim() || g.id,
    hint: `${g.members.length}`,
  })),
);

const executorOptions = computed<AppSelectOption[]>(() => {
  const grp = props.groups.find((g) => g.id === form.groupId);
  if (!grp) return [];
  return grp.members.map((m) => ({
    value: m.agentId,
    label: m.name || m.agentId,
  }));
});

const modelOptions = computed<AppSelectOption[]>(() =>
  props.enabledModels.map((m) => ({
    value: serializeModelKey(m),
    label: m.name || m.modelId,
    hint: m.label,
    icon: m.vendorId,
  })),
);

/** 编辑页顶栏 pipeline 摘要：与详情流同语汇，点击滚到对应阶 */
type PipelineStageId = "trigger" | "executor" | "scope";

const pipelineTriggerMeta = computed(() => {
  const parts = triggerRailNodes.value.map((n) => n.title);
  const focused = focusedTrigger.value;
  return {
    label: parts.join(` ${t("schedulesFlowOr")} `),
    icon: focused ? triggerDraftIcon(focused) : ClockIcon,
  };
});

const pipelineScopeLabel = computed(() => {
  if (form.scopeType === "group") {
    return (
      groupOptions.value.find((o) => o.value === form.groupId)?.label ||
      t("schedulesFlowScope")
    );
  }
  return (
    agentOptions.value.find((o) => o.value === form.agentId)?.label ||
    t("schedulesFlowScope")
  );
});

const pipelineStages = computed(() => {
  const isScript = form.executionMode === "script";
  return [
    {
      id: "trigger" as const,
      hint: t("schedulesSectionTrigger"),
      label: pipelineTriggerMeta.value.label,
      icon: pipelineTriggerMeta.value.icon,
    },
    {
      id: "executor" as const,
      hint: t("schedulesSectionExecutor"),
      label: isScript ? t("schedulesFlowCode") : t("schedulesFlowModel"),
      icon: isScript ? TerminalIcon : BotIcon,
    },
    {
      id: "scope" as const,
      hint: t("schedulesFlowScope"),
      label: pipelineScopeLabel.value,
      icon: form.scopeType === "group" ? UsersIcon : BotIcon,
    },
  ];
});

/** 只滚表单所在 overflow 容器，避免 scrollIntoView 连带顶栏被顶出视口 */
function findFormScrollParent(el: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = el.parentElement;
  while (node && node !== document.body) {
    const { overflowY } = getComputedStyle(node);
    if (
      (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

function scrollToPipelineStage(id: PipelineStageId): void {
  const formEl = document.getElementById(props.formId);
  const el = formEl?.querySelector(`[data-pipeline-stage="${id}"]`);
  const nav = formEl?.querySelector("[data-testid='schedule-form-pipeline']");
  if (!(el instanceof HTMLElement)) return;

  const scroller = findFormScrollParent(el);
  if (!scroller) return;

  // sticky pipeline 占高：目标滚到其下方，不被挡住
  const navH = nav instanceof HTMLElement ? nav.getBoundingClientRect().height : 0;
  const gap = 10;
  const delta =
    el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - navH - gap;
  scroller.scrollTo({ top: Math.max(0, scroller.scrollTop + delta), behavior: "smooth" });
}

// 定时触发一种：每天 / 每周 / 间隔 / 自定义 Cron 同属频率页签（不再另开「添加 Cron」入口）
const presetTabs = computed<Array<{ id: FrequencyPreset; label: string }>>(() => [
  { id: "daily", label: t("schedulesPresetDaily") },
  { id: "weekly", label: t("schedulesPresetWeekly") },
  { id: "interval", label: t("schedulesPresetInterval") },
  { id: "cron", label: t("schedulesPresetCron") },
]);

/** 周一→周日芯片；可多选，至少保留一天。 */
const weekdayOptions = computed<Array<{ value: WeekdayValue; label: string }>>(() => [
  { value: "1", label: t("schedulesWeekday1") },
  { value: "2", label: t("schedulesWeekday2") },
  { value: "3", label: t("schedulesWeekday3") },
  { value: "4", label: t("schedulesWeekday4") },
  { value: "5", label: t("schedulesWeekday5") },
  { value: "6", label: t("schedulesWeekday6") },
  { value: "0", label: t("schedulesWeekday0") },
]);

/** 作用在当前聚焦的定时草稿上 */
function toggleWeekday(day: WeekdayValue): void {
  if (props.busy) return;
  const node = focusedTrigger.value;
  if (!node || node.kind !== "time") return;
  const selected = new Set(node.weekdays);
  if (selected.has(day)) {
    if (selected.size <= 1) return;
    selected.delete(day);
  } else {
    selected.add(day);
  }
  node.weekdays = sortWeekdays([...selected]);
}

const intervalUnitOptions = computed<AppSelectOption[]>(() => [
  { value: "m", label: t("schedulesIntervalUnitM") },
  { value: "h", label: t("schedulesIntervalUnitH") },
  { value: "d", label: t("schedulesIntervalUnitD") },
]);

const hasAnyFiles = computed(
  () =>
    existingFiles.value.length > 0 ||
    draftWorkspaceFiles.value.length > 0 ||
    pendingUploads.value.length > 0,
);

const canSubmit = computed(() => {
  if (!form.title.trim()) return false;
  if (form.executionMode === "script") {
    if (!form.command.trim()) return false;
  } else if (!form.prompt.trim()) {
    return false;
  }
  if (!form.unattendedAck) return false;
  if (form.scopeType === "agent" && !form.agentId) return false;
  if (form.scopeType === "group" && (!form.groupId || !form.executorAgentId)) return false;
  if (triggerDrafts.value.length === 0) return false;
  for (const draft of triggerDrafts.value) {
    if (draft.kind === "condition") {
      if (!draft.command.trim()) return false;
      continue;
    }
    if (draft.preset === "cron" && draft.cronExpr.trim().split(/\s+/).length !== 5) return false;
    if (draft.preset === "weekly" && draft.weekdays.length === 0) return false;
    if (
      draft.preset === "interval" &&
      (!Number.isFinite(draft.intervalAmount) || draft.intervalAmount < 1)
    ) {
      return false;
    }
  }
  if (form.executionMode !== "script" && form.modelMode === "fixed" && !form.fixedModelKey) {
    return false;
  }
  return true;
});

watch(
  canSubmit,
  (val) => {
    emit("update:can-submit", val);
  },
  { immediate: true },
);

function openFilePicker(): void {
  if (props.busy) return;
  fileInputRef.value?.click();
}

async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunks: string[] = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return btoa(chunks.join(""));
}

async function onFilesPicked(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement | null;
  const list = target?.files ? Array.from(target.files) : [];
  if (target) target.value = "";
  if (list.length === 0) return;

  for (const file of list) {
    const cleanName = (file.name || "file").trim();
    if (file.size > MAX_SINGLE_FILE_BYTES) {
      showToast(`${cleanName}: > 10MB`, "error");
      continue;
    }
    const nativePath =
      typeof window !== "undefined" ? (window.agentUp?.filePathForStaging?.(file) ?? null) : null;
    try {
      const upload: ScheduleUploadFileInputDto = nativePath
        ? { name: cleanName, sourcePath: nativePath }
        : { name: cleanName, contentBase64: await fileToBase64(file) };
      // 同名覆盖替换，保持包内路径清晰
      pendingUploads.value = [
        ...pendingUploads.value.filter((item) => item.name !== cleanName),
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: cleanName,
          size: file.size,
          upload,
        },
      ];
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to read file", "error");
    }
  }
}

function removeExistingFile(relPath: string): void {
  existingFiles.value = existingFiles.value.filter((f) => f.path !== relPath);
  if (!removedFilePaths.value.includes(relPath)) {
    removedFilePaths.value.push(relPath);
  }
}

function removeDraftWorkspaceFile(sourcePath: string): void {
  draftWorkspaceFiles.value = draftWorkspaceFiles.value.filter(
    (item) => item.sourcePath !== sourcePath,
  );
}

function removePendingUpload(id: string): void {
  pendingUploads.value = pendingUploads.value.filter((item) => item.id !== id);
}

function resolveModelPayload(): ScheduleModelSpecDto {
  if (form.modelMode !== "fixed") return { mode: "inherit" };
  const [templateId = "", connectionId = "", modelId = ""] = form.fixedModelKey.split("::");
  return {
    mode: "fixed",
    ref: {
      templateId,
      modelId,
      ...(connectionId && connectionId !== templateId ? { connectionId } : {}),
    },
  };
}

function handleSubmit(): void {
  if (!canSubmit.value || props.busy) return;
  const scope: ScheduleScopeDto =
    form.scopeType === "group"
      ? {
          type: "group",
          groupId: form.groupId,
          executorAgentId: form.executorAgentId,
        }
      : {
          type: "agent",
          agentId: form.agentId,
        };
  const triggers = triggerDrafts.value.map((d) => draftToTriggerDto(d));
  const trigger = triggers[0]!;
  const workspaceFiles =
    draftWorkspaceFiles.value.length > 0
      ? draftWorkspaceFiles.value.map((f) => ({
          sourcePath: f.sourcePath,
          targetPath: f.targetPath,
        }))
      : undefined;
  const uploadFiles =
    pendingUploads.value.length > 0
      ? pendingUploads.value.map((item) => item.upload)
      : undefined;
  const removeFiles =
    removedFilePaths.value.length > 0 ? [...removedFilePaths.value] : undefined;

  emit("submit", {
    title: form.title.trim(),
    scope,
    executionMode: form.executionMode,
    ...(form.executionMode === "script" || form.command.trim()
      ? { command: form.command.trim() }
      : {}),
    prompt: form.prompt.trim(),
    trigger,
    triggers,
    model: resolveModelPayload(),
    unattendedAck: form.unattendedAck,
    ...(workspaceFiles ? { workspaceFiles } : {}),
    ...(uploadFiles ? { uploadFiles } : {}),
    ...(removeFiles ? { removeFiles } : {}),
  });
}
</script>

<template>
  <form :id="formId" class="flex flex-col gap-4" @submit.prevent="handleSubmit">
    <!-- 顶栏 pipeline：触发 → 执行 → 归属，活摘要 + 锚点跳转 -->
    <nav
      data-testid="schedule-form-pipeline"
      class="sticky top-0 z-10 flex items-stretch gap-1.5 rounded-xl border border-rule bg-paper/95 px-3 py-2.5 backdrop-blur-sm"
      :aria-label="t('schedulesDetailFlowAria')"
    >
      <template v-for="(stage, index) in pipelineStages" :key="stage.id">
        <ChevronRightIcon
          v-if="index > 0"
          class="mt-0.5 size-3.5 shrink-0 self-center text-muted-foreground/55"
          aria-hidden="true"
        />
        <button
          type="button"
          :data-testid="`schedule-pipeline-nav-${stage.id}`"
          class="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg border border-rule bg-background px-2.5 py-2 text-left outline-none transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40"
          @click="scrollToPipelineStage(stage.id)"
        >
          <span
            class="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-[11px] font-semibold text-foreground"
            aria-hidden="true"
          >
            {{ index + 1 }}
          </span>
          <component
            :is="stage.icon"
            class="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span class="flex min-w-0 flex-col leading-tight">
            <span class="text-[11px] text-muted-foreground">{{ stage.hint }}</span>
            <span class="truncate text-xs font-medium text-foreground">{{ stage.label }}</span>
          </span>
        </button>
      </template>
    </nav>

    <!-- 任务名称（管线外身份，必填） -->
    <div class="flex flex-col gap-1.5">
      <label for="schedule-title-input" class="text-sm font-medium text-foreground">
        {{ t("schedulesFieldTitle") }}
        <span class="text-destructive" aria-hidden="true">*</span>
      </label>
      <input
        id="schedule-title-input"
        v-model="form.title"
        type="text"
        maxlength="120"
        required
        :disabled="busy"
        :placeholder="t('schedulesFieldTitlePlaceholder')"
        class="min-h-9 rounded-lg border border-rule bg-paper px-3 text-sm text-foreground outline-none transition focus:border-foreground/30 focus:ring-2 focus:ring-accent/15 disabled:cursor-not-allowed disabled:border-rule/50 disabled:bg-muted disabled:text-muted-foreground disabled:placeholder:text-muted-foreground/60"
      />
    </div>

    <!-- ① 触发：并行节点轨道（聚焦大号可编，失焦只留类型） -->
    <div
      class="flex flex-col gap-3 rounded-xl border border-rule bg-paper p-4"
      data-testid="schedule-section-trigger"
      data-pipeline-stage="trigger"
    >
      <div class="flex items-start gap-3">
        <span
          class="grid size-7 shrink-0 place-items-center rounded-lg bg-muted text-xs font-semibold text-foreground"
          aria-hidden="true"
        >
          1
        </span>
        <div class="flex min-w-0 flex-col gap-1">
          <span class="text-sm font-medium text-foreground">
            {{ t("schedulesSectionTrigger") }}
            <span class="text-destructive" aria-hidden="true">*</span>
          </span>
          <p class="m-0 text-xs text-muted-foreground">{{ t("schedulesSectionTriggerHint") }}</p>
        </div>
      </div>

      <!-- 触发器：纵向同构卡片；收起也显示摘要+点击编辑，聚焦只展开表单 -->
      <div
        class="flex flex-col gap-2"
        role="list"
        :aria-label="t('schedulesSectionTrigger')"
      >
        <template v-for="(draft, index) in triggerDrafts" :key="draft.id">
          <!-- 或：多触发并联 -->
          <div
            v-if="index > 0"
            class="flex items-center gap-2 px-1"
            aria-hidden="true"
          >
            <span class="h-px flex-1 bg-rule" />
            <span class="shrink-0 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              {{ t("schedulesFlowOr") }}
            </span>
            <span class="h-px flex-1 bg-rule" />
          </div>

          <!-- 收起：与展开同圆角/边框家族，一眼是可点开的卡 -->
          <button
            v-if="focusedTriggerId !== draft.id"
            type="button"
            role="listitem"
            :data-testid="`schedule-trigger-chip-${draft.id}`"
            class="group flex w-full items-center gap-3 rounded-xl border border-rule bg-bubble px-3.5 py-3 text-left outline-none transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed disabled:opacity-55"
            :aria-expanded="false"
            :aria-label="`${triggerDraftTitle(draft)}，${t('schedulesTriggerSelectHint')}`"
            :disabled="busy"
            @click="focusTriggerNode(draft.id)"
          >
            <span
              class="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground"
              aria-hidden="true"
            >
              <component :is="triggerDraftIcon(draft)" class="size-4" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-semibold text-foreground">
                {{ triggerDraftTitle(draft) }}
              </span>
              <span class="mt-0.5 block truncate text-xs text-muted-foreground">
                {{ triggerDraftSummary(draft) }}
              </span>
            </span>
            <span class="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
              <span class="hidden sm:inline">{{ t("schedulesTriggerSelectHint") }}</span>
              <ChevronRightIcon
                class="size-4 transition group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            </span>
          </button>

          <!-- 展开：同一卡壳，顶栏标明编辑中，下方才是表单 -->
          <div
            v-else
            role="listitem"
            class="flex w-full flex-col overflow-hidden rounded-xl border border-rule bg-bubble ring-1 ring-foreground/10"
            :data-testid="
              draft.kind === 'condition'
                ? 'schedule-condition-trigger'
                : 'schedule-trigger-primary'
            "
            :aria-expanded="true"
          >
            <div class="flex items-center justify-between gap-2 border-b border-rule bg-muted/60 px-3.5 py-2.5">
              <div class="flex min-w-0 items-center gap-2.5">
                <span
                  class="grid size-8 shrink-0 place-items-center rounded-lg bg-bubble text-foreground"
                  aria-hidden="true"
                >
                  <component :is="triggerDraftIcon(draft)" class="size-3.5" />
                </span>
                <div class="min-w-0">
                  <div class="truncate text-sm font-semibold text-foreground">
                    {{ triggerDraftTitle(draft) }}
                  </div>
                  <div class="text-[11px] text-muted-foreground">
                    {{ t("schedulesTriggerEditing") }}
                  </div>
                </div>
                <ChevronDownIcon
                  class="size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
              </div>
              <button
                v-if="triggerDrafts.length > 1"
                type="button"
                class="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition hover:bg-bubble hover:text-foreground"
                :disabled="busy"
                :data-testid="
                  draft.kind === 'condition'
                    ? 'schedule-remove-condition'
                    : 'schedule-remove-trigger'
                "
                @click="removeFocusedTriggerNode"
              >
                <XIcon class="size-3.5" aria-hidden="true" />
                {{ t("schedulesRemoveTrigger") }}
              </button>
            </div>

            <div class="flex flex-col gap-3 p-3.5">
              <!-- 定时 / Cron 编辑 -->
              <template v-if="draft.kind === 'time'">
                <span class="text-xs font-medium text-muted-foreground">
                  {{ t("schedulesFieldFrequency") }}
                </span>
                <div class="flex flex-wrap gap-1.5">
                  <button
                    v-for="tab in presetTabs"
                    :key="tab.id"
                    type="button"
                    class="min-h-8 rounded-lg px-3 text-xs font-medium transition"
                    :class="
                      draft.preset === tab.id
                        ? 'bg-muted font-semibold text-foreground'
                        : 'bg-paper text-muted-foreground hover:bg-muted hover:text-foreground'
                    "
                    @click="draft.preset = tab.id"
                  >
                    {{ tab.label }}
                  </button>
                </div>

                <div
                  v-if="draft.preset === 'daily' || draft.preset === 'weekly'"
                  class="flex flex-col gap-3"
                >
                  <div v-if="draft.preset === 'weekly'" class="flex min-w-0 flex-col gap-1.5">
                    <span class="text-xs leading-4 text-muted-foreground">
                      {{ t("schedulesFieldWeekday") }}
                      <span class="text-destructive" aria-hidden="true">*</span>
                    </span>
                    <div
                      class="flex flex-wrap gap-1.5"
                      role="group"
                      :aria-label="t('schedulesFieldWeekday')"
                      data-testid="schedule-weekday-multi"
                    >
                      <button
                        v-for="opt in weekdayOptions"
                        :key="opt.value"
                        type="button"
                        class="min-h-8 min-w-9 rounded-lg px-2.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:bg-inherit disabled:hover:text-inherit"
                        :class="
                          draft.weekdays.includes(opt.value)
                            ? 'bg-muted font-semibold text-foreground'
                            : 'bg-paper text-muted-foreground hover:bg-muted hover:text-foreground'
                        "
                        :aria-pressed="draft.weekdays.includes(opt.value)"
                        :disabled="busy"
                        @click="toggleWeekday(opt.value)"
                      >
                        {{ opt.label }}
                      </button>
                    </div>
                  </div>
                  <div class="flex min-w-0 flex-col gap-1.5 sm:max-w-xs">
                    <span class="text-xs leading-4 text-muted-foreground">
                      {{ t("schedulesFieldTime") }}
                      <span class="text-destructive" aria-hidden="true">*</span>
                    </span>
                    <AppTimeSelect
                      v-model="draft.time"
                      hide-label
                      :label="t('schedulesFieldTime')"
                      :hour-label="t('schedulesTimeHour')"
                      :minute-label="t('schedulesTimeMinute')"
                      :disabled="busy"
                    />
                  </div>
                </div>

                <div
                  v-else-if="draft.preset === 'interval'"
                  class="grid items-start gap-3 sm:grid-cols-2"
                >
                  <div class="flex min-w-0 flex-col gap-1.5">
                    <label
                      :for="`schedule-interval-amount-${draft.id}`"
                      class="text-xs leading-4 text-muted-foreground"
                    >
                      {{ t("schedulesFieldIntervalAmount") }}
                      <span class="text-destructive" aria-hidden="true">*</span>
                    </label>
                    <input
                      :id="`schedule-interval-amount-${draft.id}`"
                      v-model.number="draft.intervalAmount"
                      type="number"
                      min="1"
                      max="365"
                      :disabled="busy"
                      class="box-border min-h-9 w-full rounded-lg border border-rule/80 bg-paper px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-accent/15 disabled:cursor-not-allowed disabled:border-rule/50 disabled:bg-muted disabled:text-muted-foreground disabled:placeholder:text-muted-foreground/60"
                    />
                  </div>
                  <div class="flex min-w-0 flex-col gap-1.5">
                    <span class="text-xs leading-4 text-muted-foreground">
                      {{ t("schedulesFieldIntervalUnit") }}
                      <span class="text-destructive" aria-hidden="true">*</span>
                    </span>
                    <AppSelect
                      v-model="draft.intervalUnit"
                      hide-label
                      :label="t('schedulesFieldIntervalUnit')"
                      :options="intervalUnitOptions"
                      :disabled="busy"
                    />
                  </div>
                </div>

                <div v-else class="flex min-w-0 flex-col gap-1.5">
                  <label
                    :for="`schedule-cron-input-${draft.id}`"
                    class="text-xs leading-4 text-muted-foreground"
                  >
                    {{ t("schedulesFieldCronExpr") }}
                    <span class="text-destructive" aria-hidden="true">*</span>
                  </label>
                  <input
                    :id="`schedule-cron-input-${draft.id}`"
                    v-model="draft.cronExpr"
                    type="text"
                    placeholder="0 9 * * 1-5"
                    :disabled="busy"
                    class="box-border min-h-9 w-full rounded-lg border border-rule/80 bg-paper px-3 font-mono text-sm text-foreground outline-none focus:ring-2 focus:ring-accent/15 disabled:cursor-not-allowed disabled:border-rule/50 disabled:bg-muted disabled:text-muted-foreground disabled:placeholder:text-muted-foreground/60"
                  />
                </div>
                <!-- 时区仍写入 draft.timezone（本机默认），表单不展示 -->
              </template>

              <!-- 条件探针编辑；可重复添加 -->
              <template v-else>
                <p class="m-0 text-xs text-muted-foreground">
                  {{ t("schedulesConditionTriggerHint") }}
                </p>
                <div class="grid items-start gap-3 sm:grid-cols-[1fr_8rem]">
                  <div class="flex min-w-0 flex-col gap-1.5">
                    <label
                      :for="`schedule-condition-command-${draft.id}`"
                      class="text-xs leading-4 text-muted-foreground"
                    >
                      {{ t("schedulesConditionCommand") }}
                      <span class="text-destructive" aria-hidden="true">*</span>
                    </label>
                    <textarea
                      :id="`schedule-condition-command-${draft.id}`"
                      v-model="draft.command"
                      rows="2"
                      :disabled="busy"
                      :placeholder="t('schedulesConditionCommandPlaceholder')"
                      class="box-border min-h-16 w-full resize-y rounded-lg border border-rule/80 bg-paper px-3 py-2 font-mono text-sm text-foreground outline-none focus:ring-2 focus:ring-accent/15 disabled:cursor-not-allowed disabled:resize-none disabled:border-rule/50 disabled:bg-muted disabled:text-muted-foreground disabled:placeholder:text-muted-foreground/60"
                    />
                  </div>
                  <div class="flex min-w-0 flex-col gap-1.5">
                    <label
                      :for="`schedule-condition-interval-${draft.id}`"
                      class="text-xs leading-4 text-muted-foreground"
                    >
                      {{ t("schedulesConditionInterval") }}
                    </label>
                    <input
                      :id="`schedule-condition-interval-${draft.id}`"
                      v-model="draft.interval"
                      type="text"
                      :disabled="busy"
                      placeholder="1m"
                      class="box-border min-h-9 w-full rounded-lg border border-rule/80 bg-paper px-3 font-mono text-sm text-foreground outline-none focus:ring-2 focus:ring-accent/15 disabled:cursor-not-allowed disabled:border-rule/50 disabled:bg-muted disabled:text-muted-foreground disabled:placeholder:text-muted-foreground/60"
                    />
                  </div>
                </div>
              </template>
            </div>
          </div>
        </template>

        <!-- 底栏添加：整行虚线卡，与触发卡同宽，Portal 菜单 -->
        <DropdownMenuRoot>
          <DropdownMenuTrigger as-child :disabled="busy">
            <button
              type="button"
              data-testid="schedule-add-trigger"
              class="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-foreground/20 bg-background/60 px-3 text-sm font-medium text-muted-foreground outline-none transition hover:border-foreground/30 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50"
              :aria-label="t('schedulesAddTriggerAria')"
              :disabled="busy"
            >
              <PlusIcon class="size-4" aria-hidden="true" />
              {{ t("schedulesAddTrigger") }}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent
              align="center"
              :side-offset="8"
              class="z-50 flex min-w-44 flex-col gap-0.5 rounded-xl border border-rule bg-bubble p-1.5 text-foreground shadow-md"
            >
              <DropdownMenuItem
                data-testid="schedule-add-time-trigger"
                class="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-2.5 text-xs font-medium outline-none transition data-[highlighted]:bg-muted"
                @select="addTimeTrigger('daily')"
              >
                <ClockIcon class="size-3.5 text-muted-foreground" aria-hidden="true" />
                {{ t("schedulesAddTimeTrigger") }}
              </DropdownMenuItem>
              <DropdownMenuItem
                data-testid="schedule-add-condition-trigger"
                class="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-2.5 text-xs font-medium outline-none transition data-[highlighted]:bg-muted"
                @select="addConditionTrigger"
              >
                <RadarIcon class="size-3.5 text-muted-foreground" aria-hidden="true" />
                {{ t("schedulesAddConditionTrigger") }}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenuRoot>
      </div>
    </div>

    <!-- 阶间竖向连接（视觉 pipeline） -->
    <div class="flex justify-center" aria-hidden="true">
      <div class="h-4 w-px bg-rule" />
    </div>

    <!-- ② 执行：模型 / 代码 + 依赖文件 + 模型选择 -->
    <div
      class="flex flex-col gap-2.5 rounded-xl border border-rule bg-paper p-4"
      data-testid="schedule-section-executor"
      data-pipeline-stage="executor"
    >
      <div class="flex items-start gap-3">
        <span
          class="grid size-7 shrink-0 place-items-center rounded-lg bg-muted text-xs font-semibold text-foreground"
          aria-hidden="true"
        >
          2
        </span>
        <div class="flex min-w-0 flex-col gap-0.5">
          <span class="text-sm font-medium text-foreground">{{ t("schedulesSectionExecutor") }}</span>
          <span class="text-xs text-muted-foreground">{{ t("schedulesFieldMode") }}</span>
        </div>
      </div>
      <div class="grid gap-2 sm:grid-cols-2">
        <button
          type="button"
          data-testid="schedule-mode-agent"
          :disabled="busy"
          class="flex flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50"
          :class="
            form.executionMode === 'agent'
              ? 'border-foreground/25 bg-muted text-foreground'
              : 'border-rule bg-background text-muted-foreground hover:text-foreground'
          "
          @click="form.executionMode = 'agent'"
        >
          <span class="text-xs font-semibold text-foreground">{{ t("schedulesModeAgent") }}</span>
          <span class="text-[11px] leading-snug text-muted-foreground">
            {{ t("schedulesModeAgentDesc") }}
          </span>
        </button>
        <button
          type="button"
          data-testid="schedule-mode-script"
          :disabled="busy"
          class="flex flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50"
          :class="
            form.executionMode === 'script'
              ? 'border-foreground/25 bg-muted text-foreground'
              : 'border-rule bg-background text-muted-foreground hover:text-foreground'
          "
          @click="form.executionMode = 'script'"
        >
          <span class="text-xs font-semibold text-foreground">{{ t("schedulesModeScript") }}</span>
          <span class="text-[11px] leading-snug text-muted-foreground">
            {{ t("schedulesModeScriptDesc") }}
          </span>
        </button>
      </div>

      <!-- 纯脚本直跑模式：执行命令（必填）+ 可选备注 -->
      <template v-if="form.executionMode === 'script'">
        <div class="flex flex-col gap-1.5">
          <label for="schedule-command-input" class="text-sm font-medium text-foreground">
            {{ t("schedulesFieldCommand") }}
            <span class="text-destructive" aria-hidden="true">*</span>
          </label>
          <textarea
            id="schedule-command-input"
            v-model="form.command"
            data-testid="schedule-command-input"
            rows="3"
            required
            :disabled="busy"
            :placeholder="t('schedulesFieldCommandPlaceholder')"
            class="box-border min-h-20 w-full resize-y rounded-xl border border-rule bg-background px-3 py-2.5 font-mono text-sm leading-relaxed text-foreground outline-none transition focus:border-foreground/30 focus:ring-2 focus:ring-accent/15 disabled:cursor-not-allowed disabled:resize-none disabled:border-rule/50 disabled:bg-muted disabled:text-muted-foreground disabled:placeholder:text-muted-foreground/60"
          />
          <p class="m-0 text-xs leading-relaxed text-muted-foreground">
            {{ t("schedulesFieldCommandHint") }}
          </p>
        </div>

        <div class="flex flex-col gap-1.5">
          <label for="schedule-script-note-input" class="text-sm font-medium text-foreground">
            {{ t("schedulesFieldScriptNote") }}
          </label>
          <textarea
            id="schedule-script-note-input"
            v-model="form.prompt"
            rows="2"
            :disabled="busy"
            :placeholder="t('schedulesFieldScriptNotePlaceholder')"
            class="rounded-xl border border-rule bg-background p-3 text-sm leading-relaxed text-foreground outline-none transition focus:border-foreground/30 focus:ring-2 focus:ring-accent/15 disabled:cursor-not-allowed disabled:resize-none disabled:border-rule/50 disabled:bg-muted disabled:text-muted-foreground disabled:placeholder:text-muted-foreground/60"
          />
        </div>
      </template>

      <!-- AI 智能体模式：任务指令 Prompt（必填） -->
      <div v-else class="flex flex-col gap-1.5">
        <label for="schedule-prompt-input" class="text-sm font-medium text-foreground">
          {{ t("schedulesFieldPrompt") }}
          <span class="text-destructive" aria-hidden="true">*</span>
        </label>
        <textarea
          id="schedule-prompt-input"
          v-model="form.prompt"
          rows="5"
          required
          :disabled="busy"
          :placeholder="t('schedulesFieldPromptPlaceholder')"
          class="rounded-xl border border-rule bg-background p-3 text-sm leading-relaxed text-foreground outline-none transition focus:border-foreground/30 focus:ring-2 focus:ring-accent/15 disabled:cursor-not-allowed disabled:resize-none disabled:border-rule/50 disabled:bg-muted disabled:text-muted-foreground disabled:placeholder:text-muted-foreground/60"
        />
      </div>

      <!-- 任务依赖文件（可选，归入执行阶） -->
    <div
      data-testid="schedule-files-section"
      class="flex flex-col gap-2.5 border-t border-rule pt-3"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-sm font-medium text-foreground">
          {{ t("schedulesFieldFiles") }}
        </span>
        <button
          type="button"
          data-testid="schedule-add-file-button"
          class="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-rule bg-background px-2.5 text-xs font-medium text-foreground outline-none transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50"
          :disabled="busy"
          @click="openFilePicker"
        >
          <PlusIcon class="size-3.5" aria-hidden="true" />
          <span>{{ t("schedulesFilesAdd") }}</span>
        </button>
        <input
          ref="fileInputRef"
          type="file"
          multiple
          data-testid="schedule-file-input"
          class="sr-only"
          @change="onFilesPicked"
        />
      </div>

      <p class="m-0 text-xs leading-relaxed text-muted-foreground">
        {{ t("schedulesFieldFilesHint") }}
      </p>

      <div
        v-if="!hasAnyFiles"
        class="rounded-lg border border-dashed border-rule bg-background/60 px-3 py-2.5 text-xs text-muted-foreground"
      >
        {{ t("schedulesFilesEmpty") }}
      </div>

      <div v-else class="flex flex-col gap-1.5">
        <!-- 已归档在任务目录中的依赖文件 -->
        <div
          v-for="item in existingFiles"
          :key="`existing-${item.path}`"
          :data-testid="`schedule-existing-file-${item.path}`"
          class="flex items-center justify-between gap-2 rounded-lg border border-rule bg-background px-3 py-2"
        >
          <div class="flex min-w-0 items-center gap-2">
            <FileCode2Icon class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span class="truncate font-mono text-xs font-medium text-foreground">
              ATTACHMENTS/{{ item.path }}
            </span>
            <span class="shrink-0 text-[11px] text-muted-foreground">
              {{ formatFileSize(item.size) }}
            </span>
          </div>
          <button
            type="button"
            class="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition hover:bg-muted hover:text-foreground"
            :aria-label="t('schedulesFilesRemove')"
            :disabled="busy"
            @click="removeExistingFile(item.path)"
          >
            <XIcon class="size-3.5" aria-hidden="true" />
          </button>
        </div>

        <!-- 从对话工作区预填的依赖文件（保存时拷入任务目录） -->
        <div
          v-for="wf in draftWorkspaceFiles"
          :key="`ws-${wf.sourcePath}`"
          :data-testid="`schedule-workspace-file-${wf.targetPath}`"
          class="flex items-center justify-between gap-2 rounded-lg border border-rule bg-background px-3 py-2"
        >
          <div class="flex min-w-0 items-center gap-2">
            <FileCode2Icon class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span class="truncate font-mono text-xs font-medium text-foreground">
              ATTACHMENTS/{{ wf.targetPath }}
            </span>
            <span class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
              {{ t("schedulesFilesWorkspaceTag") }} ({{ wf.sourcePath }})
            </span>
          </div>
          <button
            type="button"
            class="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition hover:bg-muted hover:text-foreground"
            :aria-label="t('schedulesFilesRemove')"
            :disabled="busy"
            @click="removeDraftWorkspaceFile(wf.sourcePath)"
          >
            <XIcon class="size-3.5" aria-hidden="true" />
          </button>
        </div>

        <!-- 新选择的本地待上传文件 -->
        <div
          v-for="up in pendingUploads"
          :key="up.id"
          :data-testid="`schedule-pending-file-${up.name}`"
          class="flex items-center justify-between gap-2 rounded-lg border border-rule bg-background px-3 py-2"
        >
          <div class="flex min-w-0 items-center gap-2">
            <FileCode2Icon class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span class="truncate font-mono text-xs font-medium text-foreground">
              ATTACHMENTS/{{ up.name }}
            </span>
            <span class="shrink-0 text-[11px] text-muted-foreground">
              {{ formatFileSize(up.size) }}
            </span>
            <span class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
              {{ t("schedulesFilesPendingTag") }}
            </span>
          </div>
          <button
            type="button"
            class="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition hover:bg-muted hover:text-foreground"
            :aria-label="t('schedulesFilesRemove')"
            :disabled="busy"
            @click="removePendingUpload(up.id)"
          >
            <XIcon class="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>

      <!-- 模型继承或固定（仅智能体模式；归入执行阶） -->
      <div
        v-if="form.executionMode !== 'script'"
        data-testid="schedule-model-section"
        class="flex flex-col gap-2.5 border-t border-rule pt-3"
      >
        <span class="text-sm font-medium text-foreground">{{ t("schedulesFieldModel") }}</span>
        <label
          class="flex items-center gap-2 text-sm text-foreground"
          :class="busy ? 'cursor-not-allowed text-muted-foreground' : 'cursor-pointer'"
        >
          <input
            v-model="form.modelMode"
            type="radio"
            value="inherit"
            class="size-4 accent-accent disabled:cursor-not-allowed"
            :disabled="busy"
          />
          <span>{{ t("schedulesModelInherit") }}</span>
        </label>
        <label
          class="flex items-center gap-2 text-sm text-foreground"
          :class="
            busy || modelOptions.length === 0
              ? 'cursor-not-allowed text-muted-foreground'
              : 'cursor-pointer'
          "
        >
          <input
            v-model="form.modelMode"
            type="radio"
            value="fixed"
            class="size-4 accent-accent disabled:cursor-not-allowed"
            :disabled="busy || modelOptions.length === 0"
          />
          <span>{{ t("schedulesModelFixed") }}</span>
        </label>
        <div v-if="form.modelMode === 'fixed'" class="flex flex-col gap-1.5 pt-1">
          <span class="text-xs text-muted-foreground">
            {{ t("schedulesModelSelectPlaceholder") }}
            <span class="text-destructive" aria-hidden="true">*</span>
          </span>
          <AppSelect
            v-model="form.fixedModelKey"
            :label="t('schedulesModelSelectPlaceholder')"
            :options="modelOptions"
            :disabled="busy || modelOptions.length === 0"
          />
        </div>
      </div>
    </div>

    <!-- 阶间竖向连接 -->
    <div class="flex justify-center" aria-hidden="true">
      <div class="h-4 w-px bg-rule" />
    </div>

    <!-- ③ 归属：一对一 Agent / 群聊 -->
    <div
      class="flex flex-col gap-2.5 rounded-xl border border-rule bg-paper p-4"
      data-testid="schedule-section-scope"
      data-pipeline-stage="scope"
    >
      <div class="flex items-start gap-3">
        <span
          class="grid size-7 shrink-0 place-items-center rounded-lg bg-muted text-xs font-semibold text-foreground"
          aria-hidden="true"
        >
          3
        </span>
        <span class="text-sm font-medium text-foreground">
          {{ t("schedulesFieldScope") }}
          <span class="text-destructive" aria-hidden="true">*</span>
        </span>
      </div>
      <!-- 归属分段：灰阶选中 -->
      <div class="inline-flex self-start rounded-lg border border-rule bg-background p-0.5">
        <button
          type="button"
          class="min-h-8 rounded-md px-3 text-xs font-medium transition"
          :class="
            form.scopeType === 'agent'
              ? 'bg-muted font-semibold text-foreground'
              : 'text-muted-foreground hover:text-foreground'
          "
          @click="form.scopeType = 'agent'"
        >
          {{ t("schedulesScopeAgent") }}
        </button>
        <button
          type="button"
          class="min-h-8 rounded-md px-3 text-xs font-medium transition"
          :class="
            form.scopeType === 'group'
              ? 'bg-muted font-semibold text-foreground'
              : 'text-muted-foreground hover:text-foreground'
          "
          @click="form.scopeType = 'group'"
        >
          {{ t("schedulesScopeGroup") }}
        </button>
      </div>

      <div v-if="form.scopeType === 'agent'" class="flex flex-col gap-1.5 pt-1">
        <span class="text-xs text-muted-foreground">
          {{ t("schedulesFieldTargetAgent") }}
          <span class="text-destructive" aria-hidden="true">*</span>
        </span>
        <AppSelect
          v-model="form.agentId"
          searchable
          hide-label
          :label="t('schedulesFieldTargetAgent')"
          :options="agentOptions"
          :disabled="busy || agentOptions.length === 0"
          :search-placeholder="t('schedulesSelectSearchAgent')"
          :search-empty="t('schedulesSelectSearchEmpty')"
        />
      </div>

      <div v-else class="grid gap-3 pt-1 sm:grid-cols-2">
        <p
          v-if="groupOptions.length === 0"
          class="col-span-full m-0 text-xs text-muted-foreground"
        >
          {{ t("schedulesNoGroupsHint") }}
        </p>
        <template v-else>
          <div class="flex flex-col gap-1.5">
            <span class="text-xs text-muted-foreground">
              {{ t("schedulesFieldTargetGroup") }}
              <span class="text-destructive" aria-hidden="true">*</span>
            </span>
            <AppSelect
              v-model="form.groupId"
              searchable
              hide-label
              :label="t('schedulesFieldTargetGroup')"
              :options="groupOptions"
              :disabled="busy"
              :search-placeholder="t('schedulesSelectSearchGroup')"
              :search-empty="t('schedulesSelectSearchEmpty')"
            />
          </div>
          <div class="flex flex-col gap-1.5">
            <span class="text-xs text-muted-foreground">
              {{ t("schedulesFieldExecutor") }}
              <span class="text-destructive" aria-hidden="true">*</span>
            </span>
            <AppSelect
              v-model="form.executorAgentId"
              searchable
              hide-label
              :label="t('schedulesFieldExecutor')"
              :options="executorOptions"
              :disabled="busy || executorOptions.length === 0"
              :search-placeholder="t('schedulesSelectSearchExecutor')"
              :search-empty="t('schedulesSelectSearchEmpty')"
            />
          </div>
        </template>
      </div>
    </div>

    <!-- 无人值守授权确认框（新建必填）；编辑态已锁定，整块走禁用面 -->
    <label
      class="flex items-start gap-3 rounded-xl border p-4 transition"
      :class="
        busy || mode === 'edit'
          ? 'cursor-not-allowed border-rule/50 bg-muted text-muted-foreground'
          : 'cursor-pointer border-rule bg-paper hover:border-foreground/15'
      "
    >
      <input
        id="schedule-unattended-ack"
        v-model="form.unattendedAck"
        type="checkbox"
        :disabled="busy || mode === 'edit'"
        class="mt-0.5 size-4 shrink-0 rounded border-rule accent-accent disabled:cursor-not-allowed"
      />
      <span class="flex flex-col gap-1">
        <span
          class="text-sm font-semibold"
          :class="busy || mode === 'edit' ? 'text-muted-foreground' : 'text-foreground'"
        >
          {{ t("schedulesUnattendedTitle") }}
          <span v-if="mode === 'create'" class="text-destructive" aria-hidden="true">*</span>
        </span>
        <span class="text-xs leading-relaxed text-muted-foreground">
          {{ t("schedulesUnattendedBody") }}
        </span>
      </span>
    </label>
  </form>
</template>
