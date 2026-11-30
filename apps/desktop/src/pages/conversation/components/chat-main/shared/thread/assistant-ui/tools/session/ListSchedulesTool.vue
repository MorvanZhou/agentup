<script setup lang="ts">
import { ClockIcon } from "@lucide/vue";
import { computed } from "vue";

import { t } from "../../../../../../../../../shared/model/ui/ui-locale";
import ToolCard from "../shared/ToolCard.vue";
import { useToolPart } from "../shared/useToolPart";

const { isError, isInterrupted, resultText, hasResult, isActive } = useToolPart();

const expandable = computed(() => hasResult.value && Boolean(resultText.value));
</script>

<template>
  <!-- 查询当前会话定时任务工具过程卡 -->
  <ToolCard
    :title="t('toolListSchedules')"
    :icon="ClockIcon"
    :expandable="expandable"
    :prefer-open="expandable && isActive"
  >
    <div class="px-2.5 py-2">
      <pre
        v-if="hasResult && resultText"
        class="bg-paper max-h-44 overflow-auto rounded-md p-2 font-mono text-xs whitespace-pre-wrap break-all"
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
