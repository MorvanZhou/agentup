import { expect, test } from "./page-faults";

import { messagesNav, mockAgentUp, openUserMenu, signIn } from "./helpers";
import { installRuntime } from "./runtime";

test("编辑私人助理资料并明确资源作用域", async ({ page }) => {
  await installRuntime(page);
  await signIn(page);
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByRole("link", { name: "我的助理", exact: true }).click();

  await expect(page.getByRole("heading", { name: "我的助理", exact: true })).toBeVisible();
  await expect(page.getByText("不会带给从市场招募的 Agent")).toBeVisible();
  const saved = page.waitForRequest((request) => {
    if (request.method() !== "PUT") return false;
    const url = new URL(request.url());
    if (!url.pathname.endsWith("/personal-assistant/profile")) return false;
    const body = request.postDataJSON() as { name?: string; role?: string; background?: string };
    return body.name === "小舟" && body.background === "擅长研究整理与资料分析。";
  });
  await page.getByLabel("名称").fill("小舟");
  await page.getByLabel("人物背景").fill("擅长研究整理与资料分析。");
  await page.getByRole("button", { name: "保存" }).click();
  expect((await saved).postDataJSON()).toEqual({
    user_id: "patient-a",
    name: "小舟",
    role: "我的助理",
    background: "擅长研究整理与资料分析。",
  });
  await expect(page.getByRole("status")).toHaveText("私人助理资料已保存");

  await messagesNav(page).click();
  await expect(page.getByText("小舟", { exact: true }).first()).toBeVisible();

  // 私人助理配置入口只在会话顶栏；侧栏下拉已取消
  await page.getByRole("button", { name: "会话菜单" }).click();
  await page.getByRole("menuitem", { name: "Agent 配置" }).click();
  await expect(page).toHaveURL(/\/agents\/assistant/);
  await expect(page.getByRole("heading", { name: "我的助理", exact: true })).toBeVisible();
});

test("更新账号昵称并刷新本机会话", async ({ page }) => {
  await installRuntime(page);
  await signIn(page);
  await page.getByRole("link", { name: "设置" }).click();
  await page.getByRole("button", { name: "账号", exact: true }).click();

  await expect(page.getByRole("heading", { name: "账号设置" })).toBeVisible();
  await expect(page.getByLabel("邮箱")).toHaveValue("patient-a@example.com");
  const nickname = page.getByLabel("昵称");
  await expect(nickname).toHaveValue("patient-a");

  const saved = page.waitForRequest(
    (request) => request.method() === "PUT" && request.url().endsWith("/runtime/me"),
  );
  await nickname.fill("小舟");
  await nickname.blur();
  expect((await saved).postDataJSON()).toEqual({ nickname: "小舟" });
  await expect(page.getByRole("status")).toHaveText("昵称已更新");
  await expect(page.getByRole("button", { name: /^账号：小舟/ })).toBeVisible();
});

test("切换账号外观偏好并应用到 document", async ({ page }) => {
  await installRuntime(page);
  await signIn(page);
  const loaded = page.waitForResponse(
    (response) => response.request().method() === "GET" && response.url().endsWith("/runtime/preferences"),
  );
  await openUserMenu(page);
  await page.getByRole("menuitem", { name: "设置" }).click();
  await page.getByRole("button", { name: "通用" }).click();
  await loaded;

  await expect(page.getByRole("heading", { name: "通用" })).toBeVisible();
  const menuBarSwitch = page.getByRole("switch", { name: "菜单栏图标" });
  await expect(menuBarSwitch).toBeVisible();
  await expect(menuBarSwitch).toHaveAttribute("aria-checked", "true");
  await menuBarSwitch.click();
  await expect(menuBarSwitch).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("status")).toHaveText("菜单栏设置已保存");
  await menuBarSwitch.click();
  await expect(menuBarSwitch).toHaveAttribute("aria-checked", "true");

  const saved = page.waitForRequest(
    (request) => request.method() === "PUT" && request.url().endsWith("/runtime/preferences"),
  );
  await page.getByRole("button", { name: /^深色/ }).click();
  expect((await saved).postDataJSON()).toEqual({ theme_mode: "dark" });
  await expect(page.getByRole("status")).toHaveText("外观偏好已保存到账号");
  await expect(page.locator("html")).toHaveClass(/dark/);

  await page.getByRole("button", { name: /^浅色/ }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});

test("设置网络代理：自定义地址可保存", async ({ page }) => {
  await installRuntime(page);
  await signIn(page);
  await openUserMenu(page);
  await page.getByRole("menuitem", { name: "设置" }).click();
  const loaded = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname.endsWith("/settings/network"),
  );
  await page.getByRole("button", { name: "网络", exact: true }).click();
  await loaded;

  await expect(page.getByRole("heading", { name: "网络", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^自定义/ }).click();
  await page.getByRole("textbox", { name: "代理地址" }).fill("http://127.0.0.1:7891");
  const saved = page.waitForRequest((request) => {
    if (request.method() !== "PUT") return false;
    return new URL(request.url()).pathname.endsWith("/settings/network");
  });
  await page.getByRole("button", { name: "保存代理" }).click();
  expect((await saved).postDataJSON()).toMatchObject({
    mode: "custom",
    proxy_url: "http://127.0.0.1:7891",
  });
  await expect(page.getByRole("status")).toHaveText("网络设置已保存");
});

test("配置本地 Ollama，并展示平台 AI 占位", async ({ page }) => {
  await installRuntime(page, { modelConfigured: false });
  await signIn(page);
  await openUserMenu(page);
  await page.getByRole("menuitem", { name: "设置" }).click();
  const loaded = page.waitForResponse((response) => {
    if (response.request().method() !== "GET") return false;
    return new URL(response.url()).pathname.endsWith("/settings/provider");
  });
  await page.getByRole("button", { name: "AI 服务配置" }).click();
  await loaded;

  await expect(page.getByRole("heading", { name: "可用模型" })).toBeVisible();
  await expect(page.getByText("AgentUp 平台 AI")).toBeVisible();
  await expect(page.getByText("后续开放")).toBeVisible();

  // 入口漏斗：先选 API 服务，默认落到 Ollama 表单
  await page.getByRole("button", { name: /接入 API 服务/ }).click();
  await expect(page.getByRole("button", { name: "接入商" })).toContainText("Ollama");

  await expect(page.getByLabel("服务地址")).toHaveValue("http://localhost:11434/v1/chat/completions");
  await page.getByLabel("服务地址").fill("http://127.0.0.1:11434/v1/");
  const saved = page.waitForRequest((request) => {
    if (request.method() !== "POST") return false;
    return new URL(request.url()).pathname.endsWith("/settings/provider/connections");
  });
  const refreshed = page.waitForRequest((request) => {
    if (request.method() !== "POST") return false;
    const path = new URL(request.url()).pathname;
    return path.includes("/settings/provider/connections/") && path.endsWith("/refresh-models");
  });
  await page.getByRole("button", { name: "保存连接" }).click();
  expect((await saved).postDataJSON()).toMatchObject({
    template_id: "ollama",
    base_url: "http://127.0.0.1:11434/v1/",
  });
  expect((await saved).postDataJSON()).not.toHaveProperty("custom_model_id");
  await refreshed;
  await expect(page.getByRole("status")).toHaveText("服务商已保存");
  await expect(page.getByRole("switch", { name: "停用 qwen3:4b" })).toBeVisible();

  await messagesNav(page).click();
  await expect(page).toHaveURL(/\/$/);
  await openUserMenu(page);
  await page.getByRole("menuitem", { name: "设置" }).click();
  await page.getByRole("button", { name: "AI 服务配置" }).click();
  await expect(page.getByRole("switch", { name: "停用 qwen3:4b" })).toBeVisible();
});

test("手动添加模型 ID 到已连接服务商", async ({ page }) => {
  await installRuntime(page);
  await signIn(page);
  await openUserMenu(page);
  await page.getByRole("menuitem", { name: "设置" }).click();
  const loaded = page.waitForResponse((response) => {
    if (response.request().method() !== "GET") return false;
    return new URL(response.url()).pathname.endsWith("/settings/provider");
  });
  await page.getByRole("button", { name: "AI 服务配置" }).click();
  await loaded;

  await page.getByText("找不到你所需的模型？试试手动配置").click();
  await page.getByLabel("模型 ID").fill("glm-4.7-flash");
  const added = page.waitForRequest((request) => {
    if (request.method() !== "POST") return false;
    if (!new URL(request.url()).pathname.endsWith("/settings/provider/connections")) return false;
    const body = request.postDataJSON() as { custom_model_id?: string; template_id?: string };
    return body.custom_model_id === "glm-4.7-flash" && body.template_id === "ollama";
  });
  await page.getByRole("button", { name: "添加", exact: true }).click();
  expect((await added).postDataJSON()).toMatchObject({
    template_id: "ollama",
    custom_model_id: "glm-4.7-flash",
  });
  await expect(page.getByRole("status")).toHaveText("已添加 glm-4.7-flash");
  await expect(page.getByRole("switch", { name: "停用 glm-4.7-flash" })).toBeVisible();

  const removed = page.waitForRequest((request) => {
    if (request.method() !== "DELETE") return false;
    return new URL(request.url()).pathname.endsWith(
      "/settings/provider/connections/ollama/custom-models/glm-4.7-flash",
    );
  });
  await page.getByRole("button", { name: "移除 glm-4.7-flash" }).click();
  await removed;
  await expect(page.getByRole("status")).toHaveText("已移除 glm-4.7-flash");
  await expect(page.getByRole("switch", { name: "停用 glm-4.7-flash" })).toHaveCount(0);
});

test("设置关于页展示版本并可检查更新", async ({ page }) => {
  await installRuntime(page);
  await signIn(page);
  await openUserMenu(page);
  await page.getByRole("menuitem", { name: "设置" }).click();
  await page.getByRole("button", { name: "关于 AgentUp" }).click();

  await expect(page).toHaveURL(/section=about/);
  await expect(page.getByRole("heading", { name: "关于 AgentUp" })).toBeVisible();
  await expect(page.getByText("版本 0.1.13-e2e")).toBeVisible();
  const websiteBtn = page.getByRole("button", { name: /官网/ });
  const downloadBtn = page.getByRole("button", { name: /下载页/ });
  await expect(websiteBtn).toBeVisible();
  await expect(downloadBtn).toBeVisible();
  await expect(websiteBtn).toContainText("http://127.0.0.1:3000/zh");
  await expect(downloadBtn).toContainText("http://127.0.0.1:3000/zh/download");

  await websiteBtn.click();
  expect(await page.evaluate(() => window.openedExternal)).toMatch(/127\.0\.0\.1:3000\/zh$/);

  const updates = page.getByRole("region", { name: "检查更新" });
  await updates.getByRole("button", { name: "检查更新" }).click();
  // 全局 toast 也有同文案 status，断言收在关于页更新区
  await expect(updates.getByText("已是最新版本")).toBeVisible();

  // 有新版本：页内下载 + mac xattr 提示
  await page.evaluate(() => {
    const bridge = window.agentUp;
    if (!bridge) return;
    bridge.checkForUpdates = async () => {
      const bag = window as unknown as { __agentUpUpdateListeners?: Array<(p: unknown) => void> };
      for (const listener of bag.__agentUpUpdateListeners ?? []) {
        listener({ status: "checking" });
        listener({
          status: "available",
          latestVersion: "9.9.9",
          currentVersion: "0.1.13-e2e",
          downloadUrl: "https://downloads.agentup.me/desktop/mac/latest/AgentUp-arm64.dmg",
        });
      }
    };
  });
  await updates.getByRole("button", { name: "检查更新" }).click();
  await expect(updates.getByText("有新版本 9.9.9")).toBeVisible();
  await expect(updates.getByText("xattr -cr /Applications/AgentUp.app")).toBeVisible();
  await updates.getByRole("button", { name: "下载安装包" }).click();
  expect(await page.evaluate(() => window.openedExternal)).toContain(
    "downloads.agentup.me/desktop/mac/latest/AgentUp-arm64.dmg",
  );
});

test("配置私人助理 Skills、工作规则与外部工具", async ({ page }) => {
  await mockAgentUp(page, { selectSkillPackage: "/demo/skills/note-taker" });
  await installRuntime(page);
  await signIn(page);
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByRole("link", { name: "我的助理", exact: true }).click();
  await page.getByRole("button", { name: "高级设置（可选）" }).click();

  const installed = page.waitForRequest((request) => {
    if (request.method() !== "POST") return false;
    return new URL(request.url()).pathname.endsWith("/settings/skills/install");
  });
  await page.getByRole("button", { name: "本地上传" }).click();
  await page.getByRole("menuitem", { name: "选择文件夹" }).click();
  expect((await installed).postDataJSON()).toEqual({
    user_id: "patient-a",
    path: "/demo/skills/note-taker",
  });
  await expect(page.getByRole("status")).toHaveText("已安装技能");
  await expect(page.getByText("note-taker", { exact: true })).toBeVisible();
  const agentsContent = `# 私人助理规则

回答简洁。
`;
  const agentsSaved = page.waitForRequest((request) => {
    if (request.method() !== "PUT") return false;
    return new URL(request.url()).pathname.endsWith("/settings/agents-md");
  });
  await page.getByLabel("工作规则").fill(agentsContent);
  const mcpSaved = page.waitForRequest((request) => {
    if (request.method() !== "PUT") return false;
    return new URL(request.url()).pathname.endsWith("/settings/mcp");
  });
  await page.getByLabel("MCP").fill(`{
  "notes": {
    "url": "http://127.0.0.1:9001/mcp"
  }
}`);
  await page.getByRole("button", { name: "保存" }).click();
  expect((await agentsSaved).postDataJSON()).toEqual({
    user_id: "patient-a",
    content: agentsContent,
  });
  expect((await mcpSaved).postDataJSON()).toEqual({
    user_id: "patient-a",
    mcp_servers: { notes: { url: "http://127.0.0.1:9001/mcp" } },
  });
  await expect(page.getByRole("status")).toHaveText("私人助理资料已保存");
});

test("设置远程 / 手机：开启 presence 并生成扫码链接", async ({ page }) => {
  test.setTimeout(60_000);
  await installRuntime(page);
  await signIn(page);
  await page.getByRole("link", { name: "设置" }).click();
  await page.getByRole("button", { name: "远程 / 手机" }).click();
  await expect(page.getByRole("heading", { name: "远程 / 手机" })).toBeVisible();

  const toggle = page.getByTestId("remote-allow-switch");
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("remote-status")).not.toHaveText("");

  // 浏览器侧计数（比跨文件 remoteCounters 模块实例更稳）
  let starts = 0;
  let claims = 0;
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const url = request.url();
    if (url.includes("/local/remote/presence/start")) starts += 1;
    if (url.includes("/local/remote/claim")) claims += 1;
  });

  // 优先走 e2e 钩子；回落 force click
  const hooked = await page.evaluate(async () => {
    const enable = (
      window as unknown as { __agentUpE2e?: { enableRemote?: () => Promise<void> } }
    ).__agentUpE2e?.enableRemote;
    if (!enable) return false;
    await enable();
    return true;
  });
  if (!hooked) {
    await toggle.click({ force: true });
  }

  await expect.poll(() => starts, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect.poll(() => claims, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(page.getByTestId("remote-status")).toContainText("在线");
  await expect(page.getByTestId("remote-app-url")).toContainText(
    "http://127.0.0.1:3000/zh/app?device=dev-e2e-1&claim=claim-e2e-token",
  );
  await expect(page.getByTestId("remote-qr").locator("svg")).toBeVisible();
});

test("设置远程 / 手机：本机已允许时登录后 restore 并保持开关开启", async ({ page }) => {
  test.setTimeout(60_000);
  await installRuntime(page, { remoteAllow: true });
  await signIn(page);
  // 用户可见：本机已允许 → 设置页开关开启且在线（GET presence / restore 均可）
  await page.getByRole("link", { name: "设置" }).click();
  await page.getByRole("button", { name: "远程 / 手机" }).click();
  await expect(page.getByTestId("remote-allow-switch")).toBeChecked();
  await expect(page.getByTestId("remote-status")).toContainText("在线");
});
