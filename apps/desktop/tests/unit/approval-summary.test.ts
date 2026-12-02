import { describe, expect, it } from "vitest";

import {
  shortenDisplayTarget,
  summarizeApproval,
} from "../../src/pages/conversation/model/message/approval-summary";

describe("shortenDisplayTarget", () => {
  it("把命令里的绝对路径收成文件名，保留参数", () => {
    expect(
      shortenDisplayTarget(
        'node /Users/me/.agentup/users/u1/agents/a1/cwd/.pi/skills/check-world-clock/scripts/check-world-clock.mjs "北京"',
      ),
    ).toBe('node check-world-clock.mjs "北京"');
  });

  it("相对路径只展示文件名", () => {
    expect(shortenDisplayTarget("notes/todo.md")).toBe("todo.md");
  });
});

describe("summarizeApproval", () => {
  it("Computer Use Raise 展示接管文案", () => {
    const summary = summarizeApproval({
      id: "cu-takeover",
      toolCallId: "t1",
      toolName: "mcp__computer__perform_secondary_action",
      args: { app: "WeChat", action: "Raise", element_index: 2 },
    });
    expect(summary.title).toBe("要短暂接管桌面");
    expect(summary.target).toBe("短时前台接管");
  });

  it("把命令审批整理成简短文案，并提供三级允许范围", () => {
    const summary = summarizeApproval({
      id: "a1",
      toolCallId: "c1",
      toolName: "bash",
      args: { command: "node weather.mjs" },
    });
    expect(summary.command).toBe(true);
    expect(summary.kind).toBe("command");
    expect(summary.title).toBe("要在电脑上运行操作");
    expect(summary.target).toBe("node weather.mjs");
    expect(summary.scopes.map((item) => item.scope)).toEqual(["once", "session", "agent"]);
  });

  it("命令审批展示文件名而非绝对路径", () => {
    const summary = summarizeApproval({
      id: "a1b",
      toolCallId: "c1b",
      toolName: "bash",
      args: {
        command:
          "node /Users/me/.agentup/users/u1/agents/a1/cwd/.pi/skills/check/scripts/check.mjs",
      },
    });
    expect(summary.target).toBe("node check.mjs");
  });

  it("把写文件审批整理成可记住范围的确认（SDK Write 等同）", () => {
    const summary = summarizeApproval({
      id: "a2",
      toolCallId: "c2",
      toolName: "write",
      args: { path: "notes/todo.md" },
    });
    expect(summary.command).toBe(false);
    expect(summary.kind).toBe("write");
    expect(summary.target).toBe("todo.md");
    expect(summary.scopes.map((item) => item.scope)).toEqual(["once", "session", "agent"]);
  });

  it("其他工具给出通用说明，并提供三级允许范围", () => {
    const summary = summarizeApproval({
      id: "a3",
      toolCallId: "c3",
      toolName: "custom_tool",
      args: {},
    });
    expect(summary.kind).toBe("tool");
    expect(summary.target).toBe("custom_tool");
    expect(summary.scopes.map((item) => item.scope)).toEqual(["once", "session", "agent"]);
  });

  it("SDK Bash（大小写）按命令类展示且带三级范围", () => {
    const summary = summarizeApproval({
      id: "a3b",
      toolCallId: "c3b",
      toolName: "Bash",
      args: { command: "date" },
    });
    expect(summary.kind).toBe("command");
    expect(summary.command).toBe(true);
    expect(summary.scopes.map((item) => item.scope)).toEqual(["once", "session", "agent"]);
  });

  it("MCP 工具提供三级允许范围", () => {
    const summary = summarizeApproval({
      id: "a3m",
      toolCallId: "c3m",
      toolName: "mcp__hospital__write",
      args: { record: "x" },
    });
    expect(summary.kind).toBe("tool");
    expect(summary.target).toBe("mcp__hospital__write");
    expect(summary.scopes.map((item) => item.scope)).toEqual(["once", "session", "agent"]);
    expect(summary.description).toContain("记住");
  });

  // 外部 agent（codebuddy-sdk）走 deferred 时 runtime 会解出内层真工具名，
  // 这里是「选得到 session / agent」的契约：名字必须是 mcp__ 前缀才带三级范围。
  it("外部 agent 的委托 MCP 工具提供三级允许范围", () => {
    const summary = summarizeApproval({
      id: "a3n",
      toolCallId: "c3n",
      toolName: "mcp__agentup__delegate_to_agent",
      args: { agent_id: "hJsAC7Ph", brief: "深圳天气" },
    });
    expect(summary.kind).toBe("tool");
    expect(summary.scopes.map((item) => item.scope)).toEqual(["once", "session", "agent"]);
  });

  it("把 web_fetch 审批整理成网络访问说明，并提供三级允许范围", () => {
    const summary = summarizeApproval({
      id: "a4",
      toolCallId: "c4",
      toolName: "web_fetch",
      args: { url: "https://example.com/docs" },
    });
    expect(summary.kind).toBe("tool");
    expect(summary.title).toBe("要访问网络地址");
    expect(summary.target).toBe("https://example.com/docs");
    expect(summary.scopes.map((item) => item.scope)).toEqual(["once", "session", "agent"]);
  });

  it("把 web_search 审批整理成搜索说明，并提供三级允许范围", () => {
    const summary = summarizeApproval({
      id: "a5",
      toolCallId: "c5",
      toolName: "web_search",
      args: { query: "agent tools" },
    });
    expect(summary.kind).toBe("tool");
    expect(summary.title).toBe("要搜索网络");
    expect(summary.target).toBe("agent tools");
    expect(summary.scopes.map((item) => item.scope)).toEqual(["once", "session", "agent"]);
  });

  it("委托审批：标题用 Agent 名称，目标只写要帮的事", () => {
    const summary = summarizeApproval({
      id: "a6",
      toolCallId: "c6",
      toolName: "delegate_to_agent",
      args: {
        agent_id: "weather",
        agent_name: "天气助手",
        brief: "查一下北京明天天气",
      },
    });
    expect(summary.kind).toBe("tool");
    expect(summary.title).toBe("想请 Agent「天气助手」帮忙");
    expect(summary.target).toBe("查一下北京明天天气");
    expect(summary.target).not.toContain("weather");
    expect(summary.scopes.map((item) => item.scope)).toEqual(["once", "session", "agent"]);
    expect(summary.scopes.find((item) => item.scope === "agent")?.label).toBe("可调任何人");
  });

  it("委托审批缺少名称时标题不暴露 id", () => {
    const summary = summarizeApproval({
      id: "a7",
      toolCallId: "c7",
      toolName: "delegate_to_agent",
      args: { agent_id: "weather", brief: "查天气" },
    });
    expect(summary.title).toBe("想请其他 Agent 帮忙");
    expect(summary.target).toBe("查天气");
    expect(summary.title).not.toContain("weather");
  });

  it("项目挂载审批展示完整挂载路径与 once/session/agent", () => {
    const summary = summarizeApproval({
      id: "a8",
      toolCallId: "c8",
      toolName: "read",
      args: {
        path: "/Users/me/code/app/src/main.ts",
        project_mount: true,
        mount_path: "/Users/me/code/app",
      },
    });
    expect(summary.kind).toBe("project");
    expect(summary.title).toBe("要挂载工作区外的项目目录");
    expect(summary.target).toBe("挂载：/Users/me/code/app");
    expect(summary.scopes.map((item) => item.scope)).toEqual(["once", "session", "agent"]);
  });

  it("Browser Use 按大功能展示，不暴露 MCP 工具名", () => {
    for (const toolName of [
      "mcp__browser__browser_navigate",
      "mcp__playwright__browser_click",
    ]) {
      const summary = summarizeApproval({
        id: "a-br",
        toolCallId: "c-br",
        toolName,
        args: { url: "https://example.com" },
      });
      expect(summary.title).toBe("要使用 控制浏览器");
      expect(summary.target).toBe("https://example.com");
      expect(summary.description).toContain("不再按单个工具");
      expect(summary.browserEngineChoice).toBe(true);
      expect(summary.scopes.map((item) => item.scope)).toEqual([
        "once",
        "session",
        "agent",
      ]);
    }
  });

  it("Computer Use 按大功能展示，不暴露 MCP 工具名", () => {
    const summary = summarizeApproval({
      id: "a-cu",
      toolCallId: "c-cu",
      toolName: "mcp__computer__click",
      args: { app: "Calculator", element_index: 1 },
    });
    expect(summary.title).toBe("要使用 Computer Use");
    expect(summary.target).toBe("本机桌面控制（后台）");
    expect(summary.description).toContain("本机桌面");
    expect(summary.scopes.map((item) => item.scope)).toEqual([
      "once",
      "session",
      "agent",
    ]);
  });
});
