// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";

import { desktopKey } from "../../src/app/desktop";
import { desktopPulseIsActive } from "../../src/app/desktop-pulse-interval";
import { readBannerSurface, scheduleBannerCopy } from "../../src/app/native/system-banner";
import AppNav from "../../src/app/shell/AppNav.vue";
import ScheduleProposalCard from "../../src/pages/conversation/components/chat-main/chat/thread/assistant-ui/ScheduleProposalCard.vue";
import { resolveMessageScheduleProposals } from "../../src/pages/conversation/model/message/message-schedule-proposal";
import { threadAgentIdKey } from "../../src/pages/conversation/model/thread/thread-agent-id";
import ScheduleForm from "../../src/pages/schedules/components/ScheduleForm.vue";
import {
  consumePendingScheduleDraft,
  setPendingScheduleDraft,
} from "../../src/pages/schedules/model/schedule-draft";
import {
  pruneOrphanScheduleUnread,
  readScheduleUnread,
  scheduleUnreadKey,
  totalScheduleUnread,
} from "../../src/pages/schedules/model/schedule-unread";
import { resetSessionSchedulesBucketsForTest } from "../../src/pages/schedules/model/session-schedules-cache";
import {
  buildTriggerFromPreset,
  formatScheduleModelLabel,
  formatScheduleProbeOutcomeLabel,
  formatScheduleTrigger,
  parseTriggerToPreset,
  resolveScheduleTargetDisplay,
  scheduleHasConditionTrigger,
} from "../../src/pages/schedules/model/schedule-view";
import ScheduleCreatePage from "../../src/pages/schedules/ScheduleCreatePage.vue";
import ScheduleDetailPage from "../../src/pages/schedules/ScheduleDetailPage.vue";
import SchedulesPage from "../../src/pages/schedules/SchedulesPage.vue";
import type { GroupRoom } from "../../src/shared/api/runtime/groups";
import {
  parseSchedule,
  parseScheduleProbe,
  parseTrigger,
  type ScheduleDto,
  type ScheduleProbeDto,
  type ScheduleRunDto,
} from "../../src/shared/api/runtime/schedules";
import type { AgentCard } from "../../src/shared/model/runtime/runtime";
import {
  totalAttentionBadge,
  totalUnread,
} from "../../src/pages/conversation/model/sidebar/conversation-row";
import { mountView } from "./mount-view";

const sampleAgents: AgentCard[] = [
  {
    kind: "personal",
    agentId: "personal-assistant",
    name: "私人助理",
    role: "全能助理",
    background: "",
    latestVersion: 1,
    latestDigest: "d1",
    localVersion: 1,
    recruited: true,
    hasAvatar: false,
    remark: "",
    recruitCount: 0,
    createdAt: "",
    updatedAt: "",
  },
  {
    kind: "local",
    agentId: "loc-abc12345",
    name: "日报员",
    role: "分析师",
    background: "",
    latestVersion: 1,
    latestDigest: "d2",
    localVersion: 1,
    recruited: true,
    hasAvatar: false,
    remark: "阿日",
    recruitCount: 0,
    createdAt: "",
    updatedAt: "",
  },
];

const sampleGroups: GroupRoom[] = [
  {
    id: "grp-1",
    title: "产品周会群",
    updatedAt: 100,
    members: [
      { agentId: "loc-abc12345", name: "日报员" },
      { agentId: "personal-assistant", name: "私人助理" },
    ],
    lines: [],
    linesHasMore: false,
    holderId: null,
    defaultHolderId: "loc-abc12345",
    modelMode: "unified",
    model: null,
    holderSpeaking: false,
    phase: "idle",
    taskIds: [],
    pendingDelegations: [],
    queue: [],
  },
];

const sampleSchedules: ScheduleDto[] = [
  {
    id: "sch-1",
    userId: "u1",
    title: "晨间技术早报",
    enabled: true,
    running: false,
    runCount: 3,
    files: [
      {
        path: "pipeline.mjs",
        fullPath: "/tmp/schedules/sch-1/files/pipeline.mjs",
        size: 512,
      },
    ],
    linkedSurfaces: [{ type: "agent", agentId: "loc-abc12345" }],
    prompt: "运行 node ATTACHMENTS/pipeline.mjs 并写入 ARTIFACT/digest.md",
    trigger: { kind: "cron", expr: "30 9 * * *", timezone: "Asia/Shanghai" },
    model: { mode: "inherit" },
    unattendedAckAt: "2026-11-30T00:00:00.000Z",
    nextRunAt: "2026-12-01T01:30:00.000Z",
    lastRunAt: "2026-11-30T01:30:00.000Z",
    lastRunStatus: "completed",
    createdAt: "2026-11-29T00:00:00.000Z",
    updatedAt: "2026-11-30T01:31:00.000Z",
  },
  {
    id: "sch-2",
    userId: "u1",
    title: "群周报归档",
    enabled: false,
    running: false,
    runCount: 0,
    files: [],
    linkedSurfaces: [{ type: "group", groupId: "grp-1" }],
    prompt: "整理群工作区产物",
    trigger: { kind: "interval", expr: "6h", timezone: "UTC" },
    model: { mode: "fixed", ref: { templateId: "ollama", modelId: "qwen2.5:7b" } },
    unattendedAckAt: "2026-11-30T00:00:00.000Z",
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: null,
    createdAt: "2026-11-29T01:00:00.000Z",
    updatedAt: "2026-11-29T01:00:00.000Z",
  },
];

const sampleRuns: ScheduleRunDto[] = [
  {
    id: "run-1",
    scheduleId: "sch-1",
    userId: "u1",
    status: "completed",
    triggerSource: "timer",
    summary: "## 今日要闻\n\n- 完成巡检",
    error: null,
    modelRef: { templateId: "ollama", modelId: "qwen2.5:7b" },
    artifacts: [
      { path: "digest.md", fullPath: "/tmp/runs/run-1/workspace/ARTIFACT/digest.md", size: 2048 },
    ],
    startedAt: "2026-11-30T01:30:00.000Z",
    finishedAt: "2026-11-30T01:30:18.000Z",
  },
];

const sampleConditionSchedule: ScheduleDto = {
  id: "sch-cond",
  userId: "u1",
  title: "条件巡检",
  enabled: true,
  running: false,
  runCount: 0,
  files: [],
  linkedSurfaces: [{ type: "agent", agentId: "loc-abc12345" }],
  prompt: "条件为真时跑",
  trigger: {
    kind: "condition",
    command: "python3 ATTACHMENTS/watch.py --probe",
    interval: "1m",
  },
  triggers: [
    {
      kind: "condition",
      command: "python3 ATTACHMENTS/watch.py --probe",
      interval: "1m",
    },
  ],
  model: { mode: "inherit" },
  unattendedAckAt: "2026-11-30T00:00:00.000Z",
  nextRunAt: null,
  conditionNextAt: "2026-12-01T02:00:00.000Z",
  lastRunAt: null,
  lastRunStatus: null,
  createdAt: "2026-11-29T00:00:00.000Z",
  updatedAt: "2026-11-30T01:31:00.000Z",
};

const sampleProbes: ScheduleProbeDto[] = [
  {
    id: "probe-1",
    scheduleId: "sch-cond",
    userId: "u1",
    command: "python3 ATTACHMENTS/watch.py --probe",
    interval: "1m",
    fired: false,
    outcome: "not_fired",
    exitCode: 1,
    stdout: "",
    stderr: "not yet",
    error: null,
    startedAt: "2026-12-01T01:59:00.000Z",
    finishedAt: "2026-12-01T01:59:00.050Z",
  },
  {
    id: "probe-skip",
    scheduleId: "sch-cond",
    userId: "u1",
    command: "python3 ATTACHMENTS/watch.py --probe",
    interval: "1m",
    fired: false,
    outcome: "skipped_busy",
    skipReason: "executor_running",
    exitCode: null,
    stdout: "",
    stderr: "",
    error: null,
    startedAt: "2026-12-01T01:58:00.000Z",
    finishedAt: "2026-12-01T01:58:00.000Z",
  },
];

function buildDesktopProvide(overrides?: Record<string, unknown>) {
  const api = {
    listSchedules: vi.fn(async () => sampleSchedules),
    getSchedule: vi.fn(async () => sampleSchedules[0]),
    listScheduleRuns: vi.fn(async () => sampleRuns),
    listScheduleProbes: vi.fn(async () => [] as ScheduleProbeDto[]),
    listGroups: vi.fn(async () => sampleGroups),
    providerSettings: vi.fn(async () => ({
      availableModels: [
        {
          templateId: "ollama",
          connectionId: "ollama",
          modelId: "qwen2.5:7b",
          name: "Qwen 2.5 7B",
          vendorId: "ollama",
          vendorLabel: "Ollama",
          optionLabel: "Ollama",
          label: "Ollama",
          enabled: true,
          active: true,
          custom: true,
        },
      ],
    })),
    updateSchedule: vi.fn(async (_t: string, _u: string, _id: string, patch: Record<string, unknown>) => ({
      ...sampleSchedules[0]!,
      ...patch,
    })),
    createSchedule: vi.fn(async () => sampleSchedules[0]),
    deleteSchedule: vi.fn(async () => undefined),
    runScheduleNow: vi.fn(async () => sampleRuns[0]),
    addScheduleFiles: vi.fn(async () => sampleSchedules[0]!.files),
    deleteScheduleFile: vi.fn(async () => []),
  };
  return [
    [
      desktopKey,
      {
        api,
        session: ref({ userId: "u1", token: "tok", email: "", nickname: "Morvan" }),
        conversations: ref(sampleAgents),
        pulseGroups: ref(sampleGroups),
        runningScheduleIds: ref<string[]>([]),
        schedulePulseTick: ref(0),
        blockedCount: ref(0),
        conversationAttentionCount: ref(0),
        unread: ref({}),
        setBannerSurface: vi.fn(),
        pullPulse: vi.fn(async () => undefined),
        openAgentChat: vi.fn(),
        ...overrides,
      },
    ],
  ] as const;
}

beforeEach(() => {
  resetSessionSchedulesBucketsForTest();
});

describe("schedules L0 helpers & proposal parser contracts", () => {
  it("round-trips daily, weekly, and interval presets", () => {
    const daily = parseTriggerToPreset({ kind: "cron", expr: "5 8 * * *", timezone: "UTC" });
    expect(daily.preset).toBe("daily");
    expect(daily.time).toBe("08:05");
    expect(buildTriggerFromPreset(daily)).toEqual({
      kind: "cron",
      expr: "5 8 * * *",
      timezone: "UTC",
    });

    // 单日 weekly 仍可用（旧路径）
    const weekly = parseTriggerToPreset({ kind: "cron", expr: "30 18 * * 5", timezone: "UTC" });
    expect(weekly.preset).toBe("weekly");
    expect(weekly.weekdays).toEqual(["5"]);
    expect(buildTriggerFromPreset(weekly)).toEqual({
      kind: "cron",
      expr: "30 18 * * 5",
      timezone: "UTC",
    });

    // 多选周几：列表 / 区间都能反解并 round-trip
    const multi = parseTriggerToPreset({
      kind: "cron",
      expr: "0 9 * * 1,3,5",
      timezone: "Asia/Shanghai",
    });
    expect(multi.preset).toBe("weekly");
    expect(multi.weekdays).toEqual(["1", "3", "5"]);
    expect(buildTriggerFromPreset(multi)).toEqual({
      kind: "cron",
      expr: "0 9 * * 1,3,5",
      timezone: "Asia/Shanghai",
    });

    const range = parseTriggerToPreset({ kind: "cron", expr: "15 7 * * 1-5", timezone: "UTC" });
    expect(range.preset).toBe("weekly");
    expect(range.weekdays).toEqual(["1", "2", "3", "4", "5"]);
    expect(buildTriggerFromPreset({ ...range, weekdays: ["1", "5", "0"] })).toEqual({
      kind: "cron",
      expr: "15 7 * * 1,5,0",
      timezone: "UTC",
    });
    expect(formatScheduleTrigger({ kind: "cron", expr: "0 9 * * 1,5", timezone: "UTC" })).toContain(
      "09:00",
    );

    const interval = parseTriggerToPreset({ kind: "interval", expr: "45m", timezone: "UTC" });
    expect(interval.preset).toBe("interval");
    expect(interval.intervalAmount).toBe(45);
    expect(interval.intervalUnit).toBe("m");

    expect(formatScheduleTrigger({ kind: "manual" })).toContain("手动");
  });

  it("parseTrigger/parseSchedule 认 /tasks 权威面 type:condition，避免编辑页落成 Cron", () => {
    // /tasks enrich 后 triggers 是 Task 线：{ type:'condition', command, interval }（无 kind）
    expect(
      parseTrigger({
        type: "condition",
        command: "python3 ATTACHMENTS/probe.py --probe",
        interval: "30m",
      }),
    ).toEqual({
      kind: "condition",
      command: "python3 ATTACHMENTS/probe.py --probe",
      interval: "30m",
    });
    expect(
      parseTrigger({
        type: "schedule",
        kind: "cron",
        expr: "0 9 * * *",
        timezone: "UTC",
      }),
    ).toEqual({ kind: "cron", expr: "0 9 * * *", timezone: "UTC" });

    const dto = parseSchedule({
      id: "gxzVQ2Ds",
      userId: "u1",
      title: "metool探针",
      enabled: true,
      scope: { type: "agent", agentId: "a1" },
      executionMode: "script",
      command: "python3 ATTACHMENTS/watch.py",
      prompt: "探测新帖",
      // 兼容首字段仍可能是 kind
      trigger: {
        kind: "condition",
        command: "python3 ATTACHMENTS/watch.py --probe",
        interval: "30m",
      },
      // 权威面 enrich 覆盖后的 triggers
      triggers: [
        {
          type: "condition",
          command: "python3 ATTACHMENTS/watch.py --probe",
          interval: "30m",
        },
      ],
      model: { mode: "inherit" },
      unattendedAckAt: "2026-01-01T00:00:00.000Z",
    });
    expect(dto.triggers?.[0]).toEqual({
      kind: "condition",
      command: "python3 ATTACHMENTS/watch.py --probe",
      interval: "30m",
    });
    expect(dto.trigger.kind).toBe("condition");
    expect(dto.linkedSurfaces).toEqual([{ type: "agent", agentId: "a1" }]);
    expect(dto).not.toHaveProperty("scope");
  });

  it("parses hybrid condition triggers from propose_schedule tool parts (kind + condition_command)", () => {
    // 模型常发混搭：既不是 raw {command} 也不是 flat {preset:'condition'}；勿默成 daily
    const hybrid = resolveMessageScheduleProposals(undefined, [
      {
        type: "tool-call",
        toolName: "mcp__agentup__propose_schedule",
        args: {
          action: "update",
          schedule_id: "sch-cond-hybrid",
          title: "metool反馈巡检",
          execution_mode: "script",
          command: "python3 ATTACHMENTS/watch.py",
          triggers: [
            {
              kind: "condition",
              condition_command: "python3 ATTACHMENTS/watch.py --probe",
              condition_interval: "30m",
            },
          ],
        },
        result: "Scheduled task proposal prepared (update)",
      },
    ]);
    expect(hybrid?.proposals).toHaveLength(1);
    expect(hybrid?.proposals[0]?.trigger).toEqual({
      kind: "condition",
      command: "python3 ATTACHMENTS/watch.py --probe",
      interval: "30m",
    });
    expect(hybrid?.proposals[0]?.hasExplicitTrigger).toBe(true);

    const inferredOnly = resolveMessageScheduleProposals(undefined, [
      {
        type: "tool-call",
        toolName: "mcp__agentup__propose_schedule",
        args: {
          title: "仅有探针字段",
          prompt: "就绪再跑",
          condition_command: "test -f /tmp/ready",
          condition_interval: "5m",
        },
        result: "Scheduled task proposal prepared",
      },
    ]);
    expect(inferredOnly?.proposals[0]?.trigger).toEqual({
      kind: "condition",
      command: "test -f /tmp/ready",
      interval: "5m",
    });
  });

  it("resolves schedule proposals from both Pi metadata and SDK MCP tool parts", () => {
    const fromMeta = resolveMessageScheduleProposals(
      {
        custom: {
          agentUpScheduleProposal: {
            proposals: [
              {
                id: "p1",
                title: "每日数据拉取",
                prompt: "node ATTACHMENTS/pull.mjs",
                trigger: { kind: "cron", expr: "0 9 * * *", timezone: "Asia/Shanghai" },
                files: [{ sourcePath: "WORK/pull.mjs", bundlePath: "pull.mjs", size: 64 }],
              },
            ],
          },
        },
      },
      [],
    );
    expect(fromMeta?.proposals).toHaveLength(1);
    expect(fromMeta?.proposals[0]?.files[0]?.bundlePath).toBe("pull.mjs");

    // 外部 SDK MCP 工具名回落，且错误输出不挂卡
    const fromSdkParts = resolveMessageScheduleProposals(undefined, [
      {
        type: "dynamic-tool",
        toolName: "mcp__agentup__propose_schedule",
        state: "output-available",
        input: {
          title: "失败草稿",
          prompt: "x",
          preset: "daily",
        },
        output: "Error: file does not exist",
      },
      {
        type: "dynamic-tool",
        toolName: "mcp__agentup__propose_schedule",
        state: "output-available",
        input: {
          title: "SDK 每两小时巡检",
          prompt: "执行 ATTACHMENTS/check.mjs",
          preset: "interval",
          interval_value: 2,
          interval_unit: "h",
          timezone: "UTC",
          files: ["WORK/check.mjs"],
        },
        output: "Scheduled task proposal prepared (sdk-check): SDK 每两小时巡检",
      },
    ]);
    expect(fromSdkParts?.proposals).toHaveLength(1);
    expect(fromSdkParts?.proposals[0]?.id).toBe("sdk-check");
    expect(fromSdkParts?.proposals[0]?.trigger).toEqual({
      kind: "interval",
      expr: "2h",
      timezone: "UTC",
    });
    expect(fromSdkParts?.proposals[0]?.files[0]?.bundlePath).toBe("check.mjs");

    // 工具成功摘要里的展示引号不得进确认卡 expr（否则点确认才报 Cron 数值越界："0）
    const fromQuotedTriggerBrief = resolveMessageScheduleProposals(undefined, [
      {
        type: "dynamic-tool",
        toolName: "mcp__agentup__propose_task",
        state: "output-available",
        input: {
          title: "每天七点签到",
          execution_mode: "script",
          command: "python job.py",
          preset: "cron",
          cron_expr: "0 7 * * *",
          timezone: "Asia/Shanghai",
        },
        output: [
          "Task proposal prepared (wb-sign): 每天七点签到",
          "mode: script",
          'trigger: cron "0 7 * * *" (Asia/Shanghai)',
          "command: python job.py",
        ].join("\n"),
      },
    ]);
    expect(fromQuotedTriggerBrief?.proposals).toHaveLength(1);
    expect(fromQuotedTriggerBrief?.proposals[0]?.trigger).toEqual({
      kind: "cron",
      expr: "0 7 * * *",
      timezone: "Asia/Shanghai",
    });
  });

  it("supports schedule banner deep links and active pulse detection", () => {
    expect(readBannerSurface({ kind: "schedule", id: "sch-1" })).toEqual({
      kind: "schedule",
      id: "sch-1",
    });
    const copy = scheduleBannerCopy({
      scheduleTitle: "晨间技术早报",
      status: "completed",
      summary: "已产出 3 条摘要",
    });
    expect(copy.title).toBe("晨间技术早报");
    expect(copy.body).toContain("已产出 3 条摘要");
    expect(
      scheduleBannerCopy({
        scheduleTitle: "晨间技术早报",
        status: "failed",
        outcome: "attention",
        error: "脚本退出码 2",
      }).body,
    ).toContain("看一眼");

    expect(
      desktopPulseIsActive({
        busyAgentIds: [],
        approvals: [],
        askUsers: [],
        shellHangs: [],
        runningDelegations: [],
        runningJobs: [],
        unseenDelegations: [],
        unseenJobs: [],
        runningScheduleIds: ["sch-1"],
        groups: [],
      }),
    ).toBe(true);
  });

  it("resolves agent remark and group executor labels cleanly", () => {
    expect(resolveScheduleTargetDisplay(sampleSchedules[0]!, sampleAgents, sampleGroups).label).toBe("阿日");
    expect(resolveScheduleTargetDisplay(sampleSchedules[1]!, sampleAgents, sampleGroups).label).toContain(
      "产品周会群",
    );
  });
});

describe("schedules Vue component mount checks (full & sparse)", () => {
  it("mounts AppNav with schedules entry", () => {
    const host = mountView(AppNav, {
      provide: buildDesktopProvide({ beginBrowserLogin: vi.fn() }),
    });
    expect(host.querySelector("[aria-label='任务']")).not.toBeNull();
    // 手机远程入口在设置上方；设置链仍在
    expect(host.querySelector("[data-testid='nav-remote-trigger']")).not.toBeNull();
    expect(host.querySelector("[aria-label='设置']")).not.toBeNull();
  });

  it("mounts SchedulesPage with compact list cards", async () => {
    const fullHost = mountView(SchedulesPage, { provide: buildDesktopProvide() });
    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();
    expect(fullHost.textContent).toContain("晨间技术早报");
    expect(fullHost.textContent).toContain("群周报归档");
    // 列表卡只留标题 / 归属 / 下次运行 / 状态，不堆次数·模型·依赖文件
    expect(fullHost.textContent).not.toContain("已执行 3 次");
    expect(fullHost.textContent).not.toContain("1 个依赖文件");
    expect(fullHost.querySelector("[data-testid='schedule-row-run-count']")).toBeNull();
    expect(fullHost.querySelector("[data-testid='schedule-row-model']")).toBeNull();
    expect(fullHost.querySelector("[data-testid='schedule-row-menu-sch-1']")).not.toBeNull();
  });

  it("mounts SchedulesPage with empty state", async () => {
    const emptyProvide = buildDesktopProvide({
      api: {
        listSchedules: vi.fn(async () => []),
        listGroups: vi.fn(async () => []),
      },
      conversations: ref([]),
      pulseGroups: ref([]),
    });
    const emptyHost = mountView(SchedulesPage, { provide: emptyProvide });
    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();
    expect(emptyHost.querySelector("[data-testid='schedules-empty-state']")).not.toBeNull();
  });

  it("mounts ScheduleForm with optional dependency files and gates submit on unattendedAck", async () => {
    let latestCanSubmit = false;
    setPendingScheduleDraft({
      title: "预填管道任务",
      prompt: "运行 node ATTACHMENTS/pipeline.mjs",
      trigger: { kind: "cron", expr: "0 9 * * *", timezone: "Asia/Shanghai" },
      workspaceFiles: [{ sourcePath: "WORK/pipeline.mjs", targetPath: "pipeline.mjs" }],
    });
    const draft = consumePendingScheduleDraft();
    const host = mountView(ScheduleForm, {
      props: {
        formId: "f1",
        draft,
        agents: sampleAgents,
        groups: sampleGroups,
        enabledModels: [],
        "onUpdate:canSubmit": (v: boolean) => {
          latestCanSubmit = v;
        },
      },
    });
    await nextTick();
    // 编辑页 pipeline：触发 → 执行 → 归属导航 + 各阶锚点
    expect(host.querySelector("[data-testid='schedule-form-pipeline']")).not.toBeNull();
    expect(host.querySelector("[data-testid='schedule-pipeline-nav-trigger']")).not.toBeNull();
    expect(host.querySelector("[data-pipeline-stage='scope']")).not.toBeNull();
    // 依赖文件归入执行阶，且不标红星
    expect(host.querySelector("[data-testid='schedule-files-section']")).not.toBeNull();
    expect(host.querySelector("[data-testid='schedule-workspace-file-pipeline.mjs']")).not.toBeNull();
    expect(latestCanSubmit).toBe(false);

    const ackCheckbox = host.querySelector<HTMLInputElement>("#schedule-unattended-ack")!;
    ackCheckbox.checked = true;
    ackCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    expect(latestCanSubmit).toBe(true);

    // weekly 多选芯片：切换到每周后可勾选多天，至少保留一天
    const weeklyTab = Array.from(host.querySelectorAll("button")).find((btn) =>
      /每周定时|Weekly/i.test(btn.textContent ?? ""),
    );
    expect(weeklyTab).toBeTruthy();
    weeklyTab!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    const multi = host.querySelector("[data-testid='schedule-weekday-multi']");
    expect(multi).not.toBeNull();
    const dayButtons = Array.from(multi!.querySelectorAll("button"));
    expect(dayButtons.length).toBe(7);
    const pressedBefore = dayButtons.filter((b) => b.getAttribute("aria-pressed") === "true");
    expect(pressedBefore.length).toBeGreaterThanOrEqual(1);
    const unpressed = dayButtons.find((b) => b.getAttribute("aria-pressed") !== "true");
    unpressed?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    const pressedAfter = dayButtons.filter((b) => b.getAttribute("aria-pressed") === "true");
    expect(pressedAfter.length).toBe(pressedBefore.length + 1);
  });

  it("mounts ScheduleProposalCard (default checked, expandable prompt, persistent created/updated/deleted states)", async () => {
    let storedSchedules: ScheduleDto[] = [];
    const createScheduleSpy = vi.fn(async (_t: string, _u: string, input: Record<string, unknown>) => {
      const created: ScheduleDto = {
        ...sampleSchedules[0]!,
        id: "sch-created",
        title: String(input.title),
        appliedProposalKeys: input.proposalKey ? [String(input.proposalKey)] : [],
      };
      storedSchedules = [created];
      return created;
    });
    const updateScheduleSpy = vi.fn(async (_t: string, _u: string, id: string, patch: Record<string, unknown>) => {
      const updated: ScheduleDto = {
        ...storedSchedules[0]!,
        id,
        title: String(patch.title ?? storedSchedules[0]!.title),
        appliedProposalKeys: [
          ...(storedSchedules[0]?.appliedProposalKeys ?? []),
          ...(patch.proposalKey ? [String(patch.proposalKey)] : []),
        ],
      };
      storedSchedules = [updated];
      return updated;
    });
    const deleteScheduleSpy = vi.fn(async () => {
      storedSchedules = [];
    });
    const provideEntries = [
      ...buildDesktopProvide({
        api: {
          listSchedules: vi.fn(async () => storedSchedules),
          createSchedule: createScheduleSpy,
          updateSchedule: updateScheduleSpy,
          deleteSchedule: deleteScheduleSpy,
        },
      }),
      [threadAgentIdKey, "loc-abc12345"] as const,
    ];
    const multiLinePrompt = [
      "每日执行 GitHub Trending 热榜抓取。",
      "请按以下步骤操作：",
      "1. 运行 ATTACHMENTS/pipeline.mjs 拉取最新榜单数据",
      "2. 汇总前十项目亮点写入 ARTIFACT/report.md",
    ].join("\n");
    const proposalPayload = {
      proposals: [
        {
          id: "prop-1",
          action: "create" as const,
          title: "每日数据管道",
          prompt: multiLinePrompt,
          trigger: { kind: "cron" as const, expr: "0 9 * * *", timezone: "Asia/Shanghai" },
          files: [{ sourcePath: "WORK/pipeline.mjs", bundlePath: "pipeline.mjs" }],
        },
      ],
    };
    const host = mountView(ScheduleProposalCard, {
      props: {
        messageId: "msg-1",
        proposal: proposalPayload,
      },
      provide: provideEntries,
    });
    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();
    expect(host.textContent).toContain("每日数据管道");
    // 默认收起：命令 / 文件都进详情，顶栏不堆
    expect(host.querySelector("[data-testid='schedule-proposal-file-chip']")).toBeNull();
    expect(host.querySelector("[data-testid='schedule-proposal-command']")).toBeNull();

    // 默认勾选无人值守，确认按钮直接可用
    const ack = host.querySelector<HTMLInputElement>("[data-testid='schedule-proposal-ack']")!;
    const confirmBtn = host.querySelector<HTMLButtonElement>("[data-testid='schedule-proposal-confirm-button']")!;
    expect(ack.checked).toBe(true);
    expect(confirmBtn.disabled).toBe(false);

    // 展开详情后可见 Prompt 与文件路径
    const toggleBtn = host.querySelector<HTMLButtonElement>(
      "[data-testid='schedule-proposal-toggle-details']",
    )!;
    toggleBtn.click();
    await nextTick();
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector("[data-testid='schedule-proposal-prompt']")).not.toBeNull();
    expect(host.querySelector("[data-testid='schedule-proposal-file-chip']")?.textContent).toContain(
      "home/pipeline.mjs",
    );

    confirmBtn.click();
    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();
    expect(createScheduleSpy).toHaveBeenCalledWith(
      "tok",
      "u1",
      expect.objectContaining({
        title: "每日数据管道",
        unattendedAck: true,
        proposalKey: "msg-1:prop-1",
        workspaceFiles: [{ sourcePath: "WORK/pipeline.mjs", targetPath: "pipeline.mjs" }],
      }),
      expect.any(String),
    );
    expect(host.querySelector("[data-testid='schedule-proposal-status-created']")).not.toBeNull();

    // 模拟切页后重新挂载卡片：仍持久显示「已创建任务」
    resetSessionSchedulesBucketsForTest();
    const remountedHost = mountView(ScheduleProposalCard, {
      props: {
        messageId: "msg-1",
        proposal: proposalPayload,
      },
      provide: provideEntries,
    });
    await nextTick();
    await new Promise((r) => setTimeout(r, 15));
    await nextTick();
    expect(remountedHost.querySelector("[data-testid='schedule-proposal-status-created']")).not.toBeNull();
    expect(remountedHost.querySelector("[data-testid='schedule-proposal-confirm-button']")).toBeNull();

    // 对话内编辑提议卡（action: 'update'）：确认后持久显示「已更新任务」
    const updateHost = mountView(ScheduleProposalCard, {
      props: {
        messageId: "msg-2",
        proposal: {
          proposals: [
            {
              id: "prop-upd",
              action: "update",
              scheduleId: "sch-created",
              title: "每日数据管道（早 8 点）",
              prompt: multiLinePrompt,
              enabled: false,
              trigger: { kind: "cron", expr: "0 8 * * *", timezone: "Asia/Shanghai" },
              files: [{ sourcePath: "WORK/pipeline.mjs", bundlePath: "pipeline.mjs" }],
            },
          ],
        },
      },
      provide: provideEntries,
    });
    await nextTick();
    await new Promise((r) => setTimeout(r, 15));
    await nextTick();
    const updBtn = updateHost.querySelector<HTMLButtonElement>("[data-testid='schedule-proposal-confirm-button']")!;
    expect(updBtn.textContent).toContain("确认更新");
    const updateTitle = updateHost.querySelector<HTMLInputElement>(
      "[data-testid='schedule-proposal-update-title']",
    )!;
    const updateTime = updateHost.querySelector<HTMLInputElement>(
      "[data-testid='schedule-proposal-update-time']",
    )!;
    // 命令 / 说明在详情里；展开后再改
    updateHost
      .querySelector<HTMLButtonElement>("[data-testid='schedule-proposal-toggle-details']")!
      .click();
    await nextTick();
    const updatePrompt = updateHost.querySelector<HTMLTextAreaElement>(
      "[data-testid='schedule-proposal-update-prompt']",
    )!;
    updateTitle.value = "每日数据管道（早 7 点）";
    updateTitle.dispatchEvent(new Event("input", { bubbles: true }));
    updateTime.value = "07:30";
    updateTime.dispatchEvent(new Event("input", { bubbles: true }));
    updatePrompt.value = "改过一次后直接更新";
    updatePrompt.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    updBtn.click();
    await nextTick();
    await new Promise((r) => setTimeout(r, 15));
    await nextTick();
    expect(updateScheduleSpy).toHaveBeenCalled();
    expect(updateScheduleSpy).toHaveBeenCalledWith(
      "tok",
      "u1",
      "sch-created",
      expect.objectContaining({
        title: "每日数据管道（早 7 点）",
        prompt: "改过一次后直接更新",
        trigger: expect.objectContaining({ expr: "30 7 * * *" }),
      }),
      expect.any(String),
    );
    expect(updateHost.querySelector("[data-testid='schedule-proposal-status-updated']")).not.toBeNull();

    // 对话内删除提议卡（action: 'delete'）：确认后持久显示「已删除任务」
    const deleteHost = mountView(ScheduleProposalCard, {
      props: {
        messageId: "msg-3",
        proposal: {
          proposals: [
            {
              id: "prop-del",
              action: "delete",
              scheduleId: "sch-created",
              title: "每日数据管道（早 8 点）",
              prompt: multiLinePrompt,
              trigger: { kind: "cron", expr: "0 8 * * *", timezone: "Asia/Shanghai" },
              files: [],
            },
          ],
        },
      },
      provide: provideEntries,
    });
    await nextTick();
    await new Promise((r) => setTimeout(r, 15));
    await nextTick();
    const delBtn = deleteHost.querySelector<HTMLButtonElement>("[data-testid='schedule-proposal-delete-button']")!;
    expect(delBtn).not.toBeNull();
    delBtn.click();
    await nextTick();
    await new Promise((r) => setTimeout(r, 15));
    await nextTick();
    expect(deleteScheduleSpy).toHaveBeenCalledWith("tok", "u1", "sch-created", expect.any(String));
    expect(deleteHost.querySelector("[data-testid='schedule-proposal-status-deleted']")).not.toBeNull();

    // 空提议挂载不报错
    const emptyHost = mountView(ScheduleProposalCard, {
      props: { proposal: { proposals: [] } },
      provide: provideEntries,
    });
    expect(emptyHost.querySelector("[data-testid='schedule-proposal-card']")).toBeNull();
  });

  it("mounts ScheduleCreatePage with create-and-test action", async () => {
    const pageHost = mountView(ScheduleCreatePage, { provide: buildDesktopProvide() });
    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();
    expect(pageHost.querySelector("[data-testid='schedule-create-test-button']")).not.toBeNull();
  });

  it("mounts ScheduleDetailPage with compact flow overview, runs, and artifacts", async () => {
    const fullHost = mountView(ScheduleDetailPage, {
      props: { scheduleId: "sch-1" },
      provide: buildDesktopProvide(),
    });
    await nextTick();
    await new Promise((r) => setTimeout(r, 20));
    await nextTick();
    expect(fullHost.textContent).toContain("晨间技术早报");
    // 上半区只留类型流，不堆 prompt / 依赖文件详情
    expect(fullHost.querySelector("[data-testid='schedule-detail-flow']")).not.toBeNull();
    expect(fullHost.querySelector("[data-testid='schedule-flow-trigger']")).not.toBeNull();
    expect(fullHost.querySelector("[data-testid='schedule-flow-executor']")).not.toBeNull();
    expect(fullHost.querySelector("[data-testid='schedule-detail-files']")).toBeNull();
    expect(fullHost.textContent).toContain("digest.md");
    // 无条件触发器：不出现探针分段
    expect(fullHost.querySelector("[data-testid='schedule-log-section-tabs']")).toBeNull();
  });

  it("shows condition probe log section with outcomes on ScheduleDetailPage", async () => {
    expect(scheduleHasConditionTrigger(sampleConditionSchedule)).toBe(true);
    expect(formatScheduleProbeOutcomeLabel("skipped_busy")).toContain("正忙");
    expect(parseScheduleProbe({
      id: "legacy",
      scheduleId: "sch-cond",
      userId: "u1",
      command: "false",
      interval: "1m",
      fired: false,
      exitCode: 1,
      stdout: "",
      stderr: "",
      error: null,
      startedAt: "2026-12-01T00:00:00.000Z",
      finishedAt: "2026-12-01T00:00:00.000Z",
    }).outcome).toBe("not_fired");

    const host = mountView(ScheduleDetailPage, {
      props: { scheduleId: "sch-cond" },
      provide: buildDesktopProvide({
        api: {
          listSchedules: vi.fn(async () => [sampleConditionSchedule]),
          getSchedule: vi.fn(async () => sampleConditionSchedule),
          listScheduleRuns: vi.fn(async () => []),
          listScheduleProbes: vi.fn(async () => sampleProbes),
          listGroups: vi.fn(async () => sampleGroups),
          providerSettings: vi.fn(async () => ({ availableModels: [] })),
          updateSchedule: vi.fn(async () => sampleConditionSchedule),
          createSchedule: vi.fn(async () => sampleConditionSchedule),
          deleteSchedule: vi.fn(async () => undefined),
          runScheduleNow: vi.fn(async () => sampleRuns[0]),
        },
      }),
    });
    await nextTick();
    await new Promise((r) => setTimeout(r, 30));
    await nextTick();

    expect(host.textContent).toContain("条件巡检");
    const tabs = host.querySelector("[data-testid='schedule-log-section-tabs']");
    expect(tabs).not.toBeNull();
    const probesTab = host.querySelector<HTMLButtonElement>(
      "[data-testid='schedule-log-section-probes']",
    );
    expect(probesTab).not.toBeNull();
    probesTab!.click();
    await nextTick();
    expect(host.querySelector("[data-testid='schedule-probe-item-probe-1']")).not.toBeNull();
    expect(host.querySelector("[data-testid='schedule-probe-detail']")).not.toBeNull();
    expect(host.textContent).toContain("条件未满足");
    // 点「正忙，本次跳过」条目
    const skipItem = host.querySelector<HTMLButtonElement>(
      "[data-testid='schedule-probe-item-probe-skip']",
    );
    expect(skipItem).not.toBeNull();
    skipItem!.click();
    await nextTick();
    expect(host.textContent).toContain("正忙，本次跳过");
    expect(host.textContent).toContain("任务正在运行");
  });

  it("mounts ScheduleDetailPage with missing/empty data", async () => {
    const sparseHost = mountView(ScheduleDetailPage, { provide: buildDesktopProvide() });
    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();
    expect(sparseHost.textContent).toBeTruthy();
  });

  it("exposes condition probe plugin on ScheduleForm and formats condition triggers", async () => {
    // 摘要只含间隔，不含探针命令（长命令会把提议卡顶栏撑爆叠字）
    const conditionLabel = formatScheduleTrigger({
      kind: "condition",
      command: "python3 ATTACHMENTS/metool_feedback_watch.py --state \"$HOME/.local/state/seen.json\" --probe",
      interval: "5m",
    });
    expect(conditionLabel).toContain("5m");
    expect(conditionLabel).not.toContain("python3");
    expect(conditionLabel).not.toContain("ATTACHMENTS");

    const host = mountView(ScheduleForm, {
      props: {
        formId: "sched-condition-form",
        agents: sampleAgents,
        groups: sampleGroups,
        enabledModels: [],
      },
      provide: buildDesktopProvide(),
    });
    await nextTick();
    // 新增区只三种大类；条件在底部加，Cron 在时间卡频率里改。
    const addRail = host.querySelector("[data-testid='schedule-add-trigger']");
    expect(addRail).not.toBeNull();
    expect(addRail!.textContent).toMatch(/添加另一条启动规则|Add another start rule/);
    expect(host.querySelector("[data-testid='schedule-add-trigger-time']")).not.toBeNull();
    expect(host.querySelector("[data-testid='schedule-add-trigger-condition']")).not.toBeNull();
    expect(host.querySelector("[data-testid='schedule-add-trigger-manual']")).not.toBeNull();
    expect(host.querySelector("[data-testid='schedule-add-trigger-cron']")).toBeNull();

    host.querySelector<HTMLButtonElement>("[data-testid='schedule-add-trigger-time']")!.click();
    await nextTick();
    expect(host.querySelectorAll("[data-testid^='schedule-trigger-chip-']").length).toBeGreaterThanOrEqual(1);

    // 编辑中的时间卡可把本条改成 Cron，但仍不会从编辑区「加条件」
    expect(host.querySelector("[data-testid='schedule-trigger-mode-cron']")).not.toBeNull();
    expect(host.querySelector("[data-testid='schedule-trigger-mode-condition']")).toBeNull();

    host.querySelector<HTMLButtonElement>("[data-testid='schedule-add-trigger-condition']")!.click();
    await nextTick();
    expect(host.querySelector("[data-testid='schedule-condition-trigger']")).not.toBeNull();
  });

  it("keeps Cron as an in-card frequency option, separate from the add menu", async () => {
    const host = mountView(ScheduleForm, {
      props: {
        formId: "sched-unified-cron",
        agents: sampleAgents,
        groups: sampleGroups,
        enabledModels: [],
      },
      provide: buildDesktopProvide(),
    });
    await nextTick();
    // 编辑卡频率含 Cron；底部新增只三种大类。
    const primary = host.querySelector("[data-testid='schedule-trigger-primary']");
    expect(primary).not.toBeNull();
    expect(primary!.textContent).toContain("原始 Cron");
    expect(primary!.textContent).toMatch(/正在改这一条|Editing this rule/);
    expect(primary!.textContent).not.toContain("仅手动运行");
    expect(primary!.textContent).not.toContain("高级设置");
    const addRail = host.querySelector("[data-testid='schedule-add-trigger']");
    expect(addRail!.textContent).toMatch(/按时间启动|Start on a schedule/);
    expect(addRail!.textContent).toMatch(/按条件启动|condition/i);
    expect(addRail!.textContent).toContain("仅手动运行");
    expect(addRail!.textContent).not.toContain("原始 Cron");
  });

  it("renders collapsed trigger peers as same-family cards with summary; clicking expands editor", async () => {
    const host = mountView(ScheduleForm, {
      props: {
        formId: "sched-trigger-accordion",
        mode: "create",
        agents: sampleAgents,
        groups: sampleGroups,
        enabledModels: [],
      },
      provide: buildDesktopProvide(),
    });
    await nextTick();

    // 默认一张展开；从底部新增第二张定时，原卡应收起成摘要行
    host.querySelector<HTMLButtonElement>("[data-testid='schedule-add-trigger-time']")!.click();
    await nextTick();

    const collapsed = [
      ...host.querySelectorAll<HTMLButtonElement>("[data-testid^='schedule-trigger-chip-']"),
    ];
    expect(collapsed.length).toBeGreaterThanOrEqual(1);
    // 收起卡：有摘要；「点击编辑」只留在 aria，界面不再堆附属文案
    expect(collapsed[0]!.getAttribute("aria-label") ?? "").toMatch(/点击编辑|Click to edit/);
    expect(collapsed[0]!.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("[data-testid='schedule-trigger-primary']")).not.toBeNull();

    collapsed[0]!.click();
    await nextTick();
    // 点收起卡后：该卡展开，编辑主卡仍在（切换焦点）
    expect(host.querySelector("[data-testid='schedule-trigger-primary']")).not.toBeNull();
    expect(
      host.querySelectorAll("[data-testid^='schedule-trigger-chip-']").length,
    ).toBeGreaterThanOrEqual(1);
  });

  it("hides timezone UI but still submits trigger.timezone; script command is textarea; busy uses disabled field chrome", async () => {
    // 1. 编辑预填带时区：表单不展示「时区」/ IANA，提交仍写入 trigger.timezone
    const submitted: unknown[] = [];
    const formHost = mountView(ScheduleForm, {
      props: {
        formId: "sched-form-ux",
        mode: "edit",
        agents: sampleAgents,
        groups: sampleGroups,
        enabledModels: [],
        initial: {
          ...sampleSchedules[0]!,
          title: "时区隐藏编辑",
          trigger: { kind: "cron", expr: "26 0 * * *", timezone: "Asia/Shanghai" },
        },
        onSubmit: (payload: unknown) => submitted.push(payload),
      },
    });
    await nextTick();
    expect(formHost.textContent ?? "").not.toContain("时区");
    expect(formHost.textContent ?? "").not.toContain("Timezone");
    expect(formHost.textContent ?? "").not.toContain("Asia/Shanghai");

    const titleInput = formHost.querySelector<HTMLInputElement>("#schedule-title-input")!;
    titleInput.value = "时区隐藏编辑-保存";
    titleInput.dispatchEvent(new Event("input"));
    await nextTick();
    formHost.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await nextTick();
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      title: "时区隐藏编辑-保存",
      trigger: expect.objectContaining({ timezone: "Asia/Shanghai" }),
    });

    // 2. 纯脚本：命令控件必须是多行 textarea（单行 input 会红）
    const scriptHost = mountView(ScheduleForm, {
      props: {
        formId: "sched-form-script-ux",
        mode: "create",
        agents: sampleAgents,
        groups: sampleGroups,
        enabledModels: [],
      },
    });
    await nextTick();
    scriptHost.querySelector<HTMLButtonElement>("[data-testid='schedule-mode-script']")!.click();
    await nextTick();
    const cmd = scriptHost.querySelector("[data-testid='schedule-command-input']");
    expect(cmd).not.toBeNull();
    expect(cmd!.tagName).toBe("TEXTAREA");

    // 3. busy：标题框禁用且走灰底禁用面（非仅 opacity）
    const busyHost = mountView(ScheduleForm, {
      props: {
        formId: "sched-form-busy-ux",
        mode: "create",
        busy: true,
        agents: sampleAgents,
        groups: sampleGroups,
        enabledModels: [],
      },
    });
    await nextTick();
    const busyTitle = busyHost.querySelector<HTMLInputElement>("#schedule-title-input")!;
    expect(busyTitle.disabled).toBe(true);
    expect(busyTitle.className).toContain("disabled:cursor-not-allowed");
    expect(busyTitle.className).toContain("disabled:bg-muted");
  });

  it("shows Approval-style run split button for model tasks and hides thread menu for script tasks", async () => {
    // 模型型：主按钮 + 下拉（含进会话）
    const modelHost = mountView(ScheduleDetailPage, {
      props: { scheduleId: "sch-1" },
      provide: buildDesktopProvide(),
    });
    await nextTick();
    await new Promise((r) => setTimeout(r, 20));
    await nextTick();
    expect(modelHost.querySelector("[data-testid='schedule-run-now-button']")).not.toBeNull();
    expect(modelHost.querySelector("[data-testid='schedule-run-now-menu']")).not.toBeNull();

    // 代码型：仅独立运行，无进会话下拉
    const scriptSchedule: ScheduleDto = {
      ...sampleSchedules[0]!,
      id: "sch-script",
      executionMode: "script",
      command: "echo ok",
      prompt: "",
    };
    const scriptHost = mountView(ScheduleDetailPage, {
      props: { scheduleId: "sch-script" },
      provide: buildDesktopProvide({
        api: {
          listSchedules: vi.fn(async () => [scriptSchedule]),
          getSchedule: vi.fn(async () => scriptSchedule),
          listScheduleRuns: vi.fn(async () => []),
          listGroups: vi.fn(async () => sampleGroups),
          providerSettings: vi.fn(async () => ({ availableModels: [] })),
          updateSchedule: vi.fn(async () => scriptSchedule),
          createSchedule: vi.fn(async () => scriptSchedule),
          deleteSchedule: vi.fn(async () => undefined),
          runScheduleNow: vi.fn(async () => sampleRuns[0]),
          addScheduleFiles: vi.fn(async () => []),
          deleteScheduleFile: vi.fn(async () => []),
        },
      }),
    });
    await nextTick();
    await new Promise((r) => setTimeout(r, 20));
    await nextTick();
    expect(scriptHost.querySelector("[data-testid='schedule-run-now-button']")).not.toBeNull();
    expect(scriptHost.querySelector("[data-testid='schedule-run-now-menu']")).toBeNull();
  });

  it("ScheduleProposalCard 条件探针：顶栏只显示间隔摘要，命令进独立代码块不叠字", async () => {
    resetSessionSchedulesBucketsForTest();
    const provideEntries = buildDesktopProvide();
    const desktopCtx = provideEntries[0]![1] as { api: Record<string, unknown> };
    desktopCtx.api.listSchedules = vi.fn(async () => []);

    const longProbe =
      'python3 ATTACHMENTS/metool_feedback_watch.py --state "$HOME/.local/state/metool_feedback/seen.json" --probe';
    const host = mountView(ScheduleProposalCard, {
      props: {
        messageId: "msg-condition-1",
        proposal: {
          proposals: [
            {
              id: "p-cond-1",
              action: "update",
              scheduleId: "sch-cond-1",
              title: "metool反馈巡检",
              executionMode: "script",
              command:
                'python3 ATTACHMENTS/metool_feedback_watch.py --state "$HOME/.local/state/metool_feedback/seen.json"',
              prompt: "每 30 分钟静默探测是否有新帖",
              trigger: {
                kind: "condition",
                interval: "30m",
                command: longProbe,
              },
              files: [
                {
                  sourcePath: "WORK/metool_feedback_watch.py",
                  bundlePath: "metool_feedback_watch.py",
                  size: 128,
                },
              ],
            },
          ],
        },
      },
      provide: [...provideEntries, [threadAgentIdKey, "personal-assistant"]],
    });
    await nextTick();
    await new Promise((r) => setTimeout(r, 15));
    await nextTick();

    const triggerEl = host.querySelector("[data-testid='schedule-proposal-trigger']");
    expect(triggerEl?.textContent).toContain("30m");
    expect(triggerEl?.textContent).not.toContain("python3");
    // 默认收起：命令 / 探针不进顶栏；展开详情后才见
    expect(host.querySelector("[data-testid='schedule-proposal-condition-command']")).toBeNull();
    host
      .querySelector<HTMLButtonElement>("[data-testid='schedule-proposal-toggle-details']")!
      .click();
    await nextTick();
    expect(
      host.querySelector("[data-testid='schedule-proposal-condition-command']")?.textContent,
    ).toContain("metool_feedback_watch.py");
    // 目标任务未加载到本会话时属 target_gone：展开后仍用只读 command 块
    expect(host.querySelector("[data-testid='schedule-proposal-command']")?.textContent).toContain(
      "metool_feedback_watch.py",
    );
    expect(host.querySelector("[data-testid='schedule-proposal-file-chip']")).not.toBeNull();
  });

  it("supports script executionMode across model label, proposal parser, ScheduleProposalCard, and ScheduleForm toggle while keeping agent mode intact", async () => {
    // 1. 列表模型摘要：script 模式显示免模型，agent 旧模式保持不变
    expect(formatScheduleModelLabel({ mode: "inherit" }, "agent")).toContain("跟随会话");
    expect(formatScheduleModelLabel({ mode: "inherit" }, "script")).toContain("脚本直跑");

    // 2. 消息提议解析：无 prompt 的 script 提议（metadata + SDK MCP tool-call）
    const fromParts = resolveMessageScheduleProposals(undefined, [
      {
        type: "tool-call",
        toolName: "mcp__agentup__propose_schedule",
        args: {
          title: "每小时拉取监控指标",
          execution_mode: "script",
          command: "python3 ATTACHMENTS/metrics.py",
          preset: "interval",
          interval_value: 1,
          interval_unit: "h",
          timezone: "UTC",
          files: ["WORK/metrics.py"],
        },
        result: [
          "Scheduled task proposal prepared (hourly-metrics): 每小时拉取监控指标",
          "mode: script",
          "trigger: interval 1h (UTC)",
          "command: python3 ATTACHMENTS/metrics.py",
        ].join("\n"),
      },
    ]);
    expect(fromParts?.proposals).toHaveLength(1);
    expect(fromParts?.proposals[0]).toMatchObject({
      title: "每小时拉取监控指标",
      executionMode: "script",
      command: "python3 ATTACHMENTS/metrics.py",
      prompt: "",
    });

    // 3. ScheduleProposalCard 展示脚本直跑标签 + command 代码块并提交 executionMode/command
    resetSessionSchedulesBucketsForTest();
    const createSpy = vi.fn(async (_t: string, _u: string, body: Record<string, unknown>) => ({
      ...sampleSchedules[0]!,
      id: "sch-script-1",
      title: String(body.title ?? ""),
      executionMode: "script" as const,
      command: String(body.command ?? ""),
      appliedProposalKeys: body.proposalKey ? [String(body.proposalKey)] : [],
    }));
    const provideEntries = buildDesktopProvide();
    const desktopCtx = provideEntries[0]![1] as { api: Record<string, unknown> };
    desktopCtx.api.createSchedule = createSpy;
    desktopCtx.api.listSchedules = vi.fn(async () => []);

    const cardHost = mountView(ScheduleProposalCard, {
      props: {
        messageId: "msg-script-1",
        proposal: fromParts!,
      },
      provide: [...provideEntries, [threadAgentIdKey, "personal-assistant"]],
    });
    await nextTick();
    await new Promise((r) => setTimeout(r, 15));
    await nextTick();
    expect(cardHost.querySelector("[data-testid='schedule-proposal-script-badge']")).not.toBeNull();
    cardHost
      .querySelector<HTMLButtonElement>("[data-testid='schedule-proposal-toggle-details']")!
      .click();
    await nextTick();
    expect(cardHost.querySelector("[data-testid='schedule-proposal-command']")?.textContent).toContain(
      "python3 ATTACHMENTS/metrics.py",
    );
    cardHost.querySelector<HTMLButtonElement>("[data-testid='schedule-proposal-confirm-button']")!.click();
    await nextTick();
    await new Promise((r) => setTimeout(r, 15));
    await nextTick();
    expect(createSpy).toHaveBeenCalledWith(
      "tok",
      "u1",
      expect.objectContaining({
        title: "每小时拉取监控指标",
        executionMode: "script",
        command: "python3 ATTACHMENTS/metrics.py",
      }),
      expect.any(String),
    );

    // 4. ScheduleForm 默认 agent 模式（展示模型卡），切换到 script 模式后隐藏模型卡并以 command 作为必填
    const submitted: unknown[] = [];
    const formHost = mountView(ScheduleForm, {
      props: {
        formId: "script-form-test",
        mode: "create",
        agents: sampleAgents,
        groups: sampleGroups,
        enabledModels: [],
        onSubmit: (payload: unknown) => submitted.push(payload),
      },
    });
    await nextTick();
    expect(formHost.querySelector("[data-testid='schedule-model-section']")).not.toBeNull();
    expect(formHost.querySelector("[data-testid='schedule-command-input']")).toBeNull();

    formHost.querySelector<HTMLButtonElement>("[data-testid='schedule-mode-script']")!.click();
    await nextTick();
    expect(formHost.querySelector("[data-testid='schedule-model-section']")).toBeNull();
    expect(formHost.textContent).toContain("展示挂靠（可选）");
    // 代码型群任务只作展示挂靠，不再要求或展示群内执行成员。
    const groupToggle = [...formHost.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "群聊",
    );
    expect(groupToggle).toBeTruthy();
    groupToggle!.click();
    await nextTick();
    expect(formHost.textContent).not.toContain("群内执行成员");
    const titleInput = formHost.querySelector<HTMLInputElement>("#schedule-title-input")!;
    titleInput.value = "手建纯脚本任务";
    titleInput.dispatchEvent(new Event("input"));
    const cmdInput = formHost.querySelector<HTMLTextAreaElement>("[data-testid='schedule-command-input']")!;
    expect(cmdInput.tagName).toBe("TEXTAREA");
    cmdInput.value = "node ATTACHMENTS/run.mjs";
    cmdInput.dispatchEvent(new Event("input"));
    const ackBox = formHost.querySelector<HTMLInputElement>("#schedule-unattended-ack")!;
    ackBox.checked = true;
    ackBox.dispatchEvent(new Event("change"));
    await nextTick();

    formHost.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await nextTick();
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      title: "手建纯脚本任务",
      executionMode: "script",
      command: "node ATTACHMENTS/run.mjs",
      prompt: "",
      linkedSurfaces: [{ type: "group", groupId: "grp-1" }],
    });
    expect(submitted[0]).not.toHaveProperty("scope");
  });

  it("integrates schedule completion unread badges across AppNav, SchedulesPage, ScheduleDetailPage clear, and clean OS banner copy without leaking into Messages nav", async () => {
    // 1. scheduleUnreadKey 符合 state.json AGENT_ID 规范，且不污染消息导航角标
    const key1 = scheduleUnreadKey("sch-1");
    expect(key1).toBe("schedule-sch-1");
    expect(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(key1)).toBe(true);

    const mixedUnread = {
      "loc-abc12345": 2,
      [key1]: 3,
      [scheduleUnreadKey("sch-deleted")]: 1,
    };
    expect(readScheduleUnread(mixedUnread, "sch-1")).toBe(3);
    expect(totalScheduleUnread(mixedUnread)).toBe(4);
    // 消息主导航只计会话未读（2），不把定时任务的 4 条混进去
    expect(totalAttentionBadge(mixedUnread, [], [])).toBe(2);
    // 菜单栏与 Dock 总未读包含会话 + 定时任务（6）
    expect(totalUnread(mixedUnread)).toBe(6);
    // 孤儿任务未读清理
    expect(pruneOrphanScheduleUnread(mixedUnread, ["sch-1", "sch-2"])).toEqual({
      "loc-abc12345": 2,
      [key1]: 3,
    });

    // 2. 系统通知文案剥离 Markdown 符号，展示清爽纯文本
    const cleanBanner = scheduleBannerCopy({
      scheduleTitle: "晨间技术早报",
      status: "completed",
      summary: "## 今日要闻\n\n- **状态**：`GREEN` 一切正常",
    });
    expect(cleanBanner.title).toBe("晨间技术早报");
    expect(cleanBanner.body).not.toContain("##");
    expect(cleanBanner.body).not.toContain("**");
    expect(cleanBanner.body).toContain("今日要闻");

    // 3. AppNav：仅定时任务未读时，「定时任务」图标显示红点，「消息」图标无红点
    const navProvide = buildDesktopProvide({
      unread: ref({ [key1]: 2 }),
      conversationAttentionCount: ref(0),
      scheduleAttentionCount: ref(2),
    });
    const navHost = mountView(AppNav, { provide: navProvide });
    await nextTick();
    const schedBadge = navHost.querySelector("[data-testid='nav-schedules-badge']");
    expect(schedBadge?.textContent?.trim()).toBe("2");
    const msgLink = navHost.querySelector("a[aria-label*='消息']");
    expect(msgLink?.textContent?.trim() ?? "").toBe("");

    // 4. SchedulesPage：对应任务卡片展示未读红点角标
    const listProvide = buildDesktopProvide({
      unread: ref({ [key1]: 2 }),
    });
    const listHost = mountView(SchedulesPage, { provide: listProvide });
    await nextTick();
    await new Promise((r) => setTimeout(r, 20));
    await nextTick();
    const rowBadge = listHost.querySelector("[data-testid='schedule-row-unread-sch-1']");
    expect(rowBadge?.textContent?.trim()).toBe("2");
    expect(listHost.querySelector("[data-testid='schedule-row-unread-sch-2']")).toBeNull();

    // 5. ScheduleDetailPage：进入任务详情页自动清除该任务未读红点
    const clearScheduleUnreadSpy = vi.fn(async () => undefined);
    const detailProvide = buildDesktopProvide({
      unread: ref({ [key1]: 2 }),
      clearScheduleUnread: clearScheduleUnreadSpy,
    });
    mountView(ScheduleDetailPage, {
      props: { scheduleId: "sch-1" },
      provide: detailProvide,
    });
    await nextTick();
    await new Promise((r) => setTimeout(r, 20));
    expect(clearScheduleUnreadSpy).toHaveBeenCalledWith("sch-1");
  });
});
