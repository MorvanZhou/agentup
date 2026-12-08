<script setup lang="ts">
import type { UIMessage } from "ai";
import { computed, onActivated, onDeactivated, provide, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import { useDesktop } from "../../app/desktop";
import AgentProfileDialog from "../agents/components/AgentProfileDialog.vue";
import {
  stubAgentCard,
  type AgentProfileScene,
} from "../../shared/components/agent/agent-profile";
import {
  agentProfileHostKey,
  type OpenAgentProfileInput,
} from "../../shared/components/agent/agent-profile-host";
import type { ApprovalScope, AskUserAnswer } from "../../shared/model/chat/chat";
import type { AgentCard } from "../../shared/model/runtime/runtime";
import GroupCreatePanel from "./components/chat-main/group/GroupCreatePanel.vue";
import GroupThread from "./components/chat-main/group/GroupThread.vue";
import AgentSidebar from "./components/agent-sidebar/AgentSidebar.vue";
import AgentThread from "./components/chat-main/single/AgentThread.vue";
import { useAgentChat } from "./composables/useAgentChat";
import { useConversationGroups } from "./composables/useConversationGroups";
import { useAsyncFleetWorking } from "./composables/useAsyncFleetWorking";
import { useSidebarPaneWidth } from "./composables/usePaneWidth";
import { SIDEBAR_RAIL_WIDTH } from "./model/layout/pane-width";
import {
  buildConversationRows,
  childHitlHintsFromAttention,
} from "./model/sidebar/conversation-row";
import { groupAttentionFromSnapshot } from "./model/sidebar/group-sidebar";
import type { ThreadExtras } from "./model/thread/thread-extras";
import type { ThreadRoster } from "./model/thread/thread-roster";
import { isAgentThreadSurfaceActive } from "./model/thread/thread-active";
import {
  staleVisitHitlAgentIds,
  visitHitlLiveIds,
} from "./model/thread/visit-hitl-sync";
import {
  evictIdleVisited,
  mountedThreads,
  pruneVisited,
  touchVisited,
} from "./model/thread/visited-threads";
import {
  agentIdsFreedFromBusy,
  shouldBumpEpochForTurnProgress,
  shouldForceHistoryLoadOnSelect,
} from "./model/thread/remote-history-sync";
import { useProviderSettings } from "../settings/composables/useProviderSettings";

defineOptions({ name: "ConversationPage" });

const router = useRouter();
const route = useRoute();
const emptyMessages: UIMessage[] = [];
const layoutEl = ref<HTMLElement | null>(null);
const {
  width: sidebarWidth,
  collapsed: sidebarCollapsed,
  toggleCollapsed: toggleSidebarCollapsed,
  startResize: startSidebarResize,
} = useSidebarPaneWidth();

/** 折叠时用轨宽，展开时用可拖宽度。 */
const conversationSidebarCss = computed(() =>
  sidebarCollapsed.value ? `${SIDEBAR_RAIL_WIDTH}px` : `${sidebarWidth.value}px`,
);

function onSidebarResize(event: PointerEvent): void {
  if (!layoutEl.value || sidebarCollapsed.value) return;
  startSidebarResize(event, layoutEl.value, "from-left");
}

const {
  conversations,
  selectedId,
  synced,
  unread,
  previews,
  lastActiveAt,
  attention,
  pulseFleets,
  session,
  selected,
  busyAgent,
  select,
  recordTurnEnd,
  setRemark,
  dismiss,
  refresh,
  pullAttention,
  pullPulse,
  setBannerSurface,
  pendingNotice,
} = useDesktop();
const roomGroups = useConversationGroups();

/** 会话页统一资料弹窗：气泡 / 侧栏 / 群设置头像共用 */
const profileOpen = ref(false);
const profileAgent = ref<AgentCard | null>(null);
const profileScene = ref<AgentProfileScene | undefined>(undefined);

function openAgentProfile(input: OpenAgentProfileInput): void {
  const fromRoster = conversations.value.find((item) => item.agentId === input.agent.agentId);
  profileAgent.value = fromRoster
    ? fromRoster
    : stubAgentCard({
        agentId: input.agent.agentId,
        name: input.agent.name,
        role: input.agent.role,
        remark: input.agent.remark,
        background: input.agent.background,
        avatarUrl: input.agent.avatarUrl,
        kind: input.agent.kind,
        recruited: input.agent.recruited,
      });
  profileScene.value = input.scene;
  profileOpen.value = true;
}

provide(agentProfileHostKey, { open: openAgentProfile });

function onProfileChat(agent: AgentCard): void {
  select(agent);
  roomGroups.closeSurface();
}

function onProfileEdit(agent: AgentCard): void {
  if (agent.kind === "personal") {
    void router.push({ name: "agents-assistant" });
    return;
  }
  if (agent.kind === "local") {
    void router.push({ name: "agents-local-edit", params: { agentId: agent.agentId } });
  }
}
const sessionToken = computed(() => session.value?.token ?? "");
const sessionUserId = computed(() => session.value?.userId ?? "");
const runningDelegations = computed(() => pulseFleets.value.runningDelegations);
const runningJobs = computed(() => pulseFleets.value.runningJobs);
const { agentIds: fleetWorkingAgentIds, presence: delegationPresence } = useAsyncFleetWorking({
  runningDelegations,
  runningJobs,
});
const chat = useAgentChat(undefined, {
  onTurnEnd(agentId, preview) {
    void recordTurnEnd(agentId, preview);
    void pullPulse();
  },
});
const providerSettings = useProviderSettings();
/** KeepAlive 首次激活会紧跟 onMounted，避免重复拉配置。 */
let providerSettingsActivated = false;
onActivated(() => {
  if (!providerSettingsActivated) {
    providerSettingsActivated = true;
    return;
  }
  void providerSettings.load();
  void pullPulse();
  void roomGroups.load();
});

/** pulse unseen → toast / ack / 重载历史（不再单独轮询 delegations）。 */
watch(
  () =>
    [
      sessionToken.value,
      sessionUserId.value,
      pulseFleets.value.unseenDelegations,
      pulseFleets.value.unseenJobs,
    ] as const,
  ([token, userId, tasks, jobs]) => {
    if (!token || !userId) return;
    if (tasks.length === 0 && jobs.length === 0) return;
    void chat.ingestUnseenAsync(token, userId, tasks, jobs);
  },
  { deep: true },
);
const visitedAgentIds = ref<string[]>([]);
/** 各已挂载线程的 isRunning；与 runtime busy / 页级 Fleet 合并进侧栏。 */
const workingAgents = ref<Record<string, true>>({});

/** 一对一 HITL 占位：LRU 不得卸掉仍有 Dock 待办的线程。 */
function visitHitlAgentIdsForLru(): Set<string> {
  const ids = new Set<string>();
  for (const id of Object.keys(chat.approvals.value)) {
    if (id) ids.add(id);
  }
  for (const id of Object.keys(chat.askUsers.value)) {
    if (id) ids.add(id);
  }
  for (const id of Object.keys(chat.shellHangs.value)) {
    if (id) ids.add(id);
  }
  for (const item of attention.value.approvals) {
    if (!item.groupId && item.agentId) ids.add(item.agentId);
  }
  for (const item of attention.value.askUsers) {
    if (!item.groupId && item.agentId) ids.add(item.agentId);
  }
  for (const item of attention.value.shellHangs) {
    if (!item.groupId && item.agentId) ids.add(item.agentId);
  }
  return ids;
}

/** 空闲超额才卸；非选中 busy 可卸（Hub 再挂流）。不 forget。 */
function applyVisitedLru(seed?: readonly string[]): void {
  const visited = seed ? [...seed] : visitedAgentIds.value;
  const next = evictIdleVisited({
    visited,
    selectedId: selected.value?.agentId,
    hitlAgentIds: visitHitlAgentIdsForLru(),
  });
  if (
    next.length === visitedAgentIds.value.length &&
    next.every((id, index) => id === visitedAgentIds.value[index])
  ) {
    return;
  }
  visitedAgentIds.value = next;
}

const rows = computed(() => {
  // 群 HITL 挂群 Dock，不点亮一对一 Agent 侧栏角标。
  const visitApprovals = attention.value.approvals.filter((item) => !item.groupId);
  const visitAskUsers = attention.value.askUsers.filter((item) => !item.groupId);
  const visitShellHangs = attention.value.shellHangs.filter((item) => !item.groupId);
  const awaitingApproval = new Set([
    ...Object.keys(chat.approvals.value),
    ...visitApprovals.map((item) => item.agentId),
  ]);
  const awaitingAskUser = new Set([
    ...Object.keys(chat.askUsers.value),
    ...visitAskUsers.map((item) => item.agentId),
  ]);
  // 命令超时与审批同属「需用户点一下」；先复用 awaitingApproval 角标。
  for (const item of visitShellHangs) awaitingApproval.add(item.agentId);
  for (const id of Object.keys(chat.shellHangs.value)) awaitingApproval.add(id);
  const working = new Set([
    ...Object.keys(workingAgents.value),
    ...attention.value.busyAgentIds,
    ...fleetWorkingAgentIds.value,
  ]);
  const childHitlByParent = childHitlHintsFromAttention({
    approvals: visitApprovals,
    askUsers: visitAskUsers,
    resolveName: (agentId) => {
      const agent = conversations.value.find((item) => item.agentId === agentId);
      return agent?.remark || agent?.name || agentId;
    },
  });
  return buildConversationRows({
    conversations: conversations.value,
    previews: previews.value,
    lastActiveAt: lastActiveAt.value,
    selectedId: selectedId.value,
    busyAgent: busyAgent.value,
    unread: unread.value,
    awaitingApproval,
    awaitingAskUser,
    childHitlByParent,
    working,
    delegationPresence: delegationPresence.value,
    resolveAgentName: (agentId) => {
      const agent = conversations.value.find((item) => item.agentId === agentId);
      return agent?.remark || agent?.name || "";
    },
  });
});
/** 群 HITL 不点亮单聊角标，单独喂给群侧栏行。 */
const groupAttention = computed(() => groupAttentionFromSnapshot(attention.value));
const threads = computed(() => mountedThreads(visitedAgentIds.value, chat.loadEpoch.value));

watch(
  conversations,
  (list) => {
    const ids = new Set(list.map((agent) => agent.agentId));
    for (const agentId of Object.keys(chat.histories.value)) {
      if (!ids.has(agentId)) chat.forget(agentId);
    }
    visitedAgentIds.value = pruneVisited(visitedAgentIds.value, ids);
    applyVisitedLru();
    const nextWorking = { ...workingAgents.value };
    let changed = false;
    for (const agentId of Object.keys(nextWorking)) {
      if (!ids.has(agentId)) {
        delete nextWorking[agentId];
        changed = true;
      }
    }
    if (changed) workingAgents.value = nextWorking;
  },
  { deep: true },
);

function setWorking(agentId: string, running: boolean): void {
  if (!agentId) return;
  if (running) {
    if (workingAgents.value[agentId]) return;
    workingAgents.value = { ...workingAgents.value, [agentId]: true };
    // 线程刚进入进行中时补一拍 pulse，避免切走后角标空窗等下一轮。
    void pullPulse();
    return;
  }
  if (!workingAgents.value[agentId]) return;
  const next = { ...workingAgents.value };
  delete next[agentId];
  workingAgents.value = next;
}

// 先拉完历史再挂载线程，避免 AISDKChat 带着空 messages 起了又收不到 history。
// 本机私有 / 私人助理不依赖招募态；未招募的市场卡片不进会话。
watch(
  [
    () => session.value?.token,
    () => session.value?.userId,
    () => selected.value?.agentId,
    () => selected.value?.kind,
    () => selected.value?.recruited,
  ],
  ([token, userId, agentId, kind, recruited]: [
    string | undefined,
    string | undefined,
    string | undefined,
    string | undefined,
    boolean | undefined,
  ]) => {
    const usable =
      kind === "personal" || kind === "local" || recruited === true;
    if (!token || !userId || !agentId || !usable) return;
    chat.watchDelegations(agentId, token, userId);
    // force：Web/旁路可能已写盘；非 force 会命中 loaded 短路，桌面仍显示旧空页
    const force = shouldForceHistoryLoadOnSelect();
    // 无论历史是否读成功都挂线程：失败时 toast，勿留空白主区（去对话后像没打开）。
    void chat.load(agentId, token, userId, force).finally(() => {
      // touch 再 LRU：超额空闲卸 Vue 树，histories / HITL 缓存仍留在 useAgentChat
      applyVisitedLru(touchVisited(visitedAgentIds.value, agentId));
    });
  },
  { immediate: true },
);

// 远程回合结束：未挂载线程订不到 turn-progress 时，靠 busy 消失兜底重拉；
// 顺手清「流内挂过、attention 从未认领」的幽灵 Dock（比每帧 idle 误杀安全）。
watch(
  () => [...(attention.value.busyAgentIds ?? [])],
  (next, prev) => {
    if (!session.value || !prev) return;
    const freed = agentIdsFreedFromBusy(prev, next);
    if (freed.length === 0) return;
    const idleAgentIds = new Set(freed);
    const snap = attention.value;
    for (const agentId of staleVisitHitlAgentIds(
      chat.approvals.value,
      snap.approvals,
      seenVisitApprovalIds,
      { idleAgentIds },
    )) {
      chat.setApproval(agentId, undefined);
    }
    for (const agentId of staleVisitHitlAgentIds(
      chat.askUsers.value,
      snap.askUsers,
      seenVisitAskUserIds,
      { idleAgentIds },
    )) {
      chat.setAskUser(agentId, undefined);
    }
    for (const agentId of staleVisitHitlAgentIds(
      chat.shellHangs.value,
      snap.shellHangs,
      seenVisitShellHangIds,
      { idleAgentIds },
    )) {
      chat.setShellHang(agentId, undefined);
    }
    for (const agentId of freed) {
      void chat.load(agentId, session.value.token, session.value.userId, true);
    }
  },
);

// HITL / 选中变化时重算：保护集缩小后才能卸更多线程
watch(
  [
    () => selected.value?.agentId,
    () => attention.value.approvals,
    () => attention.value.askUsers,
    () => attention.value.shellHangs,
    () => chat.approvals.value,
    () => chat.askUsers.value,
    () => chat.shellHangs.value,
  ],
  () => {
    applyVisitedLru();
  },
  { deep: true },
);

function extrasFor(agentId: string): ThreadExtras {
  const agent = conversations.value.find((item) => item.agentId === agentId);
  return {
    personal: agent?.kind === "personal",
    kind:
      agent?.kind === "personal" || agent?.kind === "local" || agent?.kind === "recruited"
        ? agent.kind
        : "",
    name: agent?.name ?? "",
    role: agent?.role ?? "",
    remark: agent?.remark ?? "",
    background: agent?.background ?? "",
    avatarUrl: agent?.avatarUrl,
    recruited: agent?.recruited ?? false,
    syncedVersion: agent ? synced.value[agent.agentId] ?? "" : "",
    busy: busyAgent.value === agentId,
    modelConfigured: providerSettings.configured.value,
    modelLoaded: providerSettings.loaded.value,
  };
}

const emptyExtras = computed<ThreadExtras>(() => ({
  personal: false,
  kind: "",
  name: "",
  role: "",
  remark: "",
  background: "",
  recruited: false,
  syncedVersion: "",
  busy: false,
  modelConfigured: providerSettings.configured.value,
  modelLoaded: providerSettings.loaded.value,
}));

function decide(
  agentId: string,
  allow: boolean,
  scope: ApprovalScope = "once",
  options?: { browserEngine?: "guest" | "system" },
): void {
  if (!session.value) return;
  void chat.decide(agentId, session.value.token, allow, scope, options).then(() => pullAttention());
}

function answerAsk(agentId: string, answer: AskUserAnswer): void {
  if (!session.value) return;
  void chat.answerAsk(agentId, session.value.token, answer).then(() => pullAttention());
}

function decideShellHang(agentId: string, action: "kill" | "wait" | "bg"): void {
  if (!session.value) return;
  void chat.decideShellHang(agentId, session.value.token, action).then(() => pullAttention());
}

function queueBehind(
  items: ReadonlyArray<{ id: string; agentId: string }>,
  item: { id: string; agentId: string },
): number {
  const same = items.filter((entry) => entry.agentId === item.agentId);
  const index = same.findIndex((entry) => entry.id === item.id);
  if (index < 0) return 0;
  return same.length - index - 1;
}

/** 上一帧 attention 见过的一对一 HITL id；只据此判断「远程已决应清 Dock」。 */
let seenVisitApprovalIds = new Set<string>();
let seenVisitAskUserIds = new Set<string>();
let seenVisitShellHangIds = new Set<string>();

/** 冷启动 / 未挂载线程：用 runtime attention 补齐一对一 HITL。群 HITL 走 roomGroups。 */
watch(
  attention,
  (snap) => {
    // 只清「上一帧 attention 见过、这一帧没了」——远程已决。
    // 勿对从未进 attention 的流内 Dock 按 idle 误杀：慢机上空 pulse 会晚到，把刚挂上的审批/问卷拆掉。
    // 流内幽灵改在 busy 下降沿清（见下方 busyAgentIds watch）。
    for (const agentId of staleVisitHitlAgentIds(
      chat.approvals.value,
      snap.approvals,
      seenVisitApprovalIds,
    )) {
      chat.setApproval(agentId, undefined);
    }
    for (const agentId of staleVisitHitlAgentIds(
      chat.askUsers.value,
      snap.askUsers,
      seenVisitAskUserIds,
    )) {
      chat.setAskUser(agentId, undefined);
    }
    for (const agentId of staleVisitHitlAgentIds(
      chat.shellHangs.value,
      snap.shellHangs,
      seenVisitShellHangIds,
    )) {
      chat.setShellHang(agentId, undefined);
    }
    seenVisitApprovalIds = visitHitlLiveIds(snap.approvals);
    seenVisitAskUserIds = visitHitlLiveIds(snap.askUsers);
    seenVisitShellHangIds = visitHitlLiveIds(snap.shellHangs);
    for (const item of snap.approvals) {
      if (item.groupId) continue;
      const behind = queueBehind(snap.approvals.filter((row) => !row.groupId), item);
      const existing = Object.values(chat.approvals.value).find((entry) => entry?.id === item.id);
      if (existing) {
        if (
          existing.askedByName !== item.askedByName ||
          existing.taskLabel !== item.taskLabel ||
          existing.queueBehind !== behind
        ) {
          chat.setApproval(item.agentId, {
            ...existing,
            askedByName: item.askedByName,
            taskLabel: item.taskLabel,
            queueBehind: behind,
          });
        }
        continue;
      }
      const current = chat.approvals.value[item.agentId];
      if (current) continue;
      chat.setApproval(item.agentId, {
        id: item.id,
        toolCallId: item.toolCallId,
        toolName: item.toolName,
        args: item.args,
        askedByName: item.askedByName,
        taskLabel: item.taskLabel,
        queueBehind: behind,
      });
    }
    for (const item of snap.askUsers) {
      if (item.groupId) continue;
      const behind = queueBehind(snap.askUsers.filter((row) => !row.groupId), item);
      const existing = Object.values(chat.askUsers.value).find((entry) => entry?.id === item.id);
      if (existing) {
        if (
          existing.askedByName !== item.askedByName ||
          existing.taskLabel !== item.taskLabel ||
          existing.queueBehind !== behind
        ) {
          chat.setAskUser(item.agentId, {
            ...existing,
            askedByName: item.askedByName,
            taskLabel: item.taskLabel,
            queueBehind: behind,
          });
        }
        continue;
      }
      const current = chat.askUsers.value[item.agentId];
      if (current) continue;
      chat.setAskUser(item.agentId, {
        id: item.id,
        toolCallId: item.toolCallId,
        questions: item.questions,
        askedByName: item.askedByName,
        taskLabel: item.taskLabel,
        queueBehind: behind,
      });
    }
    for (const item of snap.shellHangs) {
      if (item.groupId) continue;
      const behind = queueBehind(snap.shellHangs.filter((row) => !row.groupId), item);
      const existing = Object.values(chat.shellHangs.value).find((entry) => entry?.id === item.id);
      if (existing) {
        if (
          existing.askedByName !== item.askedByName ||
          existing.taskLabel !== item.taskLabel ||
          existing.queueBehind !== behind
        ) {
          chat.setShellHang(item.agentId, {
            ...existing,
            askedByName: item.askedByName,
            taskLabel: item.taskLabel,
            queueBehind: behind,
          });
        }
        continue;
      }
      const current = chat.shellHangs.value[item.agentId];
      if (current) continue;
      chat.setShellHang(item.agentId, {
        id: item.id,
        toolCallId: item.toolCallId,
        toolName: item.toolName,
        command: item.command,
        elapsedMs: item.elapsedMs,
        askedByName: item.askedByName,
        taskLabel: item.taskLabel,
        queueBehind: behind,
      });
    }
  },
  { deep: true },
);

async function abortTurn(agentId: string): Promise<void> {
  if (!session.value) return;
  await chat.abortTurn(agentId, session.value.token, session.value.userId);
  void pullAttention();
}

function busyTurnFor(agentId: string) {
  return attention.value.busyTurns.find((item) => item.agentId === agentId) ?? null;
}

/**
 * 旁路回合刷历史。flag 放在本页：AgentThread remount 不会丢掉「本回合已展示用户气泡」。
 * - 无 kind（wake/steer）：一律 remount
 * - dirty：每回合首次 remount（同步 Web 用户消息），其后只合盘
 * - done：remount 并清 flag
 */
const remoteDirtyRemounted = new Set<string>();

async function reloadHistory(
  agentId: string,
  options: { remount?: boolean; kind?: "dirty" | "done" } = {},
): Promise<void> {
  if (!session.value || !agentId) return;
  await pullAttention();
  let bumpEpoch = options.remount !== false;
  if (options.kind === "dirty") {
    bumpEpoch = shouldBumpEpochForTurnProgress("dirty", remoteDirtyRemounted.has(agentId));
    if (bumpEpoch) remoteDirtyRemounted.add(agentId);
  } else if (options.kind === "done") {
    bumpEpoch = true;
    remoteDirtyRemounted.delete(agentId);
  }
  await chat.load(agentId, session.value.token, session.value.userId, true, {
    bumpEpoch,
  });
}

async function clearContext(agentId: string): Promise<void> {
  if (!session.value) return;
  await chat.clearContext(agentId, session.value.token, session.value.userId);
}

async function clearHistory(agentId: string): Promise<void> {
  if (!session.value) return;
  await chat.clearHistory(agentId, session.value.token, session.value.userId);
  await refresh();
}

function onTurnEnd(agentId: string, preview: string, messages: UIMessage[]): void {
  chat.syncMessages(agentId, messages);
  chat.turnEnded(agentId, preview);
}

const groupSurface = computed(() => Boolean(roomGroups.openRoom.value) || roomGroups.creating.value);

// 切进群聊层：底下 AgentThread 的 selected 常仍保留，active 必须变假并立刻藏 Guest WCV
watch(groupSurface, (on) => {
  if (on) void window.agentUp?.guestBrowserHideAll?.();
});

/** 只有会话页在前台时才算「正在看」，切到市场 / 设置后横幅照常弹。 */
const bannerPageActive = ref(false);

function syncBannerSurface(): void {
  if (!bannerPageActive.value) {
    setBannerSurface(null);
    return;
  }
  const groupId = roomGroups.selectedGroupId.value;
  if (groupId && !roomGroups.creating.value) {
    setBannerSurface({ kind: "group", id: groupId });
    return;
  }
  // 建群面板盖住了单聊，不能把底下的会话当成正在看。
  if (groupSurface.value || !selectedId.value) {
    setBannerSurface(null);
    return;
  }
  setBannerSurface({ kind: "agent", id: selectedId.value });
}

onActivated(() => {
  bannerPageActive.value = true;
  syncBannerSurface();
});
onDeactivated(() => {
  bannerPageActive.value = false;
  setBannerSurface(null);
});
watch([groupSurface, () => roomGroups.selectedGroupId.value, selectedId], () => {
  if (!bannerPageActive.value) return;
  syncBannerSurface();
});

// 系统横幅点击：打开对应单聊或群。Agent 列表还没到时先留着，到了再开。
watch([pendingNotice, conversations], () => {
  const target = pendingNotice.value;
  if (!target || target.kind === "schedule") return;
  if (target.kind === "group") {
    roomGroups.selectGroup(target.id);
    pendingNotice.value = null;
    return;
  }
  const agent = conversations.value.find((item) => item.agentId === target.id);
  if (!agent) return;
  selectAgent(agent);
  pendingNotice.value = null;
});

watch(
  () => session.value?.userId,
  () => {
    void roomGroups.load();
  },
  { immediate: true },
);

// 市场一键成群：带 ?group= 进来时打开对应群，并清掉 query 以免刷新重复选中
watch(
  [() => route.query.group, () => roomGroups.groups.value],
  () => {
    const raw = route.query.group;
    const groupId = typeof raw === "string" ? raw.trim() : "";
    if (!groupId) return;
    if (!roomGroups.groups.value.some((room) => room.id === groupId)) return;
    roomGroups.selectGroup(groupId);
    void router.replace({ name: "conversation", query: {} });
  },
  { immediate: true },
);

function selectAgent(agent: Parameters<typeof select>[0]): void {
  roomGroups.closeSurface();
  select(agent);
}

/** 群名片：用 computed 稳住引用，避免 liveMessage 每个 chunk 都 map 新数组拖垮历史线程。 */
const groupMemberRoles = computed(() =>
  conversations.value.map((agent) => ({
    agentId: agent.agentId,
    role: agent.role,
    avatarUrl: agent.avatarUrl,
  })),
);

const threadRoster = computed((): ThreadRoster => ({
  agents: conversations.value.map((agent) => ({
    agentId: agent.agentId,
    name: agent.name,
    role: agent.role,
    remark: agent.remark,
    avatarUrl: agent.avatarUrl,
    available: agent.recruited === true || agent.kind === "personal" || agent.kind === "local",
  })),
  openAgent(agentId: string) {
    const agent = conversations.value.find((item) => item.agentId === agentId);
    if (!agent || (agent.kind !== "personal" && agent.kind !== "local" && !agent.recruited)) {
      return "dismissed";
    }
    // 群表面叠在单聊之上：去对话须先关群，否则选中了也看不见。
    roomGroups.closeSurface();
    select(agent);
    return "opened";
  },
}));
</script>

<template>
  <div
    ref="layoutEl"
    class="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-paper min-[730px]:grid-cols-[var(--conversation-sidebar)_minmax(0,1fr)] min-[730px]:grid-rows-1"
    :style="{ '--conversation-sidebar': conversationSidebarCss }"
  >
    <!-- 会话侧栏（微信列表面；可折成头像轨） -->
    <aside class="relative flex min-h-0 min-w-0 flex-col border-r border-rule bg-paper text-foreground">
      <AgentSidebar
        :rows="rows"
        :groups="roomGroups.groups.value"
        :selected-group-id="roomGroups.selectedGroupId.value"
        :group-attention="groupAttention"
        :creating-group="roomGroups.creating.value"
        :collapsed="sidebarCollapsed"
        @select="selectAgent"
        @select-group="roomGroups.selectGroup"
        @create-group="roomGroups.beginCreate"
        @toggle-collapsed="toggleSidebarCollapsed"
      />
      <button
        v-if="!sidebarCollapsed"
        type="button"
        class="app-no-drag absolute inset-y-0 right-0 z-10 hidden w-1.5 translate-x-1/2 cursor-col-resize border-0 bg-transparent p-0 outline-none transition duration-200 hover:bg-muted focus-visible:bg-muted/80 min-[730px]:block"
        aria-label="调整会话列表宽度"
        @pointerdown="onSidebarResize"
      />
    </aside>

    <!-- 会话主区：已访问线程叠放常驻，切走 v-show 隐藏以保留 stream -->
    <main class="relative min-h-0 min-w-0 overflow-hidden bg-background">
      <div
        v-if="groupSurface"
        class="absolute inset-0 z-10 flex min-h-0 min-w-0 bg-background"
      >
        <GroupCreatePanel
          v-if="roomGroups.creating.value"
          class="h-full min-h-0 flex-1"
          :title="roomGroups.title.value"
          :agents="roomGroups.roster.value"
          :picked="roomGroups.picked.value"
          :default-holder-id="roomGroups.defaultHolderId.value"
          :busy="roomGroups.busy.value"
          @update:title="roomGroups.title.value = $event"
          @toggle="roomGroups.toggle"
          @set-default-holder="roomGroups.setDefaultHolder"
          @submit="roomGroups.create"
        />
        <GroupThread
          v-else-if="roomGroups.openRoom.value"
          :room="roomGroups.openRoom.value"
          :roster="threadRoster"
          :member-roles="groupMemberRoles"
          :token="session?.token ?? ''"
          :user-id="session?.userId ?? ''"
          :busy="roomGroups.busy.value"
          :live-message="roomGroups.liveMessage.value"
          :ask-user="roomGroups.askUser.value"
          :approval="roomGroups.approval.value"
          :shell-hang="roomGroups.shellHang.value"
          :clear-context="roomGroups.clearContext"
          :delete-group="roomGroups.remove"
          :clear-workspace="roomGroups.clearWorkspace"
          :rename-title="roomGroups.rename"
          :set-model-mode="roomGroups.setModelMode"
          :set-group-model="roomGroups.setModel"
          :set-members="roomGroups.setMembers"
          :agents="roomGroups.roster.value"
          :history-has-more="roomGroups.historyHasMore.value"
          :load-older="roomGroups.loadEarlier"
          @send="roomGroups.send"
          @edit="roomGroups.edit"
          @cancel-queue="roomGroups.cancelQueue"
          @stop="roomGroups.stop"
          @answer="roomGroups.answerAsk"
          @decide="(allow, scope, browserEngine) => roomGroups.decideApproval(allow, scope, { browserEngine })"
          @shell-hang-decide="roomGroups.decideShellHang"
        />
      </div>
      <div
        v-for="thread in threads"
        v-show="!groupSurface && selected?.agentId === thread.agentId"
        :key="`${thread.agentId}:${thread.epoch}`"
        class="absolute inset-0 min-h-0 min-w-0 overflow-hidden"
      >
        <AgentThread
          :agent-id="thread.agentId"
          :token="session?.token ?? ''"
          :user-id="session?.userId ?? ''"
          :messages="chat.histories.value[thread.agentId] ?? emptyMessages"
          :extras="extrasFor(thread.agentId)"
          :roster="threadRoster"
          :active="isAgentThreadSurfaceActive({
            groupSurface,
            selectedAgentId: selected?.agentId,
            threadAgentId: thread.agentId,
          })"
          :approval="chat.approvals.value[thread.agentId]"
          :ask-user="chat.askUsers.value[thread.agentId]"
          :shell-hang="chat.shellHangs.value[thread.agentId]"
          :busy-turn="busyTurnFor(thread.agentId)"
          :incoming-delegations="delegationPresence.incoming[thread.agentId] ?? []"
          :abort-turn="() => abortTurn(thread.agentId)"
          :reload-history="(opts) => reloadHistory(thread.agentId, opts)"
          :history-has-more="chat.historyHasMore.value[thread.agentId] === true"
          :load-older="() => chat.loadOlder(thread.agentId, session?.token ?? '', session?.userId ?? '')"
          :reveal-earlier="chat.revealEarlier.value[thread.agentId] ?? 0"
          :consume-reveal="() => chat.consumeReveal(thread.agentId)"
          :clear-context="() => clearContext(thread.agentId)"
          :clear-history="() => clearHistory(thread.agentId)"
          :set-remark="(remark) => setRemark(thread.agentId, remark)"
          :dismiss="() => dismiss(thread.agentId)"
          @decide="(allow, scope, browserEngine) => decide(thread.agentId, allow, scope, { browserEngine })"
          @approval="chat.setApproval(thread.agentId, $event)"
          @ask-user="chat.setAskUser(thread.agentId, $event)"
          @shell-hang="chat.setShellHang(thread.agentId, $event)"
          @answer="(answer) => answerAsk(thread.agentId, answer)"
          @shell-hang-decide="(action) => decideShellHang(thread.agentId, action)"
          @turn-end="(preview, messages) => onTurnEnd(thread.agentId, preview, messages)"
          @running="setWorking(thread.agentId, $event)"
        />
      </div>
      <div
        v-if="!groupSurface && (!selected || !session)"
        key="empty"
        class="absolute inset-0 min-h-0 min-w-0 overflow-hidden"
      >
        <AgentThread
          agent-id=""
          token=""
          user-id=""
          :messages="[]"
          :extras="emptyExtras"
        />
      </div>
    </main>
    <!-- 会话内统一 Agent 资料弹窗 -->
    <AgentProfileDialog
      v-if="profileAgent"
      :open="profileOpen"
      :agent="profileAgent"
      :scene="profileScene"
      @update:open="profileOpen = $event"
      @chat="onProfileChat"
      @edit="onProfileEdit"
    />
  </div>
</template>
