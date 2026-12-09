/** AskUser / SDK 过程卡等 SSE 片段。 */

/** 与 askUserChunks / attention.ask_users 共用，避免 pulse 与流内题目不一致。 */
export function askUserQuestions(multi: boolean): unknown[] {
  return multi
    ? [
        {
          question: "用哪个数据库？",
          context: "单区服务",
          options: [
            {
              title: "Postgres",
              description: "托管实例，适合多端共用，连接串放在本机配置里",
            },
            {
              title: "SQLite",
              description: "无额外基建，单文件即可，适合本机先跑通",
            },
          ],
          allowMultiple: false,
        },
        {
          question: "需要哪些能力？",
          options: [{ title: "搜索" }, { title: "写文件" }, { title: "联网" }],
          allowMultiple: true,
        },
      ]
    : [
        {
          question: "用哪个数据库？",
          context: "单区服务",
          options: [
            {
              title: "Postgres",
              description: "托管实例，适合多端共用，连接串放在本机配置里",
            },
            {
              title: "SQLite",
              description: "无额外基建，单文件即可，适合本机先跑通",
            },
          ],
          allowMultiple: false,
        },
      ];
}

export function askUserChunks(turn: string, askUserId: string, multi: boolean): unknown[] {
  const questions = askUserQuestions(multi);
  const toolCallId = `${turn}-call`;
  const inputJson = JSON.stringify({ questions });
  return [
    { type: "start", messageId: `${turn}-assistant` },
    { type: "start-step" },
    {
      type: "tool-input-start",
      toolCallId,
      toolName: "ask_user",
      dynamic: true,
    },
    {
      type: "tool-input-delta",
      toolCallId,
      inputTextDelta: inputJson.slice(0, Math.max(24, Math.floor(inputJson.length / 2))),
    },
    {
      type: "tool-input-delta",
      toolCallId,
      inputTextDelta: inputJson.slice(Math.max(24, Math.floor(inputJson.length / 2))),
    },
    {
      type: "tool-input-available",
      toolCallId,
      toolName: "ask_user",
      input: { questions },
      dynamic: true,
    },
    {
      type: "data-agentup-ask-user",
      data: {
        id: askUserId,
        toolCallId,
        questions,
      },
      transient: true,
    },
  ];
}

/** 模拟外部 SDK 回合：工具间旁白 + ToolSearch/DeferExecute 形参数（桌面 GenericTool 摘要）。 */
export function sdkProcessChunks(turn: string): object[] {
  // 模拟 translator 解包后的投影：无 ToolSearch / DeferExecute 壳，直接 AgentUp MCP
  const searchId = `${turn}-agent-search`;
  const delegateId = `${turn}-delegate`;
  return [
    { type: "start", messageId: `${turn}-assistant` },
    { type: "start-step" },
    { type: "text-start", id: `${turn}-text-1` },
    { type: "text-delta", id: `${turn}-text-1`, delta: "先搜一下专家花名册。" },
    { type: "text-end", id: `${turn}-text-1` },
    {
      type: "tool-input-available",
      toolCallId: searchId,
      toolName: "mcp__agentup__agent_search",
      input: { query: "weather 天气 气象" },
      dynamic: true,
    },
    {
      type: "tool-output-available",
      toolCallId: searchId,
      output: "Weaty (气象员)",
      dynamic: true,
    },
    { type: "text-start", id: `${turn}-text-2` },
    { type: "text-delta", id: `${turn}-text-2`, delta: "接下来委托气象员。" },
    { type: "text-end", id: `${turn}-text-2` },
    {
      type: "tool-input-available",
      toolCallId: delegateId,
      toolName: "mcp__agentup__delegate_to_agent",
      input: { agent_id: "weather", brief: "查今天天气" },
      dynamic: true,
    },
    {
      type: "data-agentup-delegation-started",
      data: {
        taskId: "task-sdk-1",
        toolCallId: delegateId,
        toAgentId: "weather",
        toAgentName: "Weaty",
        brief: "查今天天气",
        wait: false,
      },
    },
    {
      type: "tool-output-available",
      toolCallId: delegateId,
      output:
        "Delegation completed.\ntask_id: task-sdk-1\nagent: Weaty (weather)\nresult:\n阴转小雨",
      dynamic: true,
    },
    { type: "text-start", id: `${turn}-text-3` },
    { type: "text-delta", id: `${turn}-text-3`, delta: "已找到 Weaty。" },
    { type: "text-end", id: `${turn}-text-3` },
    {
      type: "data-agentup-summary",
      data: { textPartIndex: 2 },
    },
    { type: "finish-step" },
    { type: "finish" },
  ];
}

export function makeFollowUp(text: string): { id: string; text: string; created_at: number } {
  return { id: `fu-${Date.now()}-${Math.random().toString(16).slice(2)}`, text, created_at: Date.now() };
}

