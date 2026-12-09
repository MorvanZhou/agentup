import { expect, test } from "./page-faults";

import {
  conversationItem,
  conversationItemWithStatus,
  expectComposerText,
  messagesNav,
  openAgents,
  openMarket,
  signIn,
  startAgent,
  syncAgent,
} from "./helpers";
import { installRuntime } from "./runtime";

test("一对一可以在统一和单配之间切换", async ({ page }) => {
  await installRuntime(page);
  await signIn(page);
  await page.getByRole("button", { name: "选择本会话使用的模型" }).click();
  const mode = page.getByRole("group", { name: "分配方式" });
  await expect(mode.getByRole("button", { name: "全员共用" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("派出的人也用这个")).toBeVisible();
  const saved = page.waitForRequest(
    (request) => request.method() === "PUT" && request.url().includes("/session/model-mode"),
  );
  await mode.getByRole("button", { name: "各用各的" }).click();
  expect((await saved).postDataJSON()).toMatchObject({ mode: "per_agent" });
  await expect(mode.getByRole("button", { name: "各用各的" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("派出的人用他自己的")).toBeVisible();
});

test("私人助理无需招募即可独立对话", async ({ page }) => {
  await installRuntime(page);
  await signIn(page);
  await expect(conversationItem(page, "小A")).toBeVisible();

  const prompt = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      request.url().endsWith("/runtime/personal-assistant/prompt"),
  );
  await page.getByRole("textbox", { name: /^发送消息/ }).fill("整理今天的计划");
  await page.getByRole("button", { name: "发送" }).click();
  expect((await prompt).postDataJSON()).toMatchObject({ user_id: "patient-a" });
  await expect(page.getByRole("list").getByText("你好", { exact: true })).toBeVisible();
});

test("招募并同步后，发送消息会呈现文本、推理和工具调用", async ({ page }) => {
  await installRuntime(page);
  await signIn(page);
  await expect(conversationItem(page, "小A")).toBeVisible();

  const recruited = page.waitForRequest(
    (request) => request.method() === "POST" && request.url().includes("/respiratory-doctor/recruit"),
  );
  const synced = page.waitForRequest(
    (request) => request.method() === "POST" && request.url().includes("/respiratory-doctor/sync"),
  );
  await startAgent(page, "呼吸科医生");
  await recruited;
  expect((await synced).postDataJSON()).toMatchObject({ user_id: "patient-a" });

  await expect(page.getByRole("button", { name: "Weaty", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "今天想让它做什么？" })).toBeVisible();
  const composer = page.getByRole("textbox", { name: /^发送消息/ });
  await expect(composer).toBeEnabled();

  await composer.fill("咳嗽三天");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText("咳嗽三天")).toBeVisible();
  await expect(page.getByRole("list").getByText("你好", { exact: true })).toBeVisible();
  // turn 结束后：总结为默认 tab；过程里 reasoning / trailing tool 各成折叠段
  await page.getByRole("tab", { name: "过程" }).click();
  const processTriggers = page.getByRole("button", { name: /\d+ 个步骤/ });
  await expect(processTriggers).toHaveCount(2);
  await processTriggers.nth(0).click();
  await page.getByRole("button", { name: "Thinking" }).click();
  await expect(page.getByText("先看")).toBeVisible();
  await processTriggers.nth(1).click();
  // 展开步骤后 tool 默认收起，须再点才见详情
  const readCard = page.getByRole("button", { name: /Read/ });
  await expect(readCard).toBeVisible();
  await expect(readCard).toHaveAttribute("aria-expanded", "false");
  await readCard.click();
  await expect(page.getByText("病历")).toBeVisible();
});

test("外部 SDK 过程卡：解包后的 AgentUp 专用卡与协助 tab", async ({ page }) => {
  await installRuntime(page, { prompt: "sdk-process" });
  await signIn(page);
  await startAgent(page, "呼吸科医生");
  const composer = page.getByRole("textbox", { name: /^发送消息/ });
  await composer.fill("帮我查天气");
  await page.getByRole("button", { name: "发送" }).click();

  await expect(page.getByText("已找到 Weaty。", { exact: true })).toBeVisible();
  // 协助 tab：mcp__agentup__delegate_to_agent（触发器 aria 为「协助 Agent」）
  await expect(page.getByRole("tab", { name: "协助 Agent" })).toBeVisible();
  await page.getByRole("tab", { name: "过程" }).click();
  await expect(page.getByText("先搜一下专家花名册。", { exact: true })).toBeVisible();
  await expect(page.getByText("接下来委托气象员。", { exact: true })).toBeVisible();
  const processTriggers = page.getByRole("button", { name: /\d+ 个步骤/ });
  // agent_search + delegate 各成折叠段（旁白拆开）
  await expect(processTriggers).toHaveCount(3);
  for (let i = 0; i < 3; i += 1) await processTriggers.nth(i).click();
  // 解包后走专用卡，不再出现 DeferExecute / ToolSearch 壳
  await expect(page.getByRole("button", { name: /DeferExecuteTool/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /ToolSearch/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /搜索专家/ })).toBeVisible();
  // 委托 ToolCard 折叠钮（aria-expanded）；勿与摘要行头像「查看 Weaty」撞名
  await expect(
    page.getByRole("tabpanel").getByRole("button", {
      name: /Weaty|委托 Agent/,
      expanded: false,
    }),
  ).toBeVisible();
});

test("SDK 形 history 重载仍有总结/过程双 tab，总结无 toolDigest 长尾", async ({ page }) => {
  await installRuntime(page, {
    recruited: ["weather"],
    history: {
      weather: [
        { id: "user-sdk-0", role: "user", parts: [{ type: "text", text: "帮我查天气" }] },
        {
          id: "assistant-sdk-1",
          role: "assistant",
          metadata: { custom: { agentUpSummary: { textPartIndex: 0 } } },
          parts: [
            {
              type: "dynamic-tool",
              toolCallId: "sdk-d1",
              toolName: "mcp__agentup__delegate_to_agent",
              state: "output-available",
              input: { agent_id: "weather", brief: "查今天天气" },
              output:
                "Delegation completed.\ntask_id: task-hist-1\nagent: Weaty (weather)\nresult:\n阴转小雨",
            },
            { type: "text", text: "今天阴转小雨。", state: "done" },
          ],
        },
      ],
    },
  });
  const loaded = page.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      request.url().includes("/runtime/agents/weather/history?user_id=patient-a"),
  );
  await signIn(page);
  await conversationItem(page, "Weaty").click();
  await loaded;
  await expect(page.getByText("今天阴转小雨。", { exact: true })).toBeVisible();
  await expect(page.getByText("本轮用过的工具")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "总结" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "过程" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "协助 Agent" })).toBeVisible();
  await page.getByRole("tab", { name: "过程" }).click();
  await page.getByRole("button", { name: /\d+ 个步骤/ }).click();
  // 过程时间线里的委托 ToolCard（expanded 区分头像「查看 Weaty」；tabpanel 避开侧栏）
  await expect(
    page.getByRole("tabpanel").getByRole("button", {
      name: /Weaty|委托 Agent/,
      expanded: false,
    }),
  ).toBeVisible();
});

test("已招募的会话会读回本机聊天记录，续聊不会并入上一轮回复", async ({ page }) => {
  await installRuntime(page, {
    recruited: ["weather"],
    history: {
      weather: [
        { id: "user-0", role: "user", parts: [{ type: "text", text: "上海天气怎么样？" }] },
        {
          id: "assistant-1",
          role: "assistant",
          parts: [
            {
              type: "dynamic-tool",
              toolCallId: "call-1",
              toolName: "bash",
              state: "output-available",
              input: { command: "node check-weather.mjs 上海" },
              output: '{"city":"上海"}',
            },
            { type: "text", text: "上海今天晴，24°C。", state: "done" },
          ],
        },
      ],
    },
  });
  const loaded = page.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      request.url().includes("/runtime/agents/weather/history?user_id=patient-a"),
  );
  await signIn(page);
  await conversationItem(page, "Weaty").click();
  await loaded;
  await expect(page.getByText("上海天气怎么样？")).toBeVisible();
  await expect(page.getByText("上海今天晴，24°C。")).toBeVisible();
  await page.getByRole("tab", { name: "过程" }).click();
  await expect(page.getByRole("button", { name: /\d+ 个步骤/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^bash\b/i })).toHaveCount(0);
  await page.getByRole("button", { name: /\d+ 个步骤/ }).click();
  const bashCard = page.getByRole("button", { name: /^bash\b/i });
  await expect(bashCard).toBeVisible();
  await expect(bashCard).toHaveAttribute("aria-expanded", "false");
  await bashCard.click();
  // 展开体用 `$ ` 前缀，避开摘要行同名文案的 strict 命中
  await expect(page.getByText("$ node check-weather.mjs 上海")).toBeVisible();
  // 结果经 formatToolResult 美化，不保证单行紧凑串
  await expect(page.getByText(/"city"\s*:\s*"上海"/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: /^发送消息/ })).toBeDisabled();

  await syncAgent(page, "Weaty");
  const composer = page.getByRole("textbox", { name: /^发送消息/ });
  await expect(composer).toBeEnabled();
  await composer.fill("北京呢？");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByRole("list").getByText("你好", { exact: true })).toHaveCount(1);
  await expect(page.getByText("上海今天晴，24°C。")).toBeVisible();
  await composer.fill("广州呢？");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByRole("list").getByText("你好", { exact: true })).toHaveCount(2);

  await openMarket(page);
  await messagesNav(page).click();
  await expect(page.getByText("上海今天晴，24°C。")).toBeVisible();
});

test("mermaid 图渲染为图片后可预览并缩放", async ({ page }) => {
  const mermaidText = [
    "流程如下：",
    "",
    "```mermaid",
    "flowchart LR",
    "  A[开始] --> B[结束]",
    "```",
  ].join("\n");
  await installRuntime(page, {
    recruited: ["weather"],
    localVersions: { weather: 1 },
    history: {
      weather: [
        { id: "user-0", role: "user", parts: [{ type: "text", text: "画个图" }] },
        {
          id: "assistant-1",
          role: "assistant",
          parts: [{ type: "text", text: mermaidText, state: "done" }],
        },
      ],
    },
  });
  await signIn(page);
  await conversationItem(page, "Weaty").click();
  await expect(page.getByText("流程如下：")).toBeVisible();

  const diagram = page.locator(".aui-mermaid[data-rendered='true']");
  await expect(diagram).toBeVisible({ timeout: 15_000 });
  await expect(diagram.locator("img.aui-mermaid-img")).toBeVisible();

  await diagram.click();
  const preview = page.getByTestId("image-preview");
  await expect(preview).toBeVisible();
  await expect(preview.getByRole("img", { name: "Mermaid 图" })).toBeVisible();
  await expect(preview.getByText("100%")).toBeVisible();

  await preview.getByRole("button", { name: "放大" }).click();
  await expect(preview.getByText("125%")).toBeVisible();
  await preview.getByRole("button", { name: "缩小" }).click();
  await expect(preview.getByText("100%")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
});

test("对话设置里清空聊天后界面与侧栏预览一并消失", async ({ page }) => {
  await installRuntime(page, {
    recruited: ["weather"],
    localVersions: { weather: 1 },
    previews: { weather: "上海今天晴，24°C。" },
    history: {
      weather: [
        { id: "user-0", role: "user", parts: [{ type: "text", text: "上海天气怎么样？" }] },
        {
          id: "assistant-1",
          role: "assistant",
          parts: [{ type: "text", text: "上海今天晴，24°C。", state: "done" }],
        },
      ],
    },
  });
  await signIn(page);
  await conversationItem(page, "Weaty").click();
  await expect(page.getByText("上海天气怎么样？")).toBeVisible();
  await expect(page.getByText("上海今天晴，24°C。").first()).toBeVisible();

  await page.getByRole("button", { name: "会话菜单" }).click();
  await page.getByRole("menuitem", { name: "对话设置" }).click();
  await page.getByRole("button", { name: "清空聊天" }).click();
  const cleared = page.waitForRequest(
    (request) =>
      request.method() === "DELETE" &&
      request.url().includes("/runtime/agents/weather/history?user_id=patient-a"),
  );
  await page.getByRole("dialog", { name: "清空聊天？" }).getByRole("button", { name: "清空" }).click();
  await cleared;

  await expect(page.getByText("上海天气怎么样？")).toHaveCount(0);
  await expect(page.getByText("上海今天晴，24°C。")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "今天想让它做什么？" })).toBeVisible();
});

test("新对话后仍显示历史，并出现分隔标记", async ({ page }) => {
  await installRuntime(page, {
    recruited: ["weather"],
    localVersions: { weather: 1 },
    history: {
      weather: [
        { id: "user-0", role: "user", parts: [{ type: "text", text: "上海天气怎么样？" }] },
        {
          id: "assistant-1",
          role: "assistant",
          parts: [{ type: "text", text: "上海今天晴，24°C。", state: "done" }],
        },
      ],
    },
  });
  await signIn(page);
  await conversationItem(page, "Weaty").click();
  await expect(page.getByRole("heading", { name: "Weaty" })).toBeVisible();
  await expect(page.getByText("上海天气怎么样？")).toBeVisible();

  const composer = page.getByRole("textbox", { name: /^发送消息/ });
  await composer.fill("还想问下明天呢");

  await page.getByRole("button", { name: "新对话" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("checkbox", { name: "不再提醒" })).toBeVisible();
  await dialog.getByRole("checkbox", { name: "不再提醒" }).check();
  const cleared = page.waitForRequest(
    (request) => request.method() === "POST" && request.url().includes("/runtime/agents/weather/context"),
  );
  await dialog.getByRole("button", { name: "新对话" }).click();
  expect((await cleared).postDataJSON()).toMatchObject({ user_id: "patient-a" });

  await expect(page.getByText("上海天气怎么样？")).toBeVisible();
  await expect(page.getByText("上海今天晴，24°C。")).toBeVisible();
  await expect(page.getByRole("separator", { name: "新对话" })).toBeVisible();
  await expectComposerText(page, "还想问下明天呢");

  // 勾选「不再提醒」后再次点「新对话」应直接请求，不再弹窗。
  const clearedAgain = page.waitForRequest(
    (request) => request.method() === "POST" && request.url().includes("/runtime/agents/weather/context"),
  );
  await page.getByRole("button", { name: "新对话" }).click();
  await clearedAgain;
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("修改备注名后顶栏与侧栏显示备注名，原名仍可见", async ({ page }) => {
  await installRuntime(page, {
    recruited: ["weather"],
    localVersions: { weather: 1 },
    history: {
      weather: [
        { id: "user-0", role: "user", parts: [{ type: "text", text: "你好" }] },
        {
          id: "assistant-1",
          role: "assistant",
          parts: [{ type: "text", text: "你好，我是Weaty。", state: "done" }],
        },
      ],
    },
  });
  await signIn(page);
  await conversationItem(page, "Weaty").click();
  await expect(page.getByRole("heading", { name: "Weaty" })).toBeVisible();

  await page.getByRole("button", { name: "会话菜单" }).click();
  await page.getByRole("menuitem", { name: "对话设置" }).click();
  await expect(page.getByRole("button", { name: "关闭对话设置" })).toBeVisible();
  const saved = page.waitForRequest(
    (request) =>
      request.method() === "PUT" && request.url().includes("/runtime/agents/weather/remark"),
  );
  const remark = page.getByPlaceholder("输入备注名");
  await remark.fill("小天气");
  await remark.blur();
  expect((await saved).postDataJSON()).toMatchObject({ remark: "小天气" });

  await expect(page.getByRole("heading", { name: "小天气" })).toBeVisible();
  // 顶栏副文案仍带原名；侧栏主标题为备注名。
  await expect(page.getByText(/气象员 · Weaty/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^小天气/ })).toBeVisible();
});

test("会话顶栏⋯菜单可打开当前 Agent 资料卡片", async ({ page }) => {
  await installRuntime(page, {
    recruited: ["weather"],
    localVersions: { weather: 1 },
  });
  await signIn(page);
  await conversationItem(page, "Weaty").click();
  await expect(page.getByRole("heading", { name: "Weaty" })).toBeVisible();

  await page.getByRole("button", { name: "会话菜单" }).click();
  await page.getByRole("menuitem", { name: "查看资料" }).click();
  const dialog = page.getByRole("dialog", { name: "Weaty" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "去对话" })).toBeVisible();
});

test("会话顶栏解雇后侧栏移除该对话", async ({ page }) => {
  await installRuntime(page, {
    recruited: ["weather", "respiratory-doctor"],
    localVersions: { weather: 1, "respiratory-doctor": 1 },
  });
  await signIn(page);
  await conversationItem(page, "Weaty").click();
  await expect(page.getByRole("heading", { name: "Weaty" })).toBeVisible();

  await page.getByRole("button", { name: "会话菜单" }).click();
  await page.getByRole("menuitem", { name: "解雇" }).click();
  const dismissed = page.waitForRequest(
    (request) =>
      request.method() === "POST" && request.url().includes("/runtime/agents/weather/dismiss"),
  );
  await page.getByRole("dialog", { name: "确认解雇这个 Agent？" }).getByRole("button", { name: "解雇" }).click();
  expect((await dismissed).postDataJSON()).toMatchObject({ user_id: "patient-a" });

  await expect(page.getByRole("button", { name: "Weaty", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "小A" })).toBeVisible();
});

test("本机 Agent 顶栏解雇走 DELETE local（游客也可）", async ({ page }) => {
  await installRuntime(page, {
    locals: [
      {
        agent_id: "loc-browserassist",
        name: "浏览器操作助手",
        role: "网页操作",
        background: "测解雇",
      },
    ],
  });
  // 游客冷启动即可聊 local，勿强制登录
  await page.goto("/");
  await expect(page.getByRole("button", { name: "账号：游客" })).toBeVisible();
  await conversationItem(page, "浏览器操作助手").click();
  await expect(page.getByRole("heading", { name: "浏览器操作助手" })).toBeVisible();

  await page.getByRole("button", { name: "会话菜单" }).click();
  await page.getByRole("menuitem", { name: "解雇" }).click();
  const deleted = page.waitForRequest(
    (request) =>
      request.method() === "DELETE" &&
      request.url().includes("/runtime/agents/local/loc-browserassist"),
  );
  await page.getByRole("dialog", { name: "确认解雇这个 Agent？" }).getByRole("button", { name: "解雇" }).click();
  await deleted;

  await expect(page.getByRole("button", { name: "浏览器操作助手", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "小A" })).toBeVisible();
});

test("本机卡片与资料弹窗去对话会打开该 Agent 会话", async ({ page }) => {
  await installRuntime(page, {
    locals: [
      {
        agent_id: "loc-browserassist",
        name: "浏览器操作助手",
        role: "网页操作",
        background: "测去对话",
      },
    ],
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "账号：游客" })).toBeVisible();
  // 先停在私人助理，确认从 Agents 回来会切到目标 Agent
  await expect(page.getByRole("heading", { name: "小A" })).toBeVisible();

  await openAgents(page);
  await expect(page.getByRole("heading", { name: "本地助理" })).toBeVisible();
  const card = page.getByRole("article").filter({ hasText: "浏览器操作助手" });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "去对话" }).click();
  await expect(page).not.toHaveURL(/\/agents\//);
  await expect(page.getByRole("heading", { name: "浏览器操作助手" })).toBeVisible();

  // ⋯ 菜单「去对话」同效
  await openAgents(page);
  await card.getByRole("button", { name: "管理 浏览器操作助手" }).click();
  await page.getByRole("menuitem", { name: "去对话" }).click();
  await expect(page).not.toHaveURL(/\/agents\//);
  await expect(page.getByRole("heading", { name: "浏览器操作助手" })).toBeVisible();

  // 资料弹窗主 CTA 也是去对话
  await openAgents(page);
  await page.getByRole("button", { name: "查看 浏览器操作助手" }).click();
  const profile = page.getByRole("dialog");
  await expect(profile).toBeVisible();
  await expect(profile.getByRole("button", { name: "去对话" })).toBeVisible();
  await expect(profile.getByRole("button", { name: "编辑配置" })).toHaveCount(0);
  await profile.getByRole("button", { name: "去对话" }).click();
  await expect(page).not.toHaveURL(/\/agents\//);
  await expect(page.getByRole("heading", { name: "浏览器操作助手" })).toBeVisible();
});

test("解雇后再招募不会残留旧对话记录", async ({ page }) => {
  await installRuntime(page, {
    recruited: ["weather"],
    localVersions: { weather: 1 },
    history: {
      weather: [
        { id: "user-0", role: "user", parts: [{ type: "text", text: "上海天气怎么样？" }] },
        {
          id: "assistant-1",
          role: "assistant",
          parts: [{ type: "text", text: "上海今天晴，24°C。", state: "done" }],
        },
      ],
    },
  });
  await signIn(page);
  await conversationItem(page, "Weaty").click();
  await expect(page.getByText("上海天气怎么样？")).toBeVisible();

  await page.getByRole("button", { name: "会话菜单" }).click();
  await page.getByRole("menuitem", { name: "解雇" }).click();
  await page.getByRole("dialog", { name: "确认解雇这个 Agent？" }).getByRole("button", { name: "解雇" }).click();
  await expect(page.getByRole("button", { name: "Weaty", exact: true })).toHaveCount(0);

  await startAgent(page, "Weaty");
  await expect(page.getByText("上海天气怎么样？")).toHaveCount(0);
  await expect(page.getByText("上海今天晴，24°C。")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "今天想让它做什么？" })).toBeVisible();
});

test("没有配置模型时，会话在发送前提示前往设置", async ({ page }) => {
  await installRuntime(page, { prompt: "missing-model", modelConfigured: false });
  await signIn(page);
  await startAgent(page, "呼吸科医生");
  await expect(page.getByRole("textbox", { name: /^发送消息/ })).toBeDisabled();
  await expect(page.locator("p:visible").filter({ hasText: "先连接 AI 模型" })).toBeVisible();
  await page.locator("a:visible").filter({ hasText: "前往设置" }).click();
  await expect(page).toHaveURL(/\/settings\?section=provider$/);
});

test("未同步 Agent 的顶栏菜单显示更新红点，同步后清除", async ({ page }) => {
  await installRuntime(page, { recruited: ["respiratory-doctor"] });
  await signIn(page);
  await conversationItem(page, "呼吸科医生").click();
  await expect(page.getByRole("button", { name: "会话菜单（有可用更新）" })).toBeVisible();
  await syncAgent(page, "呼吸科医生");
  await expect(page.getByRole("heading", { name: "今天想让它做什么？" })).toBeVisible();
  await expect(page.getByRole("button", { name: "会话菜单", exact: true })).toBeVisible();
});

test("消息列表显示未读角标，选中后清除", async ({ page }) => {
  await installRuntime(page, {
    recruited: ["respiratory-doctor", "weather"],
    localVersions: { "respiratory-doctor": 1, weather: 1 },
    unread: { weather: 2 },
  });
  await signIn(page);
  // 侧栏 aria 现夹岗位：Weaty，气象员，2 条未读
  await expect(conversationItemWithStatus(page, "Weaty", "2 条未读")).toBeVisible();
  // 主导航角标与侧栏会话行汇总数一致（此处仅未读 2）。
  await expect(messagesNav(page)).toHaveAttribute("aria-label", /2 条未读/);
  await expect(messagesNav(page).locator("span").filter({ hasText: "2" })).toBeVisible();
  await conversationItemWithStatus(page, "Weaty", "2 条未读").click();
  await expect(conversationItem(page, "Weaty")).toBeVisible();
  await expect(conversationItemWithStatus(page, "Weaty", "2 条未读")).toHaveCount(0);
});

test("插话没接住时退回老路子：停下当前回复，并以新的用户消息另起一条", async ({ page }) => {
  await installRuntime(page, {
    prompt: "interruptible-fallback",
    recruited: ["respiratory-doctor"],
    localVersions: { "respiratory-doctor": 1 },
  });
  await signIn(page);
  await conversationItem(page, "呼吸科医生").click();
  const composer = page.getByRole("textbox", { name: /^发送消息/ });
  await composer.fill("先查全国");
  await page.getByRole("button", { name: "发送" }).click();

  await expect(page.getByText("先查全国")).toBeVisible();
  await expect(page.getByRole("button", { name: "停止回复" })).toBeVisible();
  await expect(page.getByRole("button", { name: "发送" })).toHaveCount(0);

  await composer.fill("只要北京");
  const send = page.getByRole("button", { name: "发送" });
  await expect(send).toBeVisible();
  await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0);

  await composer.fill("");
  await expect(page.getByRole("button", { name: "停止回复" })).toBeVisible();
  await expect(page.getByRole("button", { name: "发送" })).toHaveCount(0);

  await composer.fill("只要北京");
  await expect(send).toBeVisible();
  await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0);

  const followUp = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      request.url().includes("/agents/respiratory-doctor/prompt") &&
      (request.postData() ?? "").includes("只要北京"),
  );
  await send.click();
  expect((await followUp).postDataJSON()).toMatchObject({ text: "只要北京" });

  const thread = page.getByRole("list");
  await expect(thread.getByText("只要北京")).toBeVisible();
  await expect(thread.getByText("新回复", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0);
});

test("输出中发送新要求走插话（steer）：不停止当前轮，并在线程里显示插话", async ({ page }) => {
  await installRuntime(page, {
    prompt: "interruptible",
    recruited: ["respiratory-doctor"],
    localVersions: { "respiratory-doctor": 1 },
  });
  await signIn(page);
  await conversationItem(page, "呼吸科医生").click();
  const composer = page.getByRole("textbox", { name: /^发送消息/ });
  await composer.fill("先查全国");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByRole("button", { name: "停止回复" })).toBeVisible();

  // 回合还在跑：发新要求应走 /steer，而不是 /abort + 重发（.cursor/skills/agentup-sdk-adapter/references/follow-up.md）
  const aborts: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/abort")) aborts.push(request.url());
  });
  const steered = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      request.url().includes("/agents/respiratory-doctor/steer") &&
      (request.postData() ?? "").includes("只要北京"),
  );
  await composer.fill("只要北京");
  await page.getByRole("button", { name: "发送" }).click();
  await steered;

  expect(aborts).toHaveLength(0);
  // 插话不停止当前轮：停止键还在；用户气泡立刻出现（乐观插入，收口后再刷权威历史）
  await expect(page.getByRole("button", { name: "停止回复" })).toBeVisible();
  await expect(page.getByRole("list").getByText("只要北京")).toBeVisible();
});

test("stream 中切换会话或页面再回来，仍接回同一轮回复", async ({ page }) => {
  // Win UTM：切页 + poll「你好」接近默认 30s 墙钟
  test.setTimeout(60_000);
  await installRuntime(page, {
    prompt: "slow-stream",
    recruited: ["respiratory-doctor", "weather"],
    localVersions: { "respiratory-doctor": 1, weather: 1 },
  });
  let prompts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/agents\/[^/]+\/prompt$/.test(new URL(request.url()).pathname)) {
      prompts += 1;
    }
  });
  await signIn(page);
  await conversationItem(page, "呼吸科医生").click();
  const composer = page.getByRole("textbox", { name: /^发送消息/ });
  await composer.fill("咳嗽三天");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText("咳嗽三天")).toBeVisible();

  await conversationItem(page, "Weaty").click();
  // 侧栏 aria 现夹岗位：呼吸科医生，医生，正在回复
  await expect(conversationItemWithStatus(page, "呼吸科医生", "正在回复")).toBeVisible();
  await openMarket(page);
  await messagesNav(page).click();
  await conversationItem(page, "呼吸科医生").click();
  await expect(page.getByRole("heading", { name: "呼吸科医生", exact: true })).toBeVisible();

  // 旁路 / 历史任一处出现「你好」即可；不绑 role=list。Win 切回后偶发晚一拍，用 poll。
  await expect
    .poll(async () => page.getByText("你好", { exact: true }).count(), { timeout: 25_000 })
    .toBeGreaterThan(0);
  expect(prompts).toBe(1);
});
