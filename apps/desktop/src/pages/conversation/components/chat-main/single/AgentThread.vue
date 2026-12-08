<script setup lang="ts">
import { AISDKChat } from "@assistant-ui/ai-sdk";
import { createInlineImageAttachmentAdapter } from "../../../model/composer/inline-image-attachment";
import { AuiConfig, AuiProvider } from "@assistant-ui/vue";
import type { UIMessage } from "ai";
import { computed, onBeforeUnmount, provide, ref, shallowRef, toRef, watch } from "vue";
import { useThreadPreview } from "../../../composables/useThreadPreview";
import { provideThreadPreview } from "../../../model/thread/thread-preview";
import GuestBrowserPanel from "../space/browser/GuestBrowserPanel.vue";
import EmbeddedPreviewPanel from "../space/preview/EmbeddedPreviewPanel.vue";
import PreviewPortConflictDialog from "../space/preview/PreviewPortConflictDialog.vue";
import InteractionSpaceShell from "../space/InteractionSpaceShell.vue";
import RoutinesPanel from "../space/routines/RoutinesPanel.vue";
import WorkspacePanel from "../space/workspace/WorkspacePanel.vue";

import { DesktopApi } from "../../../../../shared/api/runtime";
import ChatSettingsPanel from "./ChatSettingsPanel.vue";
import FollowUpQueueStrip from "../chat/FollowUpQueueStrip.vue";
import FollowUpResumeDialog from "../chat/FollowUpResumeDialog.vue";
import { useInteractionSpaces } from "../../../composables/useInteractionSpaces";
import { interactionSpacesKey } from "../../../model/space/interaction-spaces";
import {
  AGENT_GUEST_BROWSER_ID,
  guestCleanupForClosedSpaceTab,
  guestIdForSpaceTab,
  type SpaceKind,
  type SpaceTab,
} from "../../../model/space/space-kinds";
import {
  releaseGuestBrowserOwner,
  shouldApplyGuestBrowserIpc,
} from "../../../model/guest-browser-owner";

import { useDesktop } from "../../../../../app/desktop";
import { createAgentUpTransport } from "../../../../../shared/api/agent-transport";
import { runtimeBaseUrl as defaultRuntimeBaseUrl } from "../../../../../shared/api/runtime";
import type { BusyTurn } from "../../../../../shared/api/runtime/chat";
import {
  isAgentUpApproval,
  isAgentUpAskUser,
  isAgentUpDelegationStarted,
  isAgentUpModelUnavailable,
  isAgentUpShellHang,
  lastMessagePreview,
  type AgentUpApprovalData,
  type AgentUpAskUserData,
  type AgentUpDelegationStartedData,
  type AgentUpShellHangData,
  type ApprovalScope,
  type AskUserAnswer,
  type ShellHangAction,
} from "../../../../../shared/model/chat/chat";
import { showToast } from "../../../../../shared/model/ui/toast";
import { t } from "../../../../../shared/model/ui/ui-locale";
import { useDelegationFleet } from "../../../composables/useDelegationFleet";
import { useTurnProgress } from "../../../composables/useTurnProgress";
import { useWakeTurnStream } from "../../../composables/useWakeTurnStream";
import { useWorkspacePaneWidth } from "../../../composables/usePaneWidth";
import { useSpaceFullView } from "../../../composables/useSpaceFullView";
import { clearProcessFoldState } from "../../../model/message/process-fold-state";
import { shouldAttachBypassTurnStream } from "../../../model/thread/bypass-turn-stream";
import {
  shouldReloadHistoryFromTurnProgress,
  TURN_PROGRESS_DIRTY_RELOAD_DEBOUNCE_MS,
  type TurnProgressSyncKind,
} from "../../../model/thread/remote-history-sync";
import {
  composerAttachKey,
  type ComposerAttachApi,
} from "../../../model/composer/composer-attach";
import { threadActionsKey, type ThreadActions } from "../../../model/thread/thread-actions";
import { threadActiveKey } from "../../../model/thread/thread-active";
import { threadAgentIdKey } from "../../../model/thread/thread-agent-id";
import { threadApprovalKey } from "../../../model/thread/thread-approval";
import { threadAskUserKey } from "../../../model/thread/thread-ask-user";
import { threadBusyTurnKey } from "../../../model/thread/thread-busy-turn";
import { threadWakeLiveKey } from "../../../model/thread/thread-wake-live";
import {
  threadDelegationKey,
  type DelegationProcessTarget,
  type ThreadDelegationApi,
} from "../../../model/thread/thread-delegation";
import { threadExtrasKey, type ThreadExtras } from "../../../model/thread/thread-extras";
import {
  threadEarlierKey,
  threadRevealConsumedKey,
  threadRevealEarlierKey,
  type ThreadEarlier,
} from "../../../model/thread/thread-earlier";
import { threadRosterKey, type ThreadRoster } from "../../../model/thread/thread-roster";
import type { IncomingDelegation } from "../../../model/sidebar/delegation-presence";
import OrchestrationBar from "../chat/thread/assistant-ui/byproducts/OrchestrationBar.vue";
import DelegationProcessDialog from "../chat/thread/assistant-ui/byproducts/DelegationProcessDialog.vue";
import Thread from "../chat/thread/Thread.vue";
import Composer from "../chat/thread/composer/Composer.vue";
import ApprovalDock from "../chat/thread/dock/ApprovalDock.vue";
import AskUserDock from "../chat/thread/dock/AskUserDock.vue";
import PlanDock from "../chat/thread/dock/PlanDock.vue";
import ShellHangDock from "../chat/thread/dock/ShellHangDock.vue";
import ConversationHeader from "./ConversationHeader.vue";
import DelegationOccupancyBanner from "./DelegationOccupancyBanner.vue";
import ThreadRunningBridge from "./ThreadRunningBridge.vue";
import ChatPane from "../chat/ChatPane.vue";

const props = withDefaults(
  defineProps<{
    agentId: string;
    token: string;
    userId: string;
    messages: UIMessage[];
    extras: ThreadExtras;
    /** 侧栏名片 + 打开会话，供协助头像解析与跳转。 */
    roster?: ThreadRoster;
    /** attention 本会话 busy turn（wake 编排可见）。 */
    busyTurn?: BusyTurn | null;
    /** 主区当前是否显示本线程（切走再进时清空过程折叠记忆）。 */
    active?: boolean;
    /** 别人派给本 Agent、仍在进行的异步委托。直聊横幅用，不进历史。 */
    incomingDelegations?: IncomingDelegation[];
    approval?: AgentUpApprovalData;
    askUser?: AgentUpAskUserData;
    shellHang?: AgentUpShellHangData;
    runtimeBaseUrl?: string;
    abortTurn?: () => Promise<void>;
    /**
     * 旁路回合重载历史。
     * kind=dirty/done 由父级决定是否 bump epoch；无 kind 时默认 remount（wake/steer）。
     */
    reloadHistory?: (options?: { kind?: "dirty" | "done"; remount?: boolean }) => Promise<void>;
    historyHasMore?: boolean;
    loadOlder?: () => Promise<number>;
    revealEarlier?: number;
    consumeReveal?: () => void;
    clearContext?: () => Promise<void>;
    clearHistory?: () => Promise<void>;
    setRemark?: (remark: string) => Promise<void>;
    dismiss?: () => Promise<void>;
  }>(),
  { active: true, busyTurn: null, incomingDelegations: () => [] },
);
const emit = defineEmits<{
  decide: [allow: boolean, scope?: ApprovalScope, browserEngine?: "guest" | "system"];
  approval: [value: AgentUpApprovalData | undefined];
  askUser: [value: AgentUpAskUserData | undefined];
  shellHang: [value: AgentUpShellHangData | undefined];
  answer: [answer: AskUserAnswer];
  "shell-hang-decide": [action: ShellHangAction];
  "turn-end": [preview: string, messages: UIMessage[]];
  running: [running: boolean];
}>();

provide(threadExtrasKey, toRef(props, "extras"));
/** 人侧预览：thread 工作区 recipe + 内嵌面板 */
const threadPreview = useThreadPreview({
  agentId: toRef(props, "agentId"),
  personal: computed(() => props.extras.personal === true),
});
provideThreadPreview(threadPreview);
const previewActive = threadPreview.active;
const previewOpen = threadPreview.open;
const previewBusy = threadPreview.busy;
provide(
  threadEarlierKey,
  computed<ThreadEarlier>(() => ({
    hasMore: props.historyHasMore === true,
    loadOlder: props.loadOlder ?? (async () => 0),
  })),
);
provide(
  threadRevealEarlierKey,
  computed(() => props.revealEarlier ?? 0),
);
provide(threadRevealConsumedKey, () => {
  props.consumeReveal?.();
});
provide(threadAgentIdKey, props.agentId);
provide(threadActiveKey, toRef(props, "active"));
provide(
  threadRosterKey,
  computed(
    () =>
      props.roster ?? {
        agents: [],
        openAgent: () => "dismissed" as const,
      },
  ),
);
// 顶栏与 Thread 内 Composer 都能读到 pending HITL / wake
provide(threadAskUserKey, toRef(props, "askUser"));
provide(threadApprovalKey, toRef(props, "approval"));
provide(threadBusyTurnKey, toRef(props, "busyTurn"));
// Composer 挂载后写入；工作区侧栏据此把文件插成 @ATTACHMENTS 芯片
provide(composerAttachKey, shallowRef<ComposerAttachApi | null>(null));

/** toolCallId → taskId（transient started）；过程弹窗旁路打开。 */
const taskIdByToolCall = ref(new Map<string, string>());
/** toolCallId / taskId → 派出时模型快照（协助面板状态旁标形）。 */
const replyModelByKey = ref(new Map<string, NonNullable<AgentUpDelegationStartedData["replyModel"]>>());
const processOpen = ref(false);
const processTarget = ref<DelegationProcessTarget | null>(null);
const delegationApi = computed<ThreadDelegationApi>(() => ({
  registerStarted(data) {
    if (data.toolCallId) {
      const next = new Map(taskIdByToolCall.value);
      next.set(data.toolCallId, data.taskId);
      taskIdByToolCall.value = next;
    }
    if (data.replyModel) {
      const models = new Map(replyModelByKey.value);
      models.set(data.taskId, data.replyModel);
      if (data.toolCallId) models.set(data.toolCallId, data.replyModel);
      replyModelByKey.value = models;
    }
  },
  resolveTaskId(toolCallId) {
    return taskIdByToolCall.value.get(toolCallId);
  },
  resolveReplyModel(toolCallIdOrTaskId) {
    return replyModelByKey.value.get(toolCallIdOrTaskId);
  },
  openProcess(target) {
    processTarget.value = target;
    processOpen.value = true;
  },
}));
provide(threadDelegationKey, delegationApi);

const resolvedRuntimeBaseUrl = computed(
  () => props.runtimeBaseUrl ?? defaultRuntimeBaseUrl(),
);
const runtimeApi = new DesktopApi();

const { pulseFleets } = useDesktop();
const runningDelegations = computed(() => pulseFleets.value.runningDelegations);
const runningJobs = computed(() => pulseFleets.value.runningJobs);
const {
  items: fleetItems,
  noteStarted: noteFleetStarted,
  noteCancelled: noteFleetCancelled,
} = useDelegationFleet({
  agentId: toRef(props, "agentId"),
  active: toRef(props, "active"),
  runningDelegations,
  runningJobs,
});

const streamRunning = ref(false);
/** wake / 远程 prompt / 卸后再挂：订 `/turn-stream`，与本机 `/prompt` 互斥。 */
const bypassTurnStreamEnabled = computed(() =>
  shouldAttachBypassTurnStream({
    active: props.active,
    busyTurn: props.busyTurn,
    streamRunning: streamRunning.value,
  }),
);
/** 本轮 /prompt 流里成功走过 steer：收口后要重拉历史，不能只用流内 messages 覆盖。 */
const steeredDuringTurn = ref(false);
/** 入队成功后递增，驱动 FollowUpQueueStrip 立刻刷新。 */
const followUpRefreshTick = ref(0);
/** followUp 队列被消费时先亮出来的用户那条（runtime 侧已拼成一条）。 */
const wakeUserText = ref("");

/**
 * 远程 /app 走本机 promptStream 落盘，但不经 Desktop 自己的 /prompt SSE；
 * 激活中或本会话 busy 时订 turn-progress。
 * dirty 防抖后交给父级：首 dirty remount 同步用户气泡，其后 soft；done 再权威合并。
 */
const turnProgressEnabled = computed(
  () => Boolean(props.active) || Boolean(props.busyTurn),
);

let turnProgressDirtyTimer: ReturnType<typeof setTimeout> | undefined;

function reloadHistoryFromTurnProgress(kind: TurnProgressSyncKind): void {
  if (!shouldReloadHistoryFromTurnProgress(streamRunning.value)) return;
  if (kind === "done") {
    if (turnProgressDirtyTimer !== undefined) {
      clearTimeout(turnProgressDirtyTimer);
      turnProgressDirtyTimer = undefined;
    }
    void props.reloadHistory?.({ kind: "done" });
    return;
  }
  // dirty：防抖合并工具环连发；是否 remount 由父级按「本回合是否已展示」决定
  if (turnProgressDirtyTimer !== undefined) clearTimeout(turnProgressDirtyTimer);
  turnProgressDirtyTimer = setTimeout(() => {
    turnProgressDirtyTimer = undefined;
    void props.reloadHistory?.({ kind: "dirty" });
  }, TURN_PROGRESS_DIRTY_RELOAD_DEBOUNCE_MS);
}

onBeforeUnmount(() => {
  if (turnProgressDirtyTimer !== undefined) {
    clearTimeout(turnProgressDirtyTimer);
    turnProgressDirtyTimer = undefined;
  }
});

useTurnProgress({
  baseUrl: resolvedRuntimeBaseUrl,
  token: toRef(props, "token"),
  userId: toRef(props, "userId"),
  agentId: toRef(props, "agentId"),
  enabled: turnProgressEnabled,
  onDirty: () => reloadHistoryFromTurnProgress("dirty"),
  onDone: () => reloadHistoryFromTurnProgress("done"),
});

const { streaming: wakeStreaming, liveMessage: wakeLiveMessage } = useWakeTurnStream({
  baseUrl: resolvedRuntimeBaseUrl,
  token: toRef(props, "token"),
  userId: toRef(props, "userId"),
  agentId: toRef(props, "agentId"),
  enabled: bypassTurnStreamEnabled,
  handlers: {
    onApproval: (data) => emit("approval", data),
    onAskUser: (data) => emit("askUser", data),
    onShellHang: (data) => emit("shellHang", data),
    onDelegationStarted: (data) => {
      delegationApi.value.registerStarted(data);
      noteFleetStarted(data);
    },
    onUserEcho: (text) => {
      wakeUserText.value = text;
    },
    onDone: () => {
      void props.reloadHistory?.();
    },
  },
});

// 新一轮旁路开始就撤掉上一条直播用户气泡：避免和历史里的同一条重复占位；
// 生产里 busyTurn 也会在同一时间解开，live 区块整体让位给权威历史。
watch(bypassTurnStreamEnabled, (on) => {
  if (on) wakeUserText.value = "";
});

provide(
  threadWakeLiveKey,
  computed(() => ({
    streaming: wakeStreaming.value,
    message:
      bypassTurnStreamEnabled.value || wakeStreaming.value ? wakeLiveMessage.value : null,
    userText:
      bypassTurnStreamEnabled.value || wakeStreaming.value ? wakeUserText.value : "",
  })),
);

const orchestrating = computed(
  () =>
    bypassTurnStreamEnabled.value ||
    wakeStreaming.value ||
    fleetItems.value.length > 0 ||
    streamRunning.value,
);

watch(orchestrating, (value) => emit("running", value), { immediate: true });

// 重新进入本对话：清空过程折叠缓存（组件常驻 v-show，不能靠卸载）
watch(
  () => props.active,
  (active, prev) => {
    if (active && prev === false) clearProcessFoldState(props.agentId);
    // 切走其它 Agent 时立刻藏 Guest：面板仍 v-show 挂着，不能靠 unmount
    if (!active && prev === true) {
      void window.agentUp?.guestBrowserHideAll?.();
    }
  },
);
const clearing = ref(false);
const clearingHistory = ref(false);
/** 停止后仍留在队列里的条数（§12.8.1 的「还有 N 条，要继续吗」）。 */
const pendingFollowUps = ref(0);
const resumeFollowUpsOpen = ref(false);
/** 立刻收起 AskUser / 审批 / 命令超时浮层（不依赖 SSE）。 */
function dismissHitl(): void {
  if (props.askUser) emit("askUser", undefined);
  if (props.approval) emit("approval", undefined);
  if (props.shellHang) emit("shellHang", undefined);
}

const threadActions = computed<ThreadActions>(() => ({
  clearing: clearing.value,
  clearingHistory: clearingHistory.value,
  async clearContext() {
    if (!props.clearContext || clearing.value || clearingHistory.value) return;
    clearing.value = true;
    try {
      dismissHitl();
      await props.clearContext();
    } finally {
      clearing.value = false;
    }
  },
  async clearHistory() {
    if (!props.clearHistory || clearing.value || clearingHistory.value) return;
    clearingHistory.value = true;
    try {
      dismissHitl();
      await props.clearHistory();
    } finally {
      clearingHistory.value = false;
    }
  },
  async setRemark(remark: string) {
    if (!props.setRemark) return;
    await props.setRemark(remark);
  },
  async dismiss() {
    if (!props.dismiss) return;
    await props.dismiss();
  },
  /** 本地 Agent App（SDK）接入：回合中的新消息进 runtime 的 followUp 队列（.cursor/skills/agentup-sdk-adapter/references/follow-up.md）。 */
  async enqueueFollowUp(text: string) {
    await runtimeApi.enqueueFollowUp(props.token, props.userId, props.agentId, text);
    // 条轮询已降到 pulse 同拍：入队后立刻刷，避免队列 UI 空等 2.5s。
    followUpRefreshTick.value += 1;
  },
  /**
   * 插话（API / Pi 原生接入）：先试 runtime 的 Pi 原生 steer。
   * 插不上（没在跑 / 外部 agent 接入）就返回 false，Composer 退回「停止后重发」（§12.8）。
   * 成功则记下本轮有插话：onFinish 后重拉历史，避免流内 messages 冲掉中段用户气泡。
   */
  async steerTurn(text: string): Promise<boolean> {
    if (!props.token || !props.userId || !props.agentId) return false;
    try {
      const ok = await runtimeApi.steerTurn(props.token, props.agentId, props.userId, text);
      if (ok) steeredDuringTurn.value = true;
      return ok;
    } catch {
      // 插话失败不挡输入：退回老路子
      return false;
    }
  },
  async stopTurn() {
    dismissHitl();
    if (!props.abortTurn) return;
    try {
      await props.abortTurn();
    } catch {
      // 停止失败不挡 UI；重发时 transport 仍会 409→abort→重试。
    }
    await askPendingFollowUps();
  },
}));

/**
 * 停止不清队列（§12.8.1）：停下后若队列还有内容，弹一次「还有 N 条，要继续吗」。
 * 只有本地 Agent App（SDK）接入会有队列；其它接入查出来是空，自然不弹。
 */
async function askPendingFollowUps(): Promise<void> {
  if (!props.token || !props.userId || !props.agentId) return;
  try {
    const queue = await runtimeApi.listFollowUps(props.token, props.userId, props.agentId);
    if (queue.length === 0) return;
    pendingFollowUps.value = queue.length;
    resumeFollowUpsOpen.value = true;
  } catch {
    // 队列拉不到就不打扰，保持"已停止"的安静状态
  }
}

/** 继续：显式通知 runtime 把保留的队列合并成一条再开一轮。 */
async function resumePendingFollowUps(): Promise<void> {
  resumeFollowUpsOpen.value = false;
  try {
    await runtimeApi.resumeFollowUps(props.token, props.userId, props.agentId);
  } catch {
    // 状态若已变化（例如队列被别处清空），关闭弹窗即可。
  }
}

/** 清空：当前轮已经停止，只需撤掉保留的队列。 */
async function clearPendingFollowUps(): Promise<void> {
  resumeFollowUpsOpen.value = false;
  try {
    await runtimeApi.clearFollowUps(props.token, props.userId, props.agentId);
  } catch {
    // 队列状态已变化时安静关闭弹窗。
  }
}
provide(threadActionsKey, threadActions);

/** 互动列多 Tab（按 agentId 保活）；对话设置单独盖在对话列内，不占业务槽。 */
const spaces = useInteractionSpaces(toRef(props, "agentId"));
provide(interactionSpacesKey, spaces);
const chatSettingsOpen = ref(false);
const workspaceGeneration = ref(0);
const bodyEl = ref<HTMLElement | null>(null);
const {
  width: rightPaneWidth,
  startResize: startRightPaneResize,
  fitToContainer: fitWorkspaceWidth,
} = useWorkspacePaneWidth();
const {
  fullView: spaceFullView,
  toggleFullView: toggleSpaceFullView,
  clearFullView: clearSpaceFullView,
  prepareResizeFromFull,
} = useSpaceFullView({ width: rightPaneWidth, bodyEl });
let bodyResizeObserver: ResizeObserver | null = null;

const activeSpaceKind = computed(() => spaces.activeTab.value?.kind ?? null);
/** 模板用：spaces 内嵌套 ref 不会自动解包 */
const spaceOpen = computed(() => spaces.spaceOpen.value);
const spaceTabs = computed(() => spaces.tabs.value);
const spaceActiveTabId = computed(() => spaces.activeTabId.value);
const spacePickerOpen = computed(() => spaces.pickerOpen.value);
/** 人工 browser Tab 的 omnibox 种子；Agent 单例无此字段 */
const activeBrowserInitialUrl = computed(() => {
  const tab = spaces.activeTab.value;
  if (!tab || tab.kind !== "browser") return undefined;
  return tab.initialUrl;
});
/** 顶栏侧栏钮按下态：互动列开着（含仅新建选择页） */
const workspaceOpen = spaceOpen;

function setBodyRow(el: HTMLElement | null): void {
  bodyEl.value = el;
}

/** 打开互动列 / 对话行变宽：按记住的占比还原，而不是死守上次像素。full 时跳过以免改掉进前宽。 */
function fitWorkspaceToBody(): void {
  if (spaceFullView.value) return;
  if (!spaces.spaceOpen.value || !bodyEl.value) return;
  fitWorkspaceWidth(bodyEl.value.clientWidth);
}

/** 顶栏开互动列：已开→折叠（保留 tabs）；有 tabs 已折叠→展开；无 Tab→选择页。 */
function toggleWorkspace(): void {
  if (spaces.spaceOpen.value) {
    onCollapseSpace();
    return;
  }
  if (spaces.tabs.value.length > 0) {
    spaces.expand();
    return;
  }
  spaces.openPicker();
}

function openChatSettings(): void {
  chatSettingsOpen.value = true;
}

function closeChatSettings(): void {
  chatSettingsOpen.value = false;
}

/** 关掉互动列 Tab 时同步 Guest：browser 藏起，preview 销毁。 */
function disposeGuestForClosedSpaceTab(closed: SpaceTab | null): void {
  if (!closed) return;
  const cleanup = guestCleanupForClosedSpaceTab(closed);
  if (cleanup.hideId) void window.agentUp?.guestBrowserSetVisible?.(cleanup.hideId, false);
  if (cleanup.destroyId) void window.agentUp?.guestBrowserDestroy?.(cleanup.destroyId);
  if (closed.kind !== "preview") return;
  if (!threadPreview.open.value) return;
  const recipe = threadPreview.active.value;
  if (!recipe) return;
  if (closed.recipeId && closed.recipeId !== recipe.id) return;
  void threadPreview.stop(recipe);
}

function onCloseSpaceTab(id: string): void {
  // 关 browser Tab 必须立刻藏起 WCV，否则会留在 (0,0) 左侧露馅
  disposeGuestForClosedSpaceTab(spaces.closeTab(id));
}

/** 关互动列 = 折叠：保留 tabs，Guest 只藏不毁（popup 可再展开）。 */
function onCollapseSpace(): void {
  clearSpaceFullView();
  spaces.collapse();
  void window.agentUp?.guestBrowserHideAll?.();
}

/** Runtime 真 Browser Use 工具才 focus：打开/聚焦对应 guest 的 browser 空间（预热 /ensure 不发） */
const unsubAgentFocus = window.agentUp?.onGuestBrowserAgentFocus?.((payload) => {
  const id = payload && typeof payload.id === "string" ? payload.id : "";
  // 按 visit 归属：禁止群聊开的 guest 被当前 Agent 吞掉
  if (
    !shouldApplyGuestBrowserIpc({
      threadVisitId: props.agentId,
      active: props.active,
      guestId: id || AGENT_GUEST_BROWSER_ID,
    })
  ) {
    return;
  }
  if (id) spaces.openOrFocusAgentGuest(id);
  else spaces.openOrFocus("browser");
});
/** window.open / browser_tabs new → 侧栏多开一页（复用 Space browser Tab） */
const unsubTabOpened = window.agentUp?.onGuestBrowserTabOpened?.((payload) => {
  const id = payload && typeof payload.id === "string" ? payload.id : "";
  if (
    !shouldApplyGuestBrowserIpc({
      threadVisitId: props.agentId,
      active: props.active,
      guestId: id,
    })
  ) {
    return;
  }
  if (id) spaces.openOrFocusAgentGuest(id);
});
const unsubTabClosed = window.agentUp?.onGuestBrowserTabClosed?.((payload) => {
  if (!props.active) return;
  const id = payload && typeof payload.id === "string" ? payload.id : "";
  if (!id) return;
  const match = spaces.tabs.value.find(
    (tab) => tab.kind === "browser" && guestIdForSpaceTab(tab) === id,
  );
  if (match) {
    spaces.closeTab(match.id);
    releaseGuestBrowserOwner(id, props.agentId);
  }
});
onBeforeUnmount(() => {
  unsubAgentFocus?.();
  unsubTabOpened?.();
  unsubTabClosed?.();
  void window.agentUp?.guestBrowserHideAll?.();
});

const activeGuestId = computed(() => {
  const tab = spaces.activeTab.value;
  if (!tab || spaces.pickerOpen.value) return null;
  return guestIdForSpaceTab(tab);
});
// 人眼切 Tab 只靠 surface create/bounds；接管只走 Agent 工具 adopt（勿再 watch→selectAgent）
const previewGuestId = computed(() => {
  const tab = spaces.activeTab.value;
  if (!tab || tab.kind !== "preview") return `preview-${previewActive.value?.id ?? "idle"}`;
  return guestIdForSpaceTab(tab) ?? `preview-${tab.id}`;
});

function onPickSpaceKind(kind: SpaceKind): void {
  // Picker 不含 preview；预览 Tab 只由 threadPreview.open 自动 openOrFocus
  spaces.addTab(kind, { forceNew: true });
}

/** picker omnibox：解析后的 URL / Bing 搜索页作种子开人工 browser */
function onOpenBrowserFromPicker(url: string): void {
  const seed = url.trim();
  if (!seed) return;
  spaces.addTab("browser", { forceNew: true, initialUrl: seed });
}

// 启动预览 → 打开/聚焦 preview Tab；停预览时若当前是该 recipe 的 Tab 则关掉
watch(
  () => threadPreview.open.value,
  (isOpen) => {
    if (isOpen) {
      spaces.openOrFocus("preview", { recipeId: threadPreview.active.value?.id });
      return;
    }
    const previewIds = spaces.tabs.value
      .filter((tab) => tab.kind === "preview")
      .map((tab) => tab.id);
    for (const id of previewIds) spaces.closeTab(id);
  },
);

function onThreadResize(event: PointerEvent): void {
  if (!bodyEl.value) return;
  // full 时拖分隔条：先退出 full，从对话行全宽起缩
  prepareResizeFromFull();
  // 拖 thread 右缘：右移缩小互动列，左移放大互动列
  startRightPaneResize(event, bodyEl.value, "from-right");
}

watch(
  [bodyEl, spaces.spaceOpen],
  ([el, open]) => {
    bodyResizeObserver?.disconnect();
    bodyResizeObserver = null;
    if (!open) clearSpaceFullView();
    if (!el || !open) return;
    fitWorkspaceToBody();
    bodyResizeObserver = new ResizeObserver(() => fitWorkspaceToBody());
    bodyResizeObserver.observe(el);
  },
  { flush: "post" },
);

// 切走本会话：full 仅当次有效
watch(
  () => props.active,
  (active) => {
    if (!active) clearSpaceFullView();
  },
);

onBeforeUnmount(() => {
  bodyResizeObserver?.disconnect();
  bodyResizeObserver = null;
  clearProcessFoldState(props.agentId);
});

// 配置只在挂载时建一次：切走不销毁本组件，stream 状态留在 AISDKChat 内。
// 换 agent / 新对话靠父级 :key 整树重建。
const config = AuiConfig({
  threads: AISDKChat({
    id: props.agentId,
    messages: props.messages,
    // 默认同轮多条 assistant 会并成一个气泡。空闲同步是下一条独立 assistant，不能并进去。
    joinStrategy: "none",
    // 附件条只收图片；非图片在 Composer 插 @ATTACHMENTS 芯片并即时落盘。
    adapters: {
      attachments: createInlineImageAttachmentAdapter(),
    },
    transport: createAgentUpTransport({
      baseUrl: props.runtimeBaseUrl ?? defaultRuntimeBaseUrl(),
      token: props.token,
      userId: props.userId,
      agentId: props.agentId,
    }),
    onData(part: { type: string; data?: unknown }) {
      if (part.type === "data-agentup-approval" && isAgentUpApproval(part.data)) {
        emit("approval", part.data);
      }
      if (part.type === "data-agentup-ask-user" && isAgentUpAskUser(part.data)) {
        emit("askUser", part.data);
      }
      if (part.type === "data-agentup-shell-hang" && isAgentUpShellHang(part.data)) {
        emit("shellHang", part.data);
      }
      if (
        part.type === "data-agentup-delegation-started" &&
        isAgentUpDelegationStarted(part.data)
      ) {
        delegationApi.value.registerStarted(part.data);
        noteFleetStarted(part.data);
      }
      if (
        part.type === "data-agentup-model-unavailable" &&
        isAgentUpModelUnavailable(part.data)
      ) {
        showToast(part.data.message || t("modelUnavailable"), "error");
      }
    },
    onFinish({ messages }) {
      workspaceGeneration.value += 1;
      void threadPreview.refresh();
      emit("turn-end", lastMessagePreview(messages), messages);
      // 插话已落盘但流里没有中段 user：重拉 history（bump epoch）并入 AISDKChat
      if (steeredDuringTurn.value) {
        steeredDuringTurn.value = false;
        void props.reloadHistory?.();
      }
    },
  }),
});
</script>

<template>
  <!-- 外层 h-full：AuiProvider 无 DOM 壳，须自填 absolute inset-0 会话格 -->
  <div class="flex h-full min-h-0 min-w-0 w-full flex-col">
  <AuiProvider :config="config">
    <ThreadRunningBridge @change="streamRunning = $event" @dismiss-hitl="dismissHitl" />
    <DelegationProcessDialog
      :open="processOpen"
      :target="processTarget"
      :token="token"
      :user-id="userId"
      :runtime-base-url="resolvedRuntimeBaseUrl"
      @update:open="processOpen = $event"
      @cancelled="noteFleetCancelled"
    />
    <ChatPane :space-open="spaceOpen" :space-full-view="spaceFullView" @row="setBodyRow">
      <template #header>
        <ConversationHeader
          :workspace-open="workspaceOpen"
          :chat-settings-open="chatSettingsOpen"
          @toggle-workspace="toggleWorkspace"
          @open-chat-settings="openChatSettings"
        />
      </template>
      <template #banner>
        <DelegationOccupancyBanner
          v-if="incomingDelegations.length > 0"
          :tasks="incomingDelegations"
        />
      </template>
      <template #process>
        <OrchestrationBar
          :items="fleetItems"
          :busy-turn="busyTurn"
          :token="token"
          :user-id="userId"
          @cancelled="noteFleetCancelled"
          @stop-turn="void threadActions.stopTurn()"
        />
      </template>
      <template #body>
        <Thread />
      </template>
      <template #dock>
        <PlanDock :suppressed="Boolean(approval || askUser || shellHang)" />
        <ShellHangDock :hang="shellHang" @decide="(action) => emit('shell-hang-decide', action)" />
        <ApprovalDock
          :approval="approval"
          @decide="(allow, scope, browserEngine) => emit('decide', allow, scope, browserEngine)"
        />
        <AskUserDock :ask-user="askUser" @answer="(answer) => emit('answer', answer)" />
        <!-- 已排队消息：本地 Agent App 接入下回合中的新消息 -->
        <FollowUpQueueStrip
          v-if="agentId && token && userId"
          :token="token"
          :user-id="userId"
          :agent-id="agentId"
          :busy="streamRunning || Boolean(busyTurn)"
          :refresh-tick="followUpRefreshTick"
        />
        <!-- 停止后的队列确认：继续发送 / 清空队列 -->
        <FollowUpResumeDialog
          v-if="agentId && token && userId"
          v-model:open="resumeFollowUpsOpen"
          :count="pendingFollowUps"
          @resume="resumePendingFollowUps"
          @clear="clearPendingFollowUps"
        />
      </template>
      <template #composer>
        <Composer />
      </template>
      <!-- 对话设置：盖在对话列内，不挤掉互动 Tab -->
      <template #settings>
        <div
          v-if="chatSettingsOpen && agentId && token && userId"
          class="absolute inset-0 z-40 flex justify-end bg-black/40 min-[730px]:bg-transparent"
        >
          <button
            type="button"
            class="absolute inset-0 min-[730px]:hidden"
            :aria-label="t('chatSettingsClose')"
            @click="closeChatSettings"
          />
          <div
            class="relative z-10 h-full w-full max-w-md border-l border-rule bg-paper shadow-lg min-[730px]:max-w-sm"
          >
            <ChatSettingsPanel
              :token="token"
              :user-id="userId"
              :agent-id="agentId"
              class="h-full w-full"
              @close="closeChatSettings"
            />
          </div>
        </div>
      </template>
      <template #resize />
      <template #space>
        <InteractionSpaceShell
          v-if="spaceOpen && agentId && token && userId"
          :tabs="spaceTabs"
          :active-tab-id="spaceActiveTabId"
          :picker-open="spacePickerOpen"
          :width="rightPaneWidth"
          :full-view="spaceFullView"
          :start-resize="onThreadResize"
          @select="spaces.setActive"
          @close="onCloseSpaceTab"
          @add="spaces.openPicker"
          @toggle-full-view="toggleSpaceFullView"
          @close-space="onCollapseSpace"
          @pick="onPickSpaceKind"
          @open-browser="onOpenBrowserFromPicker"
          @overlay-click="onCollapseSpace"
        >
          <WorkspacePanel
            v-if="activeSpaceKind === 'workspace'"
            :token="token"
            :user-id="userId"
            :agent-id="agentId"
            :personal="extras.personal"
            :generation="workspaceGeneration"
            class="h-full w-full"
          />
          <EmbeddedPreviewPanel
            v-else-if="activeSpaceKind === 'preview'"
            class="h-full w-full"
            :recipe="previewActive"
            :open="previewOpen"
            :busy="previewBusy"
            :guest-id="previewGuestId"
            :active="Boolean(active) && activeSpaceKind === 'preview' && !spacePickerOpen"
            @close="previewActive ? void threadPreview.stop(previewActive) : undefined"
          />
          <GuestBrowserPanel
            v-else-if="activeSpaceKind === 'browser'"
            class="h-full w-full"
            :guest-id="activeGuestId || AGENT_GUEST_BROWSER_ID"
            :browser-scope="agentId"
            :initial-url="activeBrowserInitialUrl"
            :active="Boolean(active) && activeSpaceKind === 'browser' && !spacePickerOpen"
          />
          <RoutinesPanel
            v-else-if="activeSpaceKind === 'routines'"
            class="h-full w-full"
            :token="token"
            :user-id="userId"
            :agent-id="agentId"
          />
        </InteractionSpaceShell>
      </template>
    </ChatPane>
  </AuiProvider>
  <!-- 预览端口被其它进程占用时确认是否结束并重启 -->
  <PreviewPortConflictDialog />
  </div>
</template>
