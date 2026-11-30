<script setup lang="ts">
import { computed, reactive, watch } from "vue";

import type { GroupRoom } from "../../../shared/api/runtime/groups";
import type {
  ScheduleCreateInput,
  ScheduleDto,
  ScheduleModelSpecDto,
  ScheduleScopeDto,
} from "../../../shared/api/runtime/schedules";
import AppSelect, { type AppSelectOption } from "../../../shared/components/AppSelect.vue";
import type { AgentCard, AvailableProviderModel } from "../../../shared/model/runtime/runtime";
import { t } from "../../../shared/model/ui/ui-locale";
import {
  buildTriggerFromPreset,
  localTimezone,
  parseTriggerToPreset,
  type FrequencyPreset,
} from "../model/schedule-view";

const props = withDefaults(
  defineProps<{
    formId: string;
    mode?: "create" | "edit";
    initial?: ScheduleDto | null;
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
    prefillAgentId: "",
    prefillGroupId: "",
    busy: false,
  },
);

const emit = defineEmits<{
  "update:can-submit": [canSubmit: boolean];
  submit: [payload: ScheduleCreateInput];
}>();

// 解析初始归属：优先编辑初始值，其次路由预填 query，最后回落到第一个会话 Agent（私人助理）
function initialScopeState() {
  if (props.initial?.scope) {
    if (props.initial.scope.type === "group") {
      return {
        scopeType: "group" as const,
        agentId: props.agents[0]?.agentId ?? "personal-assistant",
        groupId: props.initial.scope.groupId,
        executorAgentId: props.initial.scope.executorAgentId,
      };
    }
    return {
      scopeType: "agent" as const,
      agentId: props.initial.scope.agentId,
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
const initTrigger = parseTriggerToPreset(props.initial?.trigger);

const form = reactive({
  title: props.initial?.title ?? "",
  scopeType: initScope.scopeType as "agent" | "group",
  agentId: initScope.agentId,
  groupId: initScope.groupId,
  executorAgentId: initScope.executorAgentId,
  preset: initTrigger.preset as FrequencyPreset,
  time: initTrigger.time,
  weekday: initTrigger.weekday,
  intervalAmount: initTrigger.intervalAmount,
  intervalUnit: initTrigger.intervalUnit,
  cronExpr: initTrigger.cronExpr,
  timezone: initTrigger.timezone || localTimezone(),
  prompt: props.initial?.prompt ?? "",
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

const weekdayOptions = computed<AppSelectOption[]>(() => [
  { value: "1", label: t("schedulesWeekday1") },
  { value: "2", label: t("schedulesWeekday2") },
  { value: "3", label: t("schedulesWeekday3") },
  { value: "4", label: t("schedulesWeekday4") },
  { value: "5", label: t("schedulesWeekday5") },
  { value: "6", label: t("schedulesWeekday6") },
  { value: "0", label: t("schedulesWeekday0") },
]);

const intervalUnitOptions = computed<AppSelectOption[]>(() => [
  { value: "m", label: t("schedulesIntervalUnitM") },
  { value: "h", label: t("schedulesIntervalUnitH") },
  { value: "d", label: t("schedulesIntervalUnitD") },
]);

const canSubmit = computed(() => {
  if (!form.title.trim() || !form.prompt.trim()) return false;
  if (!form.unattendedAck) return false;
  if (form.scopeType === "agent" && !form.agentId) return false;
  if (form.scopeType === "group" && (!form.groupId || !form.executorAgentId)) return false;
  if (form.preset === "cron" && form.cronExpr.trim().split(/\s+/).length !== 5) return false;
  if (form.preset === "interval" && (!Number.isFinite(form.intervalAmount) || form.intervalAmount < 1)) {
    return false;
  }
  if (form.modelMode === "fixed" && !form.fixedModelKey) return false;
  return true;
});

watch(
  canSubmit,
  (val) => {
    emit("update:can-submit", val);
  },
  { immediate: true },
);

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
    weekday: form.weekday,
    intervalAmount: form.intervalAmount,
    intervalUnit: form.intervalUnit,
    cronExpr: form.cronExpr,
    timezone: form.timezone,
  });
  emit("submit", {
    title: form.title.trim(),
    scope,
    prompt: form.prompt.trim(),
    trigger,
    model: resolveModelPayload(),
    unattendedAck: form.unattendedAck,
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
        <AppSelect
          v-model="form.agentId"
          :label="t('schedulesFieldTargetAgent')"
          :options="agentOptions"
          :disabled="busy || agentOptions.length === 0"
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
              :label="t('schedulesFieldTargetGroup')"
              :options="groupOptions"
              :disabled="busy"
            />
          </div>
          <div class="flex flex-col gap-1.5">
            <span class="text-xs text-muted-foreground">
              {{ t("schedulesFieldExecutor") }}
              <span class="text-destructive" aria-hidden="true">*</span>
            </span>
            <AppSelect
              v-model="form.executorAgentId"
              :label="t('schedulesFieldExecutor')"
              :options="executorOptions"
              :disabled="busy || executorOptions.length === 0"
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

      <!-- 频率子项：外层统一标签；AppSelect hideLabel 避免双标签把控件顶歪 -->
      <div
        v-if="form.preset === 'daily' || form.preset === 'weekly'"
        class="grid items-start gap-3 sm:grid-cols-2"
      >
        <div v-if="form.preset === 'weekly'" class="flex min-w-0 flex-col gap-1.5">
          <span class="text-xs leading-4 text-muted-foreground">
            {{ t("schedulesFieldWeekday") }}
            <span class="text-destructive" aria-hidden="true">*</span>
          </span>
          <AppSelect
            v-model="form.weekday"
            hide-label
            :label="t('schedulesFieldWeekday')"
            :options="weekdayOptions"
            :disabled="busy"
          />
        </div>
        <div class="flex min-w-0 flex-col gap-1.5">
          <label for="schedule-time-input" class="text-xs leading-4 text-muted-foreground">
            {{ t("schedulesFieldTime") }}
            <span class="text-destructive" aria-hidden="true">*</span>
          </label>
          <input
            id="schedule-time-input"
            v-model="form.time"
            type="time"
            :disabled="busy"
            class="box-border min-h-9 w-full rounded-lg border border-rule bg-background px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-accent/15 disabled:opacity-50"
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

    <!-- 任务指令 Prompt（必填） -->
    <div class="flex flex-col gap-1.5">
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

    <!-- 模型继承或固定选择 -->
    <div class="flex flex-col gap-2.5 rounded-xl border border-rule bg-paper p-4">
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
