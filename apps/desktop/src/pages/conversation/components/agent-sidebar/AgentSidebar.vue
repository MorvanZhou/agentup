<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import {
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PlusIcon,
  SearchIcon,
} from "@lucide/vue";

import { useDesktop } from "../../../../app/desktop";
import type { GroupRoom } from "../../../../shared/api/runtime/groups";
import AppDropdownMenu, {
  type AppDropdownItem,
} from "../../../../shared/components/AppDropdownMenu.vue";
import { SEARCH_QUERY_MAX } from "../../../../shared/model/input-limits";
import type { AgentCard } from "../../../../shared/model/runtime/runtime";
import { t } from "../../../../shared/model/ui/ui-locale";
import type { ConversationRow } from "../../model/sidebar/conversation-row";
import {
  buildSidebarSections,
  type GroupSidebarAttention,
} from "../../model/sidebar/group-sidebar";
import AgentSidebarItem from "./AgentSidebarItem.vue";
import GroupSidebarItem from "./GroupSidebarItem.vue";

const props = defineProps<{
  rows: ConversationRow[];
  groups?: GroupRoom[];
  selectedGroupId?: string | null;
  /** 群 HITL：有 groupId 的审批 / 提问，点亮群侧栏角标。 */
  groupAttention?: GroupSidebarAttention;
  /** 正在主区建群时，单聊不再显示选中。 */
  creatingGroup?: boolean;
  /** 宽屏折叠为头像轨。 */
  collapsed?: boolean;
}>();

const { unread } = useDesktop();

const emit = defineEmits<{
  select: [agent: AgentCard];
  selectGroup: [groupId: string];
  createGroup: [];
  "toggle-collapsed": [];
}>();

const router = useRouter();
const query = ref("");

/** 群 / 私聊两区；区内自排，不再混时间线。 */
const sections = computed(() =>
  buildSidebarSections(props.rows, props.groups ?? [], query.value, {
    selectedGroupId: props.selectedGroupId,
    attention: props.groupAttention,
    unread: unread.value,
  }),
);
const avatarByAgent = computed(() => {
  const map: Record<string, string> = {};
  for (const row of props.rows) {
    const url = row.agent.avatarUrl;
    if (url) map[row.agent.agentId] = url;
  }
  return map;
});
const searching = computed(() => Boolean(query.value.trim()));
const hasFiltered = computed(
  () => sections.value.groups.length > 0 || sections.value.agents.length > 0,
);
/** 搜索无群命中时藏空分区；平时群区常驻，强调一等公民。 */
const showGroupsSection = computed(() => !searching.value || sections.value.groups.length > 0);
/** 私聊区常驻（有搜索且无私聊命中时藏），头上始终挂添加入口。 */
const showDirectSection = computed(() => !searching.value || sections.value.agents.length > 0);
const groupSurface = computed(() => Boolean(props.selectedGroupId) || Boolean(props.creatingGroup));

/** 私聊分区：市场招募 / 本地创建，浏览市场与市场页一致、不在此门控。 */
const addAgentItems = computed<AppDropdownItem[]>(() => [
  { id: "market", label: t("sideAddAgentMarket") },
  { id: "local", label: t("sideAddAgentLocal") },
]);

function onAddAgent(id: string): void {
  if (id === "market") {
    void router.push({ name: "market-agents" });
    return;
  }
  if (id === "local") {
    void router.push({ name: "agents-local-new" });
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" :class="{ 'items-stretch': collapsed }">
    <!-- 折叠轨顶：只留展开；建群 / 添加 Agent 仅在展开态 -->
    <div
      v-if="collapsed"
      class="app-drag flex shrink-0 flex-col items-center gap-1.5 px-1 py-3"
    >
      <button
        type="button"
        class="app-no-drag grid size-8 place-items-center rounded-lg text-muted-foreground outline-none transition duration-200 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/40"
        :aria-label="t('sideExpand')"
        @click="emit('toggle-collapsed')"
      >
        <PanelLeftOpenIcon class="size-4" aria-hidden="true" />
      </button>
    </div>
    <!-- 展开：搜索（Electron 顶栏可拖拽 / 双击缩放） -->
    <div v-else class="app-drag flex shrink-0 items-center gap-1.5 px-2.5 py-4">
      <label class="app-no-drag relative min-w-0 flex-1">
        <span class="sr-only">{{ t("sideSearchSessions") }}</span>
        <SearchIcon class="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          v-model="query"
          type="search"
          :maxlength="SEARCH_QUERY_MAX"
          :placeholder="t('sideSearchPlaceholder')"
          class="min-h-8 w-full rounded-md border-0 bg-background py-1.5 pr-2 pl-7 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:bg-muted focus:ring-2 focus:ring-accent/30"
        />
      </label>
      <button
        type="button"
        class="app-no-drag hidden size-8 shrink-0 place-items-center rounded-lg text-muted-foreground outline-none transition duration-200 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent/40 min-[730px]:grid"
        :aria-label="t('sideCollapse')"
        @click="emit('toggle-collapsed')"
      >
        <PanelLeftCloseIcon class="size-4" aria-hidden="true" />
      </button>
    </div>

    <!-- 消息列表：群组区 → 私聊区 -->
    <nav
      class="flex min-h-0 flex-1 flex-col overflow-x-auto overflow-y-auto min-[730px]:overflow-x-hidden"
      :class="collapsed ? 'items-center gap-1 px-1' : undefined"
    >
      <p
        v-if="!collapsed && searching && !hasFiltered"
        class="px-3 py-4 text-sm text-muted-foreground"
      >
        {{ t("sideNoMatch") }}
      </p>
      <template v-else>
        <!-- 群组分区 -->
        <section v-if="showGroupsSection" class="app-no-drag shrink-0" :class="collapsed ? 'w-full' : undefined">
          <div
            v-if="!collapsed"
            class="flex items-center gap-2 px-3 pt-1 pb-1.5"
          >
            <h2 class="m-0 min-w-0 flex-1 text-xs font-semibold text-muted-foreground">
              {{ t("sideSectionGroups") }}
            </h2>
            <button
              v-if="sections.groups.length > 0"
              type="button"
              class="inline-flex min-h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-rule bg-paper px-2 text-xs font-semibold text-foreground transition duration-200 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/15"
              :class="{ 'border-foreground/20 bg-muted text-foreground': creatingGroup }"
              :aria-label="t('groupNew')"
              :aria-pressed="creatingGroup"
              @click="emit('createGroup')"
            >
              <PlusIcon class="size-3.5" aria-hidden="true" />
              {{ t("groupNew") }}
            </button>
          </div>
          <div
            v-else
            class="px-1 pb-1 text-center text-[10px] font-semibold tracking-wide text-muted-foreground"
            aria-hidden="true"
          >
            {{ t("sideSectionGroupsShort") }}
          </div>
          <!-- 无群引导：短文案 + 次钮，少占位（折叠轨不显示） -->
          <div
            v-if="!collapsed && sections.groups.length === 0"
            class="flex flex-col items-center text-center"
          >
            <p class="m-0 text-sm text-muted-foreground">{{ t("sideGroupEmptyTitle") }}</p>
            <button
              type="button"
              class="mt-1 inline-flex min-h-8 w-full max-w-44 cursor-pointer items-center justify-center rounded-lg border border-rule bg-paper px-3 text-sm font-semibold text-foreground transition duration-200 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/15"
              :class="{ 'border-foreground/20 bg-muted text-foreground': creatingGroup }"
              :aria-pressed="creatingGroup"
              @click="emit('createGroup')"
            >
              {{ t("sideGroupEmptyCta") }}
            </button>
          </div>
          <div :class="collapsed ? 'flex w-full flex-col items-center gap-0.5' : undefined">
            <GroupSidebarItem
              v-for="row in sections.groups"
              :key="`group:${row.room.id}`"
              :row="creatingGroup ? { ...row, selected: false } : row"
              :avatars="avatarByAgent"
              :compact="collapsed"
              @select="emit('selectGroup', row.room.id)"
            />
          </div>
        </section>

        <!-- 私聊分区 -->
        <section v-if="showDirectSection" class="app-no-drag shrink-0" :class="collapsed ? 'w-full' : undefined">
          <div
            v-if="!collapsed"
            class="flex items-center gap-2 px-3 pt-3 pb-1.5"
          >
            <h2 class="m-0 min-w-0 flex-1 text-xs font-semibold text-muted-foreground">
              {{ t("sideSectionDirect") }}
            </h2>
            <AppDropdownMenu :items="addAgentItems" align="end" @select="onAddAgent">
              <template #trigger>
                <button
                  type="button"
                  class="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-rule bg-paper text-foreground transition duration-200 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/15"
                  :aria-label="t('sideAddAgent')"
                >
                  <PlusIcon class="size-3.5" aria-hidden="true" />
                </button>
              </template>
            </AppDropdownMenu>
          </div>
          <div
            v-else
            class="px-1 pt-2 pb-1 text-center text-[10px] font-semibold tracking-wide text-muted-foreground"
            aria-hidden="true"
          >
            {{ t("sideSectionDirectShort") }}
          </div>
          <div :class="collapsed ? 'flex w-full flex-col items-center gap-0.5' : undefined">
            <AgentSidebarItem
              v-for="row in sections.agents"
              :key="row.agent.agentId"
              :row="groupSurface ? { ...row, selected: false } : row"
              :compact="collapsed"
              @select="emit('select', row.agent)"
            />
          </div>
        </section>
      </template>
    </nav>
  </div>
</template>
