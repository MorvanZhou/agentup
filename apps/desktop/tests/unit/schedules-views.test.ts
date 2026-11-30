// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";

import { desktopKey } from "../../src/app/desktop";
import { desktopPulseIsActive } from "../../src/app/desktop-pulse-interval";
import { readBannerSurface, scheduleBannerCopy } from "../../src/app/native/system-banner";
import AppNav from "../../src/app/shell/AppNav.vue";
import ScheduleForm from "../../src/pages/schedules/components/ScheduleForm.vue";
import {
  buildTriggerFromPreset,
  formatScheduleModelLabel,
  parseTriggerToPreset,
  resolveScheduleTargetDisplay,
} from "../../src/pages/schedules/model/schedule-view";
import ScheduleCreatePage from "../../src/pages/schedules/ScheduleCreatePage.vue";
import ScheduleDetailPage from "../../src/pages/schedules/ScheduleDetailPage.vue";
import SchedulesPage from "../../src/pages/schedules/SchedulesPage.vue";
import type { GroupRoom } from "../../src/shared/api/runtime/groups";
import type { ScheduleDto, ScheduleRunDto } from "../../src/shared/api/runtime/schedules";
import type { AgentCard } from "../../src/shared/model/runtime/runtime";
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
    scope: { type: "agent", agentId: "loc-abc12345" },
    prompt: "汇总今日新闻并写入 ARTIFACT/digest.md",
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
    scope: { type: "group", groupId: "grp-1", executorAgentId: "loc-abc12345" },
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

function buildDesktopProvide(overrides?: Record<string, unknown>) {
  const api = {
    listSchedules: vi.fn(async () => sampleSchedules),
    getSchedule: vi.fn(async () => sampleSchedules[0]),
    listScheduleRuns: vi.fn(async () => sampleRuns),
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
        ...overrides,
      },
    ],
  ] as const;
}

describe("schedules L0 helpers & pulse/banner contracts", () => {
  it("round-trips daily, weekly, and interval presets", () => {
    const daily = parseTriggerToPreset({ kind: "cron", expr: "5 8 * * *", timezone: "UTC" });
    expect(daily.preset).toBe("daily");
    expect(daily.time).toBe("08:05");
    expect(buildTriggerFromPreset(daily)).toEqual({
      kind: "cron",
      expr: "5 8 * * *",
      timezone: "UTC",
    });

    const weekly = parseTriggerToPreset({ kind: "cron", expr: "30 18 * * 5", timezone: "UTC" });
    expect(weekly.preset).toBe("weekly");
    expect(weekly.weekday).toBe("5");
    expect(buildTriggerFromPreset(weekly)).toEqual({
      kind: "cron",
      expr: "30 18 * * 5",
      timezone: "UTC",
    });

    const interval = parseTriggerToPreset({ kind: "interval", expr: "45m", timezone: "UTC" });
    expect(interval.preset).toBe("interval");
    expect(interval.intervalAmount).toBe(45);
    expect(interval.intervalUnit).toBe("m");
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
    const host = mountView(AppNav, { provide: buildDesktopProvide() });
    expect(host.querySelector("[aria-label='定时任务']")).not.toBeNull();
  });

  it("mounts SchedulesPage with full list", async () => {
    const fullHost = mountView(SchedulesPage, { provide: buildDesktopProvide() });
    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();
    expect(fullHost.textContent).toContain("晨间技术早报");
    expect(fullHost.textContent).toContain("群周报归档");
    // 列表展示执行次数与模型摘要；操作收进 ⋯ 菜单
    expect(fullHost.textContent).toContain("已执行 3 次");
    expect(fullHost.textContent).toContain(formatScheduleModelLabel({ mode: "inherit" }));
    expect(fullHost.textContent).toContain("qwen2.5:7b");
    expect(fullHost.querySelector("[data-testid='schedule-row-menu-sch-1']")).not.toBeNull();
    expect(fullHost.querySelector("[data-testid='schedule-row-test-sch-1']")).toBeNull();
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

  it("mounts ScheduleForm and gates submit on unattendedAck", async () => {
    let latestCanSubmit = false;
    const host = mountView(ScheduleForm, {
      props: {
        formId: "f1",
        agents: sampleAgents,
        groups: sampleGroups,
        enabledModels: [],
        "onUpdate:canSubmit": (v: boolean) => {
          latestCanSubmit = v;
        },
      },
    });
    await nextTick();
    expect(latestCanSubmit).toBe(false);
    // 必填字段标签带红色星号
    const titleLabel = host.querySelector("label[for='schedule-title-input']");
    expect(titleLabel?.querySelector(".text-destructive")?.textContent).toBe("*");
    const promptLabel = host.querySelector("label[for='schedule-prompt-input']");
    expect(promptLabel?.querySelector(".text-destructive")?.textContent).toBe("*");

    const titleInput = host.querySelector<HTMLInputElement>("#schedule-title-input")!;
    titleInput.value = "测试任务";
    titleInput.dispatchEvent(new Event("input", { bubbles: true }));
    const promptInput = host.querySelector<HTMLTextAreaElement>("#schedule-prompt-input")!;
    promptInput.value = "执行巡检";
    promptInput.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    // 未勾选无人值守授权前仍不可提交
    expect(latestCanSubmit).toBe(false);

    const ackCheckbox = host.querySelector<HTMLInputElement>("#schedule-unattended-ack")!;
    ackCheckbox.checked = true;
    ackCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    expect(latestCanSubmit).toBe(true);
  });

  it("mounts ScheduleCreatePage with create-and-test action", async () => {
    const pageHost = mountView(ScheduleCreatePage, { provide: buildDesktopProvide() });
    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();
    expect(pageHost.querySelector("[data-testid='schedule-create-test-button']")).not.toBeNull();
  });

  it("mounts ScheduleCreatePage with sparse data", async () => {
    const pageHost = mountView(ScheduleCreatePage, { provide: buildDesktopProvide() });
    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();
    expect(pageHost.querySelector("#schedule-title-input")).not.toBeNull();
  });

  it("mounts ScheduleDetailPage with runs and artifacts", async () => {
    const fullHost = mountView(ScheduleDetailPage, {
      props: { scheduleId: "sch-1" },
      provide: buildDesktopProvide(),
    });
    await nextTick();
    await new Promise((r) => setTimeout(r, 20));
    await nextTick();
    expect(fullHost.textContent).toContain("晨间技术早报");
    expect(fullHost.textContent).toContain("digest.md");
  });

  it("mounts ScheduleDetailPage with missing/empty data", async () => {
    const sparseHost = mountView(ScheduleDetailPage, { provide: buildDesktopProvide() });
    await nextTick();
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();
    expect(sparseHost.textContent).toBeTruthy();
  });
});
