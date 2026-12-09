<script setup lang="ts">
import { PlayIcon } from "@lucide/vue";
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import { useDesktop } from "../../app/desktop";
import { DesktopApi } from "../../shared/api/runtime";
import type { GroupRoom } from "../../shared/api/runtime/groups";
import type { ScheduleDto } from "../../shared/api/runtime/schedules";
import PageEditorHeader from "../../shared/components/PageEditorHeader.vue";
import UiFormSkeleton from "../../shared/components/UiFormSkeleton.vue";
import type { AvailableProviderModel } from "../../shared/model/runtime/runtime";
import { showToast } from "../../shared/model/ui/toast";
import { t, uiLocale } from "../../shared/model/ui/ui-locale";
import ScheduleForm, {
  type ScheduleFormSubmitPayload,
} from "./components/ScheduleForm.vue";
import {
  consumePendingScheduleDraft,
  type PendingScheduleDraft,
} from "./model/schedule-draft";
import {
  conversationReturnRoute,
  isScheduleFromConversation,
  withScheduleFromConversation,
} from "./model/schedule-nav";

const FORM_ID = "schedule-editor-form";

const route = useRoute();
const router = useRouter();
const desktop = useDesktop();
const api = desktop.api ?? new DesktopApi();
const { session, conversations, pulseGroups } = desktop;

// 存在 scheduleId 路由参数时为编辑模式，否则为新建模式
const editingId = computed(() =>
  typeof route.params.scheduleId === "string" ? route.params.scheduleId.trim() : "",
);
const isEdit = computed(() => Boolean(editingId.value));

const prefillAgentId = computed(() =>
  typeof route.query.agentId === "string" ? route.query.agentId.trim() : "",
);
const prefillGroupId = computed(() =>
  typeof route.query.groupId === "string" ? route.query.groupId.trim() : "",
);

// 新建或从对话编辑卡跳入时消费一次暂存的草稿
const pendingDraft = ref<PendingScheduleDraft | null>(consumePendingScheduleDraft());

const initialSchedule = ref<ScheduleDto | null>(null);
const localGroups = ref<GroupRoom[]>([]);
const enabledModels = ref<AvailableProviderModel[]>([]);
const loading = ref(true);
const saving = ref(false);
const canSubmit = ref(false);
// 顶栏「创建并测试 / 测试」：提交成功后带 ?test=1 进详情并自动触发一次
const testAfterSave = ref(false);
const testingExisting = ref(false);

const allGroups = computed(() =>
  localGroups.value.length > 0 ? localGroups.value : pulseGroups.value,
);

const headerTitle = computed(() =>
  isEdit.value ? t("schedulesEditTitle") : t("schedulesCreateTitle"),
);

const submitLabel = computed(() => {
  if (isEdit.value) return saving.value ? t("schedulesSaving") : t("schedulesSave");
  return saving.value ? t("schedulesCreating") : t("schedulesCreateSubmit");
});

let loadTicket = 0;

async function loadFormResources(): Promise<void> {
  const cur = session.value;
  if (!cur) {
    loading.value = false;
    return;
  }
  const ticket = ++loadTicket;
  loading.value = true;
  try {
    const [grpList, prov, existing] = await Promise.all([
      api.listGroups(cur.token, cur.userId).catch(() => pulseGroups.value),
      api.providerSettings(cur.token, uiLocale.value).catch(() => null),
      isEdit.value
        ? api.getSchedule(cur.token, cur.userId, editingId.value, uiLocale.value)
        : Promise.resolve(null),
    ]);
    if (ticket !== loadTicket) return;
    localGroups.value = grpList;
    enabledModels.value = (prov?.availableModels ?? []).filter((m) => m.enabled);
    initialSchedule.value = existing;
  } catch (err) {
    if (ticket !== loadTicket) return;
    showToast(err instanceof Error ? err.message : "加载失败", "error");
  } finally {
    if (ticket === loadTicket) loading.value = false;
  }
}

watch(
  [() => session.value?.userId, editingId],
  () => {
    void loadFormResources();
  },
  { immediate: true },
);

async function onSubmit(input: ScheduleFormSubmitPayload): Promise<void> {
  const cur = session.value;
  if (!cur || saving.value) return;
  const shouldTest = testAfterSave.value;
  const proposalKey = pendingDraft.value?.proposalKey;
  const draftEnabled = pendingDraft.value?.enabled;
  saving.value = true;
  try {
    if (isEdit.value) {
      const saved = await api.updateSchedule(
        cur.token,
        cur.userId,
        editingId.value,
        {
          title: input.title,
          ...(input.linkedSurfaces ? { linkedSurfaces: input.linkedSurfaces } : {}),
          ...(input.executionMode ? { executionMode: input.executionMode } : {}),
          ...(input.command !== undefined ? { command: input.command } : {}),
          prompt: input.prompt,
          trigger: input.trigger,
          ...(input.triggers?.length ? { triggers: input.triggers } : {}),
          model: input.model,
          ...(typeof draftEnabled === "boolean" ? { enabled: draftEnabled } : {}),
          ...(proposalKey ? { proposalKey } : {}),
          ...(input.stagingDir ? { stagingDir: input.stagingDir } : {}),
          ...(input.removeFiles?.length ? { removeFiles: input.removeFiles } : {}),
          ...(input.workspaceFiles?.length ? { workspaceFiles: input.workspaceFiles } : {}),
        },
        uiLocale.value,
      );
      if (input.uploadFiles?.length) {
        await api.addScheduleFiles(
          cur.token,
          cur.userId,
          saved.id,
          { uploadFiles: input.uploadFiles },
          uiLocale.value,
        );
      }
      showToast(t("schedulesSavedToast"), "success");
      await router.replace({
        name: "schedules-detail",
        params: { scheduleId: saved.id },
        query: detailQuery(shouldTest),
      });
    } else {
      const { removeFiles: _unusedRemove, ...createPayload } = input;
      const created = await api.createSchedule(
        cur.token,
        cur.userId,
        {
          ...createPayload,
          ...(proposalKey ? { proposalKey } : {}),
        },
        uiLocale.value,
      );
      showToast(t("schedulesCreatedToast"), "success");
      await router.replace({
        name: "schedules-detail",
        params: { scheduleId: created.id },
        query: detailQuery(shouldTest),
      });
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : "保存失败", "error");
  } finally {
    saving.value = false;
    testAfterSave.value = false;
  }
}

// 新建：校验通过后提交并带 test=1；编辑：先触发 run-now 再进详情看结果
async function handleTestAction(): Promise<void> {
  if (!canSubmit.value || saving.value || testingExisting.value || loading.value) return;
  if (isEdit.value && editingId.value) {
    const cur = session.value;
    if (!cur) return;
    testingExisting.value = true;
    try {
      await api.runScheduleNow(cur.token, cur.userId, editingId.value, uiLocale.value);
      showToast(t("schedulesRunTriggered"), "success");
      await router.replace({
        name: "schedules-detail",
        params: { scheduleId: editingId.value },
        query: detailQuery(false),
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "执行失败", "error");
    } finally {
      testingExisting.value = false;
    }
    return;
  }
  testAfterSave.value = true;
  const formEl = document.getElementById(FORM_ID);
  if (formEl instanceof HTMLFormElement) {
    formEl.requestSubmit();
  }
}

/** 保留 from=conversation，便于详情页返回对话区。 */
function detailQuery(test: boolean): Record<string, string> {
  const query: Record<string, string> = {};
  if (test) query.test = "1";
  if (isScheduleFromConversation(route.query)) {
    return withScheduleFromConversation(query);
  }
  return query;
}

function goBack(): void {
  // 从会话互动列进来：返回对话区
  if (isScheduleFromConversation(route.query)) {
    void router.replace(conversationReturnRoute());
    return;
  }
  if (isEdit.value && editingId.value) {
    void router.replace({
      name: "schedules-detail",
      params: { scheduleId: editingId.value },
    });
    return;
  }
  const query: Record<string, string> = {};
  if (prefillAgentId.value) query.agentId = prefillAgentId.value;
  else if (prefillGroupId.value) query.groupId = prefillGroupId.value;
  void router.replace({ name: "schedules", query });
}
</script>

<template>
  <main class="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background">
    <!-- 创建/编辑定时任务顶栏 -->
    <PageEditorHeader :title="headerTitle" @back="goBack">
      <template #actions>
        <button
          type="button"
          class="inline-flex min-h-8 items-center rounded-lg border border-rule bg-paper px-3 text-sm font-semibold text-foreground outline-none transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40"
          :disabled="saving || testingExisting"
          @click="goBack"
        >
          {{ t("cancel") }}
        </button>
        <!-- 创建页测试：新建=创建并测试；编辑=立刻触发一次 -->
        <button
          type="button"
          data-testid="schedule-create-test-button"
          class="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-rule bg-paper px-3 text-sm font-semibold text-foreground outline-none transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-45"
          :disabled="!canSubmit || saving || testingExisting || loading"
          @click="handleTestAction"
        >
          <PlayIcon class="size-3.5" aria-hidden="true" />
          <span>
            {{
              testingExisting || (saving && testAfterSave)
                ? t("schedulesRunningNow")
                : isEdit
                  ? t("schedulesRunNow")
                  : t("schedulesCreateAndTest")
            }}
          </span>
        </button>
        <button
          type="submit"
          :form="FORM_ID"
          data-testid="schedule-submit-button"
          class="inline-flex min-h-8 items-center rounded-lg bg-accent px-3 text-sm font-semibold text-white outline-none transition hover:bg-accent-deep focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-45"
          :disabled="!canSubmit || saving || testingExisting || loading"
        >
          {{ submitLabel }}
        </button>
      </template>
    </PageEditorHeader>

    <div class="min-h-0 flex-1 overflow-auto">
      <div class="mx-auto w-full max-w-3xl px-5 py-5">

        <!-- 表单资源加载骨架 -->
        <div
          v-if="loading"
          role="status"
          aria-busy="true"
          :aria-label="t('schedulesLoading')"
        >
          <UiFormSkeleton :fields="4" />
        </div>

        <!-- 定时任务编辑表单主体 -->
        <ScheduleForm
          v-else
          :form-id="FORM_ID"
          :mode="isEdit ? 'edit' : 'create'"
          :initial="initialSchedule"
          :draft="pendingDraft"
          :prefill-agent-id="prefillAgentId"
          :prefill-group-id="prefillGroupId"
          :agents="conversations"
          :groups="allGroups"
          :enabled-models="enabledModels"
          :busy="saving"
          @update:can-submit="canSubmit = $event"
          @submit="onSubmit"
        />
      </div>
    </div>
  </main>
</template>
