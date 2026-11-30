<script setup lang="ts">
import { FileCode2Icon, PlusIcon, XIcon } from "@lucide/vue";
import { computed, reactive, ref, watch } from "vue";

import type { GroupRoom } from "../../../shared/api/runtime/groups";
import type {
  ScheduleCreateInput,
  ScheduleDto,
  ScheduleFileDto,
  ScheduleModelSpecDto,
  ScheduleScopeDto,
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
  localTimezone,
  parseTriggerToPreset,
  sortWeekdays,
  type FrequencyPreset,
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
const initTrigger = parseTriggerToPreset(props.draft?.trigger ?? props.initial?.trigger);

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
  preset: initTrigger.preset as FrequencyPreset,
  time: initTrigger.time,
  weekdays: [...initTrigger.weekdays] as WeekdayValue[],
  intervalAmount: initTrigger.intervalAmount,
  intervalUnit: initTrigger.intervalUnit,
  cronExpr: initTrigger.cronExpr,
  timezone: initTrigger.timezone || localTimezone(),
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

// 新建只提供每天/每周/间隔；自定义 Cron 对多数用户过难，不进主入口。
// 若编辑的是历史 Cron 任务，再临时露出 Cron 页签以免改丢规则。
const presetTabs = computed<Array<{ id: FrequencyPreset; label: string }>>(() => {
  const tabs: Array<{ id: FrequencyPreset; label: string }> = [
    { id: "daily", label: t("schedulesPresetDaily") },
    { id: "weekly", label: t("schedulesPresetWeekly") },
    { id: "interval", label: t("schedulesPresetInterval") },
  ];
  if (form.preset === "cron") {
    tabs.push({ id: "cron", label: t("schedulesPresetCron") });
  }
  return tabs;
});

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

function toggleWeekday(day: WeekdayValue): void {
  if (props.busy) return;
  const selected = new Set(form.weekdays);
  if (selected.has(day)) {
    if (selected.size <= 1) return;
    selected.delete(day);
  } else {
    selected.add(day);
  }
  form.weekdays = sortWeekdays([...selected]);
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
  if (form.preset === "cron" && form.cronExpr.trim().split(/\s+/).length !== 5) return false;
  if (form.preset === "weekly" && form.weekdays.length === 0) return false;
  if (form.preset === "interval" && (!Number.isFinite(form.intervalAmount) || form.intervalAmount < 1)) {
    return false;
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
  const trigger = buildTriggerFromPreset({
    preset: form.preset,
    time: form.time,
    weekdays: form.weekdays,
    intervalAmount: form.intervalAmount,
    intervalUnit: form.intervalUnit,
    cronExpr: form.cronExpr,
    timezone: form.timezone,
  });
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
    model: resolveModelPayload(),
    unattendedAck: form.unattendedAck,
    ...(workspaceFiles ? { workspaceFiles } : {}),
    ...(uploadFiles ? { uploadFiles } : {}),
    ...(removeFiles ? { removeFiles } : {}),
  });
}
</script>

<template>
  <form :id="formId" class="flex flex-col gap-5" @submit.prevent="handleSubmit">
    <!-- 定时任务创建与编辑表单 -->
    <!-- 任务名称（必填） -->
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
        class="min-h-9 rounded-lg border border-rule bg-paper px-3 text-sm text-foreground outline-none transition focus:border-foreground/30 focus:ring-2 focus:ring-accent/15 disabled:opacity-50"
      />
    </div>

    <!-- 任务归属（一对一 Agent / 群聊，必填） -->
    <div class="flex flex-col gap-2.5 rounded-xl border border-rule bg-paper p-4">
      <span class="text-sm font-medium text-foreground">
        {{ t("schedulesFieldScope") }}
        <span class="text-destructive" aria-hidden="true">*</span>
      </span>
      <!-- 归属分段切换：灰阶选中态 -->
      <div class="inline-flex self-start rounded-lg border border-rule bg-background p-0.5">
        <button
          type="button"
          class="min-h-8 rounded-md px-3 text-xs font-medium transition"
          :class="
            form.scopeType === 'agent'
              ? 'bg-muted text-foreground font-semibold'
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
              ? 'bg-muted text-foreground font-semibold'
              : 'text-muted-foreground hover:text-foreground'
          "
          @click="form.scopeType = 'group'"
        >
          {{ t("schedulesScopeGroup") }}
        </button>
      </div>

      <!-- 一对一执行 Agent 选择（必填） -->
      <div v-if="form.scopeType === 'agent'" class="flex flex-col gap-1.5 pt-1">
        <span class="text-xs text-muted-foreground">
          {{ t("schedulesFieldTargetAgent") }}
          <span class="text-destructive" aria-hidden="true">*</span>
        </span>
        <!-- 可选人多时靠关键词过滤 label / id -->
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

      <!-- 群聊与群内执行成员选择 -->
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

    <!-- 触发频率与规则（必填） -->
    <div class="flex flex-col gap-3 rounded-xl border border-rule bg-paper p-4">
      <span class="text-sm font-medium text-foreground">
        {{ t("schedulesFieldFrequency") }}
        <span class="text-destructive" aria-hidden="true">*</span>
      </span>
      <div class="flex flex-wrap gap-1.5">
        <button
          v-for="tab in presetTabs"
          :key="tab.id"
          type="button"
          class="min-h-8 rounded-lg border px-3 text-xs font-medium transition"
          :class="
            form.preset === tab.id
              ? 'border-foreground/20 bg-muted font-semibold text-foreground'
              : 'border-rule bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
          "
          @click="form.preset = tab.id"
        >
          {{ tab.label }}
        </button>
      </div>

      <!-- 频率子项：每周几多选芯片 + 触发时间 -->
      <div
        v-if="form.preset === 'daily' || form.preset === 'weekly'"
        class="flex flex-col gap-3"
      >
        <!-- 周几多选：灰阶选中，至少一天 -->
        <div v-if="form.preset === 'weekly'" class="flex min-w-0 flex-col gap-1.5">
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
              class="min-h-8 min-w-9 rounded-lg border px-2.5 text-xs font-medium transition"
              :class="
                form.weekdays.includes(opt.value)
                  ? 'border-foreground/20 bg-muted font-semibold text-foreground'
                  : 'border-rule bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
              "
              :aria-pressed="form.weekdays.includes(opt.value)"
              :disabled="busy"
              @click="toggleWeekday(opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>
        <!-- 时分双列下拉，与 AppSelect 同系，避开原生 time 在 Electron 里的分裂样式 -->
        <div class="flex min-w-0 flex-col gap-1.5 sm:max-w-xs">
          <span class="text-xs leading-4 text-muted-foreground">
            {{ t("schedulesFieldTime") }}
            <span class="text-destructive" aria-hidden="true">*</span>
          </span>
          <AppTimeSelect
            v-model="form.time"
            hide-label
            :label="t('schedulesFieldTime')"
            :hour-label="t('schedulesTimeHour')"
            :minute-label="t('schedulesTimeMinute')"
            :disabled="busy"
          />
        </div>
      </div>

      <!-- 固定间隔：数量与单位同行同高 -->
      <div v-else-if="form.preset === 'interval'" class="grid items-start gap-3 sm:grid-cols-2">
        <div class="flex min-w-0 flex-col gap-1.5">
          <label for="schedule-interval-amount" class="text-xs leading-4 text-muted-foreground">
            {{ t("schedulesFieldIntervalAmount") }}
            <span class="text-destructive" aria-hidden="true">*</span>
          </label>
          <input
            id="schedule-interval-amount"
            v-model.number="form.intervalAmount"
            type="number"
            min="1"
            max="365"
            :disabled="busy"
            class="box-border min-h-9 w-full rounded-lg border border-rule bg-background px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-accent/15 disabled:opacity-50"
          />
        </div>
        <div class="flex min-w-0 flex-col gap-1.5">
          <span class="text-xs leading-4 text-muted-foreground">
            {{ t("schedulesFieldIntervalUnit") }}
            <span class="text-destructive" aria-hidden="true">*</span>
          </span>
          <AppSelect
            v-model="form.intervalUnit"
            hide-label
            :label="t('schedulesFieldIntervalUnit')"
            :options="intervalUnitOptions"
            :disabled="busy"
          />
        </div>
      </div>

      <!-- 仅历史 Cron 任务编辑时出现 -->
      <div v-else class="flex min-w-0 flex-col gap-1.5">
        <label for="schedule-cron-input" class="text-xs leading-4 text-muted-foreground">
          {{ t("schedulesFieldCronExpr") }}
          <span class="text-destructive" aria-hidden="true">*</span>
        </label>
        <input
          id="schedule-cron-input"
          v-model="form.cronExpr"
          type="text"
          placeholder="0 9 * * 1-5"
          :disabled="busy"
          class="box-border min-h-9 w-full rounded-lg border border-rule bg-background px-3 font-mono text-sm text-foreground outline-none focus:ring-2 focus:ring-accent/15 disabled:opacity-50"
        />
      </div>

      <div class="flex min-w-0 flex-col gap-1.5">
        <span class="text-xs leading-4 text-muted-foreground">{{ t("schedulesFieldTimezone") }}</span>
        <code
          class="box-border inline-flex min-h-9 items-center rounded-lg border border-rule bg-background px-3 text-sm text-foreground"
        >
          {{ form.timezone }}
        </code>
      </div>
    </div>

    <!-- 执行方式切换（AI 智能体执行 vs 纯脚本直跑，严格灰阶 bg-muted 激活） -->
    <div class="flex flex-col gap-2.5 rounded-xl border border-rule bg-paper p-4">
      <span class="text-sm font-medium text-foreground">{{ t("schedulesFieldMode") }}</span>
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
    </div>

    <!-- 纯脚本直跑模式：执行命令（必填）+ 可选备注 -->
    <template v-if="form.executionMode === 'script'">
      <div class="flex flex-col gap-1.5">
        <label for="schedule-command-input" class="text-sm font-medium text-foreground">
          {{ t("schedulesFieldCommand") }}
          <span class="text-destructive" aria-hidden="true">*</span>
        </label>
        <input
          id="schedule-command-input"
          v-model="form.command"
          data-testid="schedule-command-input"
          type="text"
          required
          :disabled="busy"
          :placeholder="t('schedulesFieldCommandPlaceholder')"
          class="box-border min-h-10 w-full rounded-xl border border-rule bg-paper px-3 font-mono text-sm text-foreground outline-none transition focus:border-foreground/30 focus:ring-2 focus:ring-accent/15 disabled:opacity-50"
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
          class="rounded-xl border border-rule bg-paper p-3 text-sm leading-relaxed text-foreground outline-none transition focus:border-foreground/30 focus:ring-2 focus:ring-accent/15 disabled:opacity-50"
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
        class="rounded-xl border border-rule bg-paper p-3 text-sm leading-relaxed text-foreground outline-none transition focus:border-foreground/30 focus:ring-2 focus:ring-accent/15 disabled:opacity-50"
      />
    </div>

    <!-- 任务依赖文件（可选：代码脚本 / Markdown 说明，自动拷入运行期 ATTACHMENTS/） -->
    <div
      data-testid="schedule-files-section"
      class="flex flex-col gap-2.5 rounded-xl border border-rule bg-paper p-4"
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

    <!-- 模型继承或固定选择（仅 AI 智能体模式需要，纯脚本直跑不消耗任何模型） -->
    <div
      v-if="form.executionMode !== 'script'"
      data-testid="schedule-model-section"
      class="flex flex-col gap-2.5 rounded-xl border border-rule bg-paper p-4"
    >
      <span class="text-sm font-medium text-foreground">{{ t("schedulesFieldModel") }}</span>
      <label class="flex cursor-pointer items-center gap-2 text-sm text-foreground">
        <input
          v-model="form.modelMode"
          type="radio"
          value="inherit"
          class="size-4 accent-accent"
          :disabled="busy"
        />
        <span>{{ t("schedulesModelInherit") }}</span>
      </label>
      <label class="flex cursor-pointer items-center gap-2 text-sm text-foreground">
        <input
          v-model="form.modelMode"
          type="radio"
          value="fixed"
          class="size-4 accent-accent"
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

    <!-- 无人值守授权确认框（新建必填） -->
    <label
      class="flex cursor-pointer items-start gap-3 rounded-xl border border-rule bg-paper p-4 transition hover:border-foreground/15"
    >
      <input
        id="schedule-unattended-ack"
        v-model="form.unattendedAck"
        type="checkbox"
        :disabled="busy || mode === 'edit'"
        class="mt-0.5 size-4 shrink-0 rounded border-rule accent-accent"
      />
      <span class="flex flex-col gap-1">
        <span class="text-sm font-semibold text-foreground">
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
