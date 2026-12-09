import { expect, test } from "./page-faults";

import { openInteractionSpace, signIn } from "./helpers";
import { installRuntime } from "./runtime";

test("主导航进入定时任务空态、从单聊与群聊互动列日常任务直达创建表单并测试运行查看产物", async ({
  page,
}) => {
  await installRuntime(page, {
    recruited: ["weather", "respiratory-doctor"],
    localVersions: { weather: 1, "respiratory-doctor": 1 },
    groups: [
      {
        id: "g-ops",
        title: "运维值班群",
        defaultHolderId: "weather",
        members: [
          { agentId: "weather", name: "Weaty" },
          { agentId: "respiratory-doctor", name: "呼吸科医生" },
        ],
      },
    ],
    schedules: [
      {
        id: "sch-weather",
        title: "每日天气预警",
        scope: { type: "agent", agentId: "weather" },
        prompt: "检查今日极端天气",
        trigger: { kind: "cron", expr: "0 8 * * *", timezone: "UTC" },
      },
    ],
  });

  await signIn(page);

  // 1. 群聊：互动列 → 日常任务 → 新建任务（预填当前群）；顶栏⋯不再有「定时任务」
  await expect(page.getByRole("heading", { name: "运维值班群", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "群设置" }).click();
  await expect(page.getByRole("menuitem", { name: "群聊设置" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "任务" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await openInteractionSpace(page, "routines");
  // 空列表时顶栏与空态各有一个「新建任务」，取顶栏主按钮。
  await page.getByRole("button", { name: "新建任务" }).first().click();

  const submitBtn = page.getByTestId("schedule-submit-button");
  await expect(submitBtn).toBeDisabled();
  await expect(page.getByTestId("schedule-create-test-button")).toBeDisabled();
  // 展开时间卡：频率含每天/间隔/Cron；「仅手动」在底部新增轨，不进本卡频率。
  await expect(page.getByTestId("schedule-trigger-primary")).toContainText("每天定时");
  await expect(page.getByTestId("schedule-trigger-primary")).toContainText("按固定间隔");
  await expect(page.getByTestId("schedule-trigger-primary")).not.toContainText("仅手动运行");
  await expect(page.getByTestId("schedule-add-trigger")).toContainText("仅手动运行");

  await page.locator("#schedule-title-input").fill("群聊晚间巡检");
  await page.locator("#schedule-prompt-input").fill("执行 ATTACHMENTS/check.mjs 并写入 ARTIFACT/summary.md");
  await page.getByTestId("schedule-file-input").setInputFiles({
    name: "check.mjs",
    mimeType: "text/javascript",
    buffer: Buffer.from("console.log('nightly check');\n", "utf8"),
  });
  await expect(page.getByTestId("schedule-pending-file-check.mjs")).toBeVisible();

  // 未勾选无人值守确认框前按钮仍禁用
  await expect(submitBtn).toBeDisabled();

  await page.locator("#schedule-unattended-ack").check();
  await expect(submitBtn).toBeEnabled();
  await expect(page.getByTestId("schedule-create-test-button")).toBeEnabled();
  await submitBtn.click();

  // 创建成功后跳转详情页：上半区类型流 + 空历史；触发「测试运行」展示终态 Markdown 与 ARTIFACT
  await expect(page.getByRole("heading", { name: "群聊晚间巡检", level: 1 })).toBeVisible();
  await expect(page.getByTestId("schedule-detail-flow")).toBeVisible();
  await expect(page.getByTestId("schedule-runs-empty")).toBeVisible();

  await page.getByTestId("schedule-run-now-button").click();
  const runDetail = page.getByTestId("schedule-run-detail");
  await expect(runDetail).toContainText("已完成任务「群聊晚间巡检」");
  await expect(runDetail).toContainText("summary.md");

  // 2. 主导航进列表：可见既有单聊任务 + 新建群任务；列表卡精简，测试收进 ⋯ 菜单
  await page.getByRole("link", { name: "任务" }).click();
  const weatherRow = page.getByTestId("schedule-row-sch-weather");
  await expect(weatherRow).toBeVisible();
  await expect(page.getByText("群聊晚间巡检")).toBeVisible();
  await expect(weatherRow.getByTestId("schedule-row-run-count")).toHaveCount(0);
  await expect(weatherRow.getByTestId("schedule-row-model")).toHaveCount(0);
  await page.getByTestId("schedule-row-menu-sch-weather").click();
  await expect(page.getByRole("menuitem", { name: "测试" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "编辑" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "让 Agent 修改" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "导出自动任务" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "删除" })).toBeVisible();
  await page.keyboard.press("Escape");

  // 3. 单聊：⋯有「查看资料」与「对话设置」；日常任务改走互动列
  await page.getByRole("link", { name: "消息" }).click();
  await page.getByText("Weaty", { exact: true }).first().click();
  await page.getByRole("button", { name: "会话菜单" }).click();
  await expect(page.getByRole("menuitem", { name: "查看资料" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "对话设置" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "任务" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await openInteractionSpace(page, "routines");
  await page.getByRole("button", { name: "新建任务" }).first().click();
  await expect(page.getByTestId("schedule-submit-button")).toBeVisible();
  await expect(page.locator("#schedule-title-input")).toBeVisible();
});

test("任务列表可导入自动任务，列表与详情均提供导出入口", async ({ page }) => {
  await installRuntime(page, {
    schedules: [
      {
        id: "sch-template",
        title: "已有脚本任务",
        executionMode: "script",
        command: "node report.mjs",
        prompt: "生成日报",
        trigger: { kind: "manual" },
      },
    ],
  });
  await signIn(page);
  await page.getByRole("link", { name: "任务" }).click();
  await page.getByTestId("schedule-row-menu-sch-template").click();
  await expect(page.getByRole("menuitem", { name: "导出自动任务" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByTestId("schedule-row-sch-template").click();
  // 详情顶栏导出收进「更多」菜单，与删除同组。
  await page.getByTestId("schedule-more-menu").click();
  await expect(page.getByTestId("schedule-export-template-button")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("link", { name: "任务" }).click();
  await page.getByTestId("schedules-import-template-input").setInputFiles({
    name: "daily.task-template.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        title: "导入的日报",
        triggers: [{ type: "manual" }],
        executor: { kind: "code", command: "node report.mjs" },
        files: [{ path: "report.mjs", contentBase64: Buffer.from("console.log('ok')").toString("base64") }],
      }),
      "utf8",
    ),
  });
  await expect(page.getByTestId("schedules-import-template-confirm")).toBeVisible();
  await page.getByTestId("schedules-import-template-confirm").click();
  await expect(page.getByRole("heading", { name: "导入的日报", level: 1 })).toBeVisible();
});

test("对话中 Agent 提议新建、编辑与删除定时任务：确认后跨切页持久展示已创建/已更新/已删除状态", async ({
  page,
}) => {
  await installRuntime(page, {
    recruited: ["weather"],
    localVersions: { weather: 1 },
    history: {
      weather: [
        {
          id: "u-1",
          role: "user",
          parts: [{ type: "text", text: "帮我写好拉取脚本后，每天早上 8:30 自动跑一次" }],
        },
        {
          id: "a-1",
          role: "assistant",
          parts: [
            {
              type: "dynamic-tool",
              toolCallId: "tc-propose-1",
              toolName: "mcp__agentup__propose_schedule",
              state: "output-available",
              input: {
                title: "每日气象脚本拉取",
                prompt: [
                  "每日执行气象数据拉取。",
                  "请按以下步骤操作：",
                  "1. 执行 node ATTACHMENTS/fetch-weather.mjs 获取最新预报",
                  "2. 输出简报到 ARTIFACT/report.md",
                ].join("\n"),
                preset: "daily",
                time: "08:30",
                timezone: "Asia/Shanghai",
                files: ["WORK/fetch-weather.mjs"],
              },
              output: "Scheduled task proposal prepared (weather-pipe): 每日气象脚本拉取",
            },
            {
              type: "text",
              text: "脚本已验证通过，请在下方卡片确认启用定时运行。",
            },
          ],
        },
        {
          id: "u-2",
          role: "user",
          parts: [{ type: "text", text: "把时间改到早上 7:30，顺便更新脚本" }],
        },
        {
          id: "a-2",
          role: "assistant",
          parts: [
            {
              type: "dynamic-tool",
              toolCallId: "tc-list-1",
              toolName: "mcp__agentup__list_schedules",
              state: "output-available",
              input: {},
              output: "Scheduled tasks in this conversation (1):\n1. [sch-1] 每日气象脚本拉取",
            },
            {
              type: "dynamic-tool",
              toolCallId: "tc-upd-1",
              toolName: "mcp__agentup__propose_schedule",
              state: "output-available",
              input: {
                action: "update",
                schedule_id: "sch-1",
                title: "每日气象脚本拉取（早间版）",
                preset: "daily",
                time: "07:30",
                timezone: "Asia/Shanghai",
                files: ["WORK/fetch-weather-v2.mjs"],
              },
              output: [
                "Scheduled task update proposal prepared (upd-weather) [schedule_id=sch-1]: 每日气象脚本拉取（早间版）",
                "trigger: cron 30 7 * * * (Asia/Shanghai)",
              ].join("\n"),
            },
            {
              type: "text",
              text: "已为你准备好更新卡片，点击确认更新即可生效。",
            },
          ],
        },
        {
          id: "u-3",
          role: "user",
          parts: [{ type: "text", text: "不用跑了，帮我把这个定时任务删掉" }],
        },
        {
          id: "a-3",
          role: "assistant",
          parts: [
            {
              type: "dynamic-tool",
              toolCallId: "tc-del-1",
              toolName: "mcp__agentup__propose_schedule",
              state: "output-available",
              input: {
                action: "delete",
                schedule_id: "sch-1",
              },
              output: [
                "Scheduled task delete proposal prepared (del-weather) [schedule_id=sch-1]: 每日气象脚本拉取（早间版）",
                "trigger: cron 30 7 * * * (Asia/Shanghai)",
              ].join("\n"),
            },
            {
              type: "text",
              text: "点击下方确认删除即可移除该定时任务。",
            },
          ],
        },
      ],
    },
  });

  await signIn(page);
  await page.getByText("Weaty", { exact: true }).first().click();

  const cards = page.getByTestId("schedule-proposal-card");
  const createCard = cards.nth(0);
  const updateCard = cards.nth(1);
  const deleteCard = cards.nth(2);

  await expect(createCard).toBeVisible();
  await expect(createCard).toContainText("每日气象脚本拉取");
  // 默认收起：展开详情后才见依赖文件路径
  const toggleDetails = createCard.getByTestId("schedule-proposal-toggle-details");
  await toggleDetails.click();
  await expect(toggleDetails).toHaveAttribute("aria-expanded", "true");
  await expect(createCard.getByTestId("schedule-proposal-file-chip")).toContainText(
    "home/fetch-weather.mjs",
  );

  // 1. 默认已勾选无人值守确认，直接一键创建（生成 sch-1）
  await expect(createCard.getByTestId("schedule-proposal-ack")).toBeChecked();

  await createCard.getByTestId("schedule-proposal-confirm-button").click();
  await expect(createCard.getByTestId("schedule-proposal-status-created")).toBeVisible();

  // 切去详情页再切回消息页：验证第 1 张卡片跨页面持久保持「已创建任务」状态！
  await createCard.getByTestId("schedule-proposal-view-button").click();
  await expect(page.getByRole("heading", { name: "每日气象脚本拉取", level: 1 })).toBeVisible();
  await expect(page.getByTestId("schedule-detail-flow")).toBeVisible();

  await page.getByRole("link", { name: "消息" }).click();
  await page.getByText("Weaty", { exact: true }).first().click();
  await expect(createCard.getByTestId("schedule-proposal-status-created")).toBeVisible();

  // 2. 第 2 张编辑卡片：确认更新 sch-1，切页回来后持久保持「已更新任务」状态
  await expect(updateCard.getByTestId("schedule-proposal-confirm-button")).toContainText("确认更新");
  // 安全微调可在卡片上直接改标题和每日时间，不必先发起另一轮提议。
  await updateCard.getByTestId("schedule-proposal-update-title").fill("每日气象脚本拉取（手动微调）");
  await updateCard.getByTestId("schedule-proposal-update-time").fill("06:45");
  await updateCard.getByTestId("schedule-proposal-confirm-button").click();
  await expect(updateCard.getByTestId("schedule-proposal-status-updated")).toBeVisible();

  await updateCard.getByTestId("schedule-proposal-view-button").click();
  await expect(page.getByRole("heading", { name: "每日气象脚本拉取（手动微调）", level: 1 })).toBeVisible();
  await expect(page.getByTestId("schedule-detail-overview")).toBeVisible();

  // 3. 返回消息页，确认删除：删除卡片持久变为「已删除任务」
  await page.getByRole("link", { name: "消息" }).click();
  await page.getByText("Weaty", { exact: true }).first().click();
  await expect(updateCard.getByTestId("schedule-proposal-status-updated")).toBeVisible();

  await deleteCard.getByTestId("schedule-proposal-delete-button").click();
  await expect(deleteCard.getByTestId("schedule-proposal-status-deleted")).toBeVisible();

  // 再次切走并回到消息页，删除卡片依然保持「已删除任务」
  await page.getByRole("link", { name: "任务" }).click();
  await expect(page.getByTestId("schedules-empty-state")).toBeVisible();
  await page.getByRole("link", { name: "消息" }).click();
  await page.getByText("Weaty", { exact: true }).first().click();
  await expect(deleteCard.getByTestId("schedule-proposal-status-deleted")).toBeVisible();
});

test("纯脚本直跑模式（免模型）：对话提议自动识别 script 模式，支持进表单微调命令并创建即测试展示脚本 stdout", async ({
  page,
}) => {
  await installRuntime(page, {
    recruited: ["weather"],
    localVersions: { weather: 1 },
    history: {
      weather: [
        {
          id: "u-s1",
          role: "user",
          parts: [{ type: "text", text: "每隔 2 小时直接运行写好的 check-api.py，把输出展示在结果里就行" }],
        },
        {
          id: "a-s1",
          role: "assistant",
          parts: [
            {
              type: "dynamic-tool",
              toolCallId: "tc-script-1",
              toolName: "mcp__agentup__propose_schedule",
              state: "output-available",
              input: {
                title: "API 连通性纯脚本巡检",
                execution_mode: "script",
                command: "python3 ATTACHMENTS/check-api.py",
                preset: "interval",
                interval_value: 2,
                interval_unit: "h",
                timezone: "Asia/Shanghai",
                files: ["WORK/check-api.py"],
              },
              output: [
                "Scheduled task proposal prepared (api-script): API 连通性纯脚本巡检",
                "mode: script",
                "trigger: interval 2h (Asia/Shanghai)",
                "command: python3 ATTACHMENTS/check-api.py",
              ].join("\n"),
            },
            {
              type: "text",
              text: "该任务仅需执行脚本并展示标准输出，已自动设为纯脚本直跑模式（免消耗模型额度）。",
            },
          ],
        },
      ],
    },
  });

  await signIn(page);
  await page.getByText("Weaty", { exact: true }).first().click();

  const card = page.getByTestId("schedule-proposal-card").first();
  await expect(card).toBeVisible();
  await expect(card.getByTestId("schedule-proposal-script-badge")).toContainText("脚本直跑（免模型）");
  await card.getByTestId("schedule-proposal-toggle-details").click();
  await expect(card.getByTestId("schedule-proposal-command")).toContainText(
    "python3 ATTACHMENTS/check-api.py",
  );

  // 点击「调整配置」进入新建表单：预填为纯脚本直跑模式，隐藏模型选择区，也可随时来回切换 AI 模式
  await card.getByTestId("schedule-proposal-customize-button").click();
  const commandInput = page.getByTestId("schedule-command-input");
  await expect(commandInput).toHaveValue("python3 ATTACHMENTS/check-api.py");
  // 命令为多行 textarea；表单不展示时区字段（仍按本机时区落库）
  await expect(commandInput).toHaveJSProperty("tagName", "TEXTAREA");
  await expect(page.getByText("时区", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("schedule-model-section")).toHaveCount(0);

  // 验证手动切回 AI 模式仍能露出模型选择卡，再切回纯脚本直跑微调命令参数
  await page.getByTestId("schedule-mode-agent").click();
  await expect(page.getByTestId("schedule-model-section")).toBeVisible();
  await page.getByTestId("schedule-mode-script").click();
  await page.getByTestId("schedule-command-input").fill("python3 ATTACHMENTS/check-api.py --json");

  await page.locator("#schedule-unattended-ack").check();
  await page.getByTestId("schedule-create-test-button").click();

  // 进入详情页：上半区只看类型流（触发→代码），运行详情展示脚本 stdout
  await expect(page.getByRole("heading", { name: "API 连通性纯脚本巡检", level: 1 })).toBeVisible();
  await expect(page.getByTestId("schedule-detail-flow")).toBeVisible();
  await expect(page.getByTestId("schedule-flow-executor")).toContainText("代码");
  const runDetail = page.getByTestId("schedule-run-detail");
  await expect(runDetail).toContainText("脚本标准输出");
  await expect(runDetail).toContainText("0 LLM tokens");

  // 主列表可见该任务标题；执行模式细节在详情流节点，不堆在列表卡
  await page.getByRole("link", { name: "任务" }).click();
  await expect(page.getByText("API 连通性纯脚本巡检")).toBeVisible();
});

test("定时任务后台完成接入通知系统：弹出系统横幅、点亮导航/卡片/Dock/菜单栏红点，查看详情后自动清零", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const banners: Array<Record<string, unknown>> = [];
    const appBadges: number[] = [];
    const menuBadges: number[] = [];
    const openListeners: Array<(target: unknown) => void> = [];
    (window as unknown as Record<string, unknown>).__testBanners = banners;
    (window as unknown as Record<string, unknown>).__testAppBadges = appBadges;
    (window as unknown as Record<string, unknown>).__testMenuBadges = menuBadges;
    (window as unknown as Record<string, unknown>).__clickLastBanner = () => {
      const last = banners[banners.length - 1];
      if (last?.target) {
        for (const fn of openListeners) fn(last.target);
      }
    };
    (window as unknown as Record<string, unknown>).agentUp = {
      showSystemBanner: async (payload: Record<string, unknown>) => {
        banners.push(payload);
        return true;
      },
      setAppBadge: async (count: number) => {
        appBadges.push(count);
      },
      setMenuBarUnread: async (count: number) => {
        menuBadges.push(count);
      },
      onSystemBannerOpen: (cb: (target: unknown) => void) => {
        openListeners.push(cb);
        return () => undefined;
      },
      takePendingSystemBanner: async () => null,
    };
  });

  await installRuntime(page, {
    recruited: ["weather"],
    localVersions: { weather: 1 },
    schedules: [
      {
        id: "sch-weather",
        title: "每日天气预警",
        scope: { type: "agent", agentId: "weather" },
        prompt: "检查今日极端天气",
        trigger: { kind: "cron", expr: "0 8 * * *", timezone: "UTC" },
        lastRunStatus: "completed",
        runCount: 1,
      },
    ],
    scheduleFinishedNotices: [
      {
        scheduleId: "sch-weather",
        scheduleTitle: "每日天气预警",
        runId: "run-1",
        status: "completed",
        summary: "## 预警摘要\n\n- **广州**：晴朗无极端天气",
        error: null,
        finishedAt: "2026-11-30T08:00:05.000Z",
      },
    ],
  });

  await signIn(page);

  // 1. 当前停留在消息页：脉冲拉到后台任务完成通知 → 导航「定时任务」亮红点 1，消息导航不串台
  await expect(page.getByTestId("nav-schedules-badge")).toHaveText("1");
  await expect(page.getByTestId("nav-conversation-badge")).toHaveCount(0);

  // 系统横幅、Dock 角标与菜单栏角标全部收到通知
  const bannerSnapshot = await page.evaluate(() => ({
    banners: (window as unknown as { __testBanners: Array<Record<string, unknown>> }).__testBanners,
    lastAppBadge: (window as unknown as { __testAppBadges: number[] }).__testAppBadges.at(-1),
    lastMenuBadge: (window as unknown as { __testMenuBadges: number[] }).__testMenuBadges.at(-1),
  }));
  expect(bannerSnapshot.banners).toHaveLength(1);
  expect(bannerSnapshot.banners[0]).toMatchObject({
    title: "每日天气预警",
    actionLabel: "查看任务",
    target: { kind: "schedule", id: "sch-weather" },
  });
  expect(String(bannerSnapshot.banners[0]?.body ?? "")).toContain("预警摘要");
  expect(String(bannerSnapshot.banners[0]?.body ?? "")).not.toContain("##");
  expect(bannerSnapshot.lastAppBadge).toBe(1);
  expect(bannerSnapshot.lastMenuBadge).toBe(1);

  // 2. 进入定时任务列表页（未读时 aria-label 带「1 条未读」后缀）：对应任务卡片头像右上角展示未读红点 1
  await page.getByRole("link", { name: /^任务/ }).click();
  await expect(page.getByTestId("schedule-row-unread-sch-weather")).toHaveText("1");
  await expect(page.getByTestId("nav-schedules-badge")).toHaveText("1");

  // 3. 点击系统通知（或卡片）进入任务详情页：自动清除红点并将 Dock/菜单栏角标归零
  await page.evaluate(() => {
    (window as unknown as { __clickLastBanner: () => void }).__clickLastBanner();
  });
  await expect(page.getByRole("heading", { name: "每日天气预警", level: 1 })).toBeVisible();
  await expect(page.getByTestId("nav-schedules-badge")).toHaveCount(0);

  await expect
    .poll(async () =>
      page.evaluate(() => ({
        app: (window as unknown as { __testAppBadges: number[] }).__testAppBadges.at(-1),
        menu: (window as unknown as { __testMenuBadges: number[] }).__testMenuBadges.at(-1),
      })),
    )
    .toEqual({ app: 0, menu: 0 });

  // 返回列表页确认卡片红点也已持久消失
  await page.getByRole("link", { name: /^任务/ }).click();
  await expect(page.getByTestId("schedule-row-unread-sch-weather")).toHaveCount(0);
});

test("条件任务详情可切到探针日志并查看 outcome", async ({ page }) => {
  await installRuntime(page, {
    recruited: ["weather"],
    localVersions: { weather: 1 },
    schedules: [
      {
        id: "sch-cond",
        title: "条件探针巡检",
        scope: { type: "agent", agentId: "weather" },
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
        conditionNextAt: "2026-12-01T09:00:00.000Z",
        nextRunAt: null,
        probes: [
          {
            id: "probe-e2e-1",
            scheduleId: "sch-cond",
            userId: "patient-a",
            command: "python3 ATTACHMENTS/watch.py --probe",
            interval: "1m",
            fired: false,
            outcome: "not_fired",
            exitCode: 1,
            stdout: "",
            stderr: "gate closed",
            error: null,
            startedAt: "2026-12-01T08:59:00.000Z",
            finishedAt: "2026-12-01T08:59:00.100Z",
          },
          {
            id: "probe-e2e-skip",
            scheduleId: "sch-cond",
            userId: "patient-a",
            command: "python3 ATTACHMENTS/watch.py --probe",
            interval: "1m",
            fired: false,
            outcome: "skipped_busy",
            skipReason: "executor_running",
            exitCode: null,
            stdout: "",
            stderr: "",
            error: null,
            startedAt: "2026-12-01T08:58:00.000Z",
            finishedAt: "2026-12-01T08:58:00.000Z",
          },
        ],
      },
    ],
  });

  await signIn(page);
  await page.getByRole("link", { name: /^任务/ }).click();
  await page.getByTestId("schedule-row-sch-cond").click();
  await expect(page.getByRole("heading", { name: "条件探针巡检", level: 1 })).toBeVisible();
  await expect(page.getByTestId("schedule-log-section-tabs")).toBeVisible();
  await page.getByTestId("schedule-log-section-probes").click();
  await expect(page.getByTestId("schedule-probe-item-probe-e2e-1")).toBeVisible();
  await expect(page.getByTestId("schedule-probe-detail")).toContainText("条件未满足");
  await page.getByTestId("schedule-probe-item-probe-e2e-skip").click();
  await expect(page.getByTestId("schedule-probe-detail")).toContainText("正忙，本次跳过");
  await expect(page.getByTestId("schedule-probe-detail")).toContainText("任务正在运行");
});
