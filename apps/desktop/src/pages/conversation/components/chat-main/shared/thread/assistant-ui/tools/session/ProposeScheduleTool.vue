<script setup lang="ts">
import { ClockIcon } from "@lucide/vue";
import { computed } from "vue";

import { t } from "../../../../../../../../../shared/model/ui/ui-locale";
import { argString, mergeToolArgs } from "../shared/tool-args";
import ToolCard from "../shared/ToolCard.vue";
import { useToolPart } from "../shared/useToolPart";

const {
  args,
  argsText,
  isError,
  isInterrupted,
  resultText,
  hasResult,
  isActive,
} = useToolPart();

const mergedArgs = computed(() => mergeToolArgs(args.value, argsText.value));

const actionName = computed(() => {
  const raw = argString(mergedArgs.value, "action").trim();
  if (raw) return raw;
  return argString(mergedArgs.value, "schedule_id").trim() ? "update" : "create";
});
const proposalTitle = computed(() => argString(mergedArgs.value, "title").trim());
const scheduleId = computed(() => argString(mergedArgs.value, "schedule_id").trim());
const preset = computed(
  () =>
    argString(mergedArgs.value, "preset").trim() ||
    argString(mergedArgs.value, "frequency").trim(),
);
const timeText = computed(() => argString(mergedArgs.value, "time").trim());
const intervalVal = computed(
  () =>
    argString(mergedArgs.value, "interval_value").trim() ||
    argString(mergedArgs.value, "intervalAmount").trim(),
);
const intervalUnit = computed(
  () =>
    argString(mergedArgs.value, "interval_unit").trim() ||
    argString(mergedArgs.value, "intervalUnit").trim(),
);
const commandText = computed(() => argString(mergedArgs.value, "command").trim());
const filesList = computed(() => {
  const raw = mergedArgs.value?.files;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string" && Boolean(item.trim()));
});

const triggerSummary = computed(() => {
  if (!preset.value) return "";
  if (preset.value === "interval" && intervalVal.value) {
    return `interval · ${intervalVal.value}${intervalUnit.value || "h"}`;
  }
  return timeText.value ? `${preset.value} · ${timeText.value}` : preset.value;
});

const detail = computed(() => {
  const head = proposalTitle.value || scheduleId.value;
  if (actionName.value !== "create" && head) {
    return `${actionName.value} · ${head}`;
  }
  if (head && triggerSummary.value) {
    return `${head} · ${triggerSummary.value}`;
  }
  return head || triggerSummary.value;
});

const showBody = computed(
  () =>
    Boolean(proposalTitle.value || scheduleId.value || triggerSummary.value || filesList.value.length > 0) ||
    (hasResult.value && Boolean(resultText.value)),
);
const expandable = computed(() => showBody.value || Boolean(argsText.value.trim()));
</script>

<template>
  <!-- 提议定时任务工具过程卡（新建 / 编辑 / 删除） -->
  <ToolCard
    :title="t('toolProposeSchedule')"
    :detail="detail"
    :icon="ClockIcon"
    :expandable="expandable"
    :prefer-open="showBody && isActive"
  >
    <div class="flex min-w-0 flex-col gap-2 px-2.5 py-2">
      <dl v-if="proposalTitle || scheduleId || triggerSummary || filesList.length > 0" class="grid gap-1.5 text-xs">
        <div class="flex min-w-0 gap-2">
          <dt class="w-14 shrink-0 text-muted-foreground">{{ t("toolProposeScheduleAction") }}</dt>
          <dd class="min-w-0 truncate font-mono text-foreground">
            {{ actionName }}{{ scheduleId ? ` (${scheduleId})` : "" }}
          </dd>
        </div>
        <div v-if="proposalTitle" class="flex min-w-0 gap-2">
          <dt class="w-14 shrink-0 text-muted-foreground">{{ t("schedulesFieldTitle") }}</dt>
          <dd class="min-w-0 truncate font-medium text-foreground">{{ proposalTitle }}</dd>
        </div>
        <div v-if="triggerSummary" class="flex min-w-0 gap-2">
          <dt class="w-14 shrink-0 text-muted-foreground">{{ t("toolProposeScheduleTrigger") }}</dt>
          <dd class="min-w-0 truncate font-mono text-foreground">{{ triggerSummary }}</dd>
        </div>
        <div v-if="commandText" class="flex min-w-0 gap-2">
          <dt class="w-14 shrink-0 text-muted-foreground">{{ t("toolProposeScheduleCommand") }}</dt>
          <dd class="min-w-0 break-all font-mono text-foreground">{{ commandText }}</dd>
        </div>
        <div v-if="filesList.length > 0" class="flex min-w-0 gap-2">
          <dt class="w-14 shrink-0 text-muted-foreground">{{ t("toolProposeScheduleFiles") }}</dt>
          <dd class="min-w-0 break-all font-mono text-foreground">{{ filesList.join(", ") }}</dd>
        </div>
      </dl>
      <pre
        v-if="hasResult && resultText"
        class="bg-paper max-h-40 overflow-auto rounded-md p-2 font-mono text-xs whitespace-pre-wrap break-all"
        :class="
          isError
            ? 'text-destructive'
            : isInterrupted
              ? 'text-muted-foreground'
              : 'text-foreground'
        "
      >{{ resultText }}</pre>
    </div>
  </ToolCard>
</template>
