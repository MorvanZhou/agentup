import { expect, test } from "./page-faults";

import { signIn } from "./helpers";
import { installRuntime } from "./runtime";

test("主导航进入定时任务空态、从单聊与群聊下拉直达创建表单并测试运行查看产物", async ({ page }) => {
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

  // 1. 从群聊顶栏菜单进入「定时任务」：直接进创建表单（预填当前群），不经列表
  await expect(page.getByRole("heading", { name: "运维值班群", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "群设置" }).click();
  await page.getByRole("menuitem", { name: "定时任务" }).click();

  const submitBtn = page.getByTestId("schedule-submit-button");
  await expect(submitBtn).toBeDisabled();
  await expect(page.getByTestId("schedule-create-test-button")).toBeDisabled();

  await page.locator("#schedule-title-input").fill("群聊晚间巡检");
  await page.locator("#schedule-prompt-input").fill("输出巡检摘要并写入 ARTIFACT/summary.md");
  // 未勾选无人值守确认框前按钮仍禁用
  await expect(submitBtn).toBeDisabled();

  await page.locator("#schedule-unattended-ack").check();
  await expect(submitBtn).toBeEnabled();
  await expect(page.getByTestId("schedule-create-test-button")).toBeEnabled();
  await submitBtn.click();

  // 创建成功后跳转详情页，触发「测试运行」并展示终态 Markdown 与 ARTIFACT 产物
  await expect(page.getByRole("heading", { name: "群聊晚间巡检", level: 1 })).toBeVisible();
  await expect(page.getByTestId("schedule-runs-empty")).toBeVisible();

  await page.getByTestId("schedule-run-now-button").click();
  const runDetail = page.getByTestId("schedule-run-detail");
  await expect(runDetail).toContainText("已完成任务「群聊晚间巡检」");
  await expect(runDetail).toContainText("summary.md");

  // 2. 主导航进列表：可见既有单聊任务 + 新建群任务；次数/模型在卡片上；测试收进 ⋯ 菜单
  await page.getByRole("link", { name: "定时任务" }).click();
  const weatherRow = page.getByTestId("schedule-row-sch-weather");
  await expect(weatherRow).toBeVisible();
  await expect(page.getByText("群聊晚间巡检")).toBeVisible();
  await expect(weatherRow.getByTestId("schedule-row-run-count")).toContainText("已执行");
  await expect(weatherRow.getByTestId("schedule-row-model")).toBeVisible();
  await page.getByTestId("schedule-row-menu-sch-weather").click();
  await expect(page.getByRole("menuitem", { name: "测试" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "编辑" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "删除" })).toBeVisible();
  await page.keyboard.press("Escape");

  // 3. 单聊顶栏下拉「定时任务」同样直达创建表单（预填当前 Agent）；旧入口「对话设置」仍在
  await page.getByRole("link", { name: "消息" }).click();
  await page.getByText("Weaty", { exact: true }).first().click();
  await page.getByRole("button", { name: "会话菜单" }).click();
  await expect(page.getByRole("menuitem", { name: "对话设置" })).toBeVisible();
  await page.getByRole("menuitem", { name: "定时任务" }).click();
  await expect(page.getByTestId("schedule-submit-button")).toBeVisible();
  await expect(page.locator("#schedule-title-input")).toBeVisible();
});
