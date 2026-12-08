import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, it, vi } from "vitest";

import { readState } from "../src/local/user/state.js";
import { ApprovalBroker, createApprovalExtension } from "../src/session/hitl/approval/index.js";

async function bindToolHandler(broker: ApprovalBroker, userId = "patient", agentId = "agent") {
  let handler: ((event: Record<string, unknown>, context: { signal?: AbortSignal }) => Promise<unknown>) | undefined;
  const extension = createApprovalExtension(broker, userId, agentId);
  await extension({
    on(event: string, value: typeof handler) {
      if (event === "tool_call") handler = value;
      return vi.fn();
    },
  } as never);
  return handler!;
}

it("lets read-only tools run and asks once for dangerous tools", async () => {
  const broker = new ApprovalBroker();
  const handler = await bindToolHandler(broker);

  expect(await handler({ type: "tool_call", toolCallId: "read-1", toolName: "read", input: { path: "a" } }, { signal: undefined })).toBeUndefined();

  const seen = vi.fn();
  broker.subscribe((request) => {
    seen(request);
    broker.decide(request.id, false);
  });
  await expect(handler({ type: "tool_call", toolCallId: "bash-1", toolName: "bash", input: { command: "pwd" } }, { signal: undefined }))
    .resolves.toEqual({ block: true, reason: "用户拒绝了这次工具调用" });
  expect(seen).toHaveBeenCalledWith(expect.objectContaining({
    userId: "patient",
    agentId: "agent",
    toolName: "bash",
  }));
});

it("lets mcp resource list/read tools run without approval", async () => {
  const broker = new ApprovalBroker();
  const handler = await bindToolHandler(broker);
  const seen = vi.fn();
  broker.subscribe(seen);
  for (const toolName of [
    "read_mcp_resource",
    "list_mcp_resources",
    "list_mcp_resource_templates",
  ]) {
    await expect(
      handler({ type: "tool_call", toolCallId: toolName, toolName, input: {} }, { signal: undefined }),
    ).resolves.toBeUndefined();
  }
  expect(seen).not.toHaveBeenCalled();
});

it("lets host agentup MCP run like builtins, still asks for platform capabilities and third-party MCP", async () => {
  const broker = new ApprovalBroker();
  const handler = await bindToolHandler(broker);
  const seen = vi.fn();
  broker.subscribe((request) => {
    seen(request);
    broker.decide(request.id, false);
  });

  // 宿主 agentup（委托除外）与内建同性质：免审
  for (const toolName of [
    "mcp__agentup__agent_search",
    "mcp__agentup__present_preview",
    "mcp__agentup__check_delegation",
  ]) {
    await expect(
      handler({ type: "tool_call", toolCallId: toolName, toolName, input: {} }, { signal: undefined }),
    ).resolves.toBeUndefined();
  }
  expect(seen).not.toHaveBeenCalled();

  // Browser Use / Computer Use：大功能须审批（拒绝）
  for (const toolName of [
    "mcp__playwright__browser_navigate",
    "mcp__browser__browser_click",
    "mcp__computer__click",
  ]) {
    seen.mockClear();
    await expect(
      handler(
        {
          type: "tool_call",
          toolCallId: toolName,
          toolName,
          input: toolName.startsWith("mcp__computer__")
            ? { app: "Calculator", element_index: 1 }
            : {},
        },
        { signal: undefined },
      ),
    ).resolves.toEqual({ block: true, reason: "用户拒绝了这次工具调用" });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName,
        allowKey: toolName.startsWith("mcp__computer__")
          ? "capability:computer-use"
          : "capability:browser-use",
      }),
    );
  }

  // 用户 mcp.json 第三方 MCP 仍须审批
  seen.mockClear();
  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "hospital-1",
        toolName: "mcp__hospital__write",
        input: { record: "a" },
      },
      { signal: undefined },
    ),
  ).resolves.toEqual({ block: true, reason: "用户拒绝了这次工具调用" });
  expect(seen).toHaveBeenCalledTimes(1);

  // 委托（含 MCP 全名）仍与裸名 delegate_to_agent 一样要审
  seen.mockClear();
  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "delegate-mcp-1",
        toolName: "mcp__agentup__delegate_to_agent",
        input: { agent_id: "specialist" },
      },
      { signal: undefined },
    ),
  ).resolves.toEqual({ block: true, reason: "用户拒绝了这次工具调用" });
  expect(seen).toHaveBeenCalledWith(
    expect.objectContaining({ toolName: "mcp__agentup__delegate_to_agent" }),
  );
});

it("Browser Use allow with browserEngine writes runtime choice file", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-browser-engine-appr-"));
  const broker = new ApprovalBroker(root);
  const handler = await bindToolHandler(broker);
  broker.subscribe((request) => {
    broker.decide(request.id, true, "once", { browserEngine: "system" });
  });
  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "br-engine-1",
        toolName: "mcp__browser__browser_navigate",
        input: { url: "https://example.com" },
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  const { readBrowserEngineChoice } = await import("../src/session/mcp/browser-engine-choice.js");
  expect(readBrowserEngineChoice(root)).toBe("system");
});

it("once-scoped Browser Use allow still covers later browser/playwright tools in this session", async () => {
  // 主按钮 historically 发 once；大功能键须晋升为 session，否则每步再弹审
  const broker = new ApprovalBroker();
  const handler = await bindToolHandler(broker);
  const seen = vi.fn();
  broker.subscribe((request) => {
    seen(request);
    broker.decide(request.id, true, "once");
  });

  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "br-once-1",
        toolName: "mcp__browser__browser_navigate",
        input: { url: "https://example.com" },
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  expect(seen).toHaveBeenCalledTimes(1);

  seen.mockClear();
  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "br-once-2",
        toolName: "mcp__browser__browser_click",
        input: { element: "Submit" },
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "pw-once-1",
        toolName: "mcp__playwright__browser_navigate",
        input: { url: "http://127.0.0.1:4173" },
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  expect(seen).not.toHaveBeenCalled();
});

it("session-scoped Browser Use allow covers playwright and browser tools together", async () => {
  const broker = new ApprovalBroker();
  const handler = await bindToolHandler(broker);
  const seen = vi.fn();
  broker.subscribe((request) => {
    seen(request);
    broker.decide(request.id, true, "session");
  });

  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "br-1",
        toolName: "mcp__browser__browser_navigate",
        input: { url: "https://example.com" },
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  expect(seen).toHaveBeenCalledTimes(1);

  // 同能力下另一 MCP（playwright）与另一工具：不再弹审
  seen.mockClear();
  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "pw-1",
        toolName: "mcp__playwright__browser_navigate",
        input: { url: "http://127.0.0.1:4173" },
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "br-2",
        toolName: "mcp__browser__browser_click",
        input: { element: "Submit" },
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  expect(seen).not.toHaveBeenCalled();

  // Computer Use 仍独立要审
  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "cu-1",
        toolName: "mcp__computer__click",
        input: { app: "Calculator", element_index: 1 },
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  expect(seen).toHaveBeenCalledTimes(1);
  expect(seen).toHaveBeenCalledWith(
    expect.objectContaining({ allowKey: "capability:computer-use" }),
  );
});

it("session-scoped Computer Use allow covers all computer tools", async () => {
  const broker = new ApprovalBroker();
  const handler = await bindToolHandler(broker);
  const seen = vi.fn();
  broker.subscribe((request) => {
    seen(request);
    broker.decide(request.id, true, "session");
  });

  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "cu-1",
        toolName: "mcp__computer__click",
        input: { app: "Calculator", element_index: 1 },
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  expect(seen).toHaveBeenCalledTimes(1);

  seen.mockClear();
  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "cu-2",
        toolName: "mcp__computer__screenshot",
        input: {},
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "cu-3",
        toolName: "mcp__computer__type",
        input: { text: "42" },
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  expect(seen).not.toHaveBeenCalled();
  expect(broker.allowsTool("patient", "agent", "mcp__computer__apps")).toBe(true);
});

it("Raise / global 另需 computer-use-takeover，同意后写接管旗标", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-cu-takeover-"));
  try {
    const broker = new ApprovalBroker(root);
    const handler = await bindToolHandler(broker);
    const seen = vi.fn();
    broker.subscribe((request) => {
      seen(request);
      broker.decide(request.id, true, "session");
    });

    // 先放行普通 Computer Use
    await expect(
      handler(
        {
          type: "tool_call",
          toolCallId: "cu-base",
          toolName: "mcp__computer__click",
          input: { app: "Notes", element_index: 1 },
        },
        { signal: undefined },
      ),
    ).resolves.toBeUndefined();
    expect(seen).toHaveBeenCalledWith(
      expect.objectContaining({ allowKey: "capability:computer-use" }),
    );

    // Raise 另弹接管
    seen.mockClear();
    await expect(
      handler(
        {
          type: "tool_call",
          toolCallId: "cu-raise",
          toolName: "mcp__computer__perform_secondary_action",
          input: { app: "WeChat", action: "Raise", element_index: 2 },
        },
        { signal: undefined },
      ),
    ).resolves.toBeUndefined();
    expect(seen).toHaveBeenCalledWith(
      expect.objectContaining({ allowKey: "capability:computer-use-takeover" }),
    );
    expect(
      broker.allowsTool("patient", "agent", "mcp__computer__perform_secondary_action", {
        action: "Raise",
      }),
    ).toBe(true);
    expect(
      fs.readFileSync(path.join(root, "runtime", "computer-use.takeover"), "utf8").trim(),
    ).toBe("1");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("lets write, edit, web_fetch, todo, and get_local_time run without approval", async () => {
  const broker = new ApprovalBroker();
  const handler = await bindToolHandler(broker);
  const seen = vi.fn();
  broker.subscribe(seen);
  await expect(
    handler({ type: "tool_call", toolCallId: "write-1", toolName: "write", input: { path: "a" } }, { signal: undefined }),
  ).resolves.toBeUndefined();
  await expect(
    handler({ type: "tool_call", toolCallId: "edit-1", toolName: "edit", input: { path: "a" } }, { signal: undefined }),
  ).resolves.toBeUndefined();
  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "fetch-1",
        toolName: "web_fetch",
        input: { url: "https://example.com" },
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "todo-1",
        toolName: "todo",
        input: { action: "add", text: "写测试" },
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  await expect(
    handler(
      { type: "tool_call", toolCallId: "clock-1", toolName: "get_local_time", input: {} },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  expect(seen).not.toHaveBeenCalled();
});

it("lets session-scoped command allow skip later bash approvals for the same agent", async () => {
  const broker = new ApprovalBroker();
  const handler = await bindToolHandler(broker);
  const seen = vi.fn();
  broker.subscribe((request) => {
    seen(request);
    broker.decide(request.id, true, "session");
  });

  await expect(
    handler({ type: "tool_call", toolCallId: "bash-1", toolName: "bash", input: { command: "pwd" } }, { signal: undefined }),
  ).resolves.toBeUndefined();
  await expect(
    handler({ type: "tool_call", toolCallId: "bash-2", toolName: "bash", input: { command: "ls" } }, { signal: undefined }),
  ).resolves.toBeUndefined();
  expect(seen).toHaveBeenCalledTimes(1);
});

it("clears session-scoped command allow for an agent", async () => {
  const broker = new ApprovalBroker();
  const handler = await bindToolHandler(broker);
  broker.subscribe((request) => broker.decide(request.id, true, "session"));
  await handler({ type: "tool_call", toolCallId: "bash-1", toolName: "bash", input: { command: "pwd" } }, { signal: undefined });
  broker.clearSessionAllow("patient", "agent");

  const seen = vi.fn();
  broker.subscribe((request) => {
    seen(request);
    broker.decide(request.id, true);
  });
  await expect(
    handler({ type: "tool_call", toolCallId: "bash-2", toolName: "bash", input: { command: "ls" } }, { signal: undefined }),
  ).resolves.toBeUndefined();
  expect(seen).toHaveBeenCalledTimes(1);
});

it("keeps agent-scoped command allow after session allow is cleared", async () => {
  const broker = new ApprovalBroker();
  const handler = await bindToolHandler(broker);
  const seen = vi.fn();
  broker.subscribe((request) => {
    seen(request);
    broker.decide(request.id, true, "agent");
  });

  await expect(
    handler({ type: "tool_call", toolCallId: "bash-1", toolName: "bash", input: { command: "pwd" } }, { signal: undefined }),
  ).resolves.toBeUndefined();
  broker.clearSessionAllow("patient", "agent");
  await expect(
    handler({ type: "tool_call", toolCallId: "bash-2", toolName: "bash", input: { command: "ls" } }, { signal: undefined }),
  ).resolves.toBeUndefined();
  expect(seen).toHaveBeenCalledTimes(1);
});

it("persists session and agent command allow in state.json", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-approval-state-"));
  const broker = new ApprovalBroker(root);
  const handler = await bindToolHandler(broker);
  const unsubSession = broker.subscribe((request) => broker.decide(request.id, true, "session"));
  await handler({ type: "tool_call", toolCallId: "bash-1", toolName: "bash", input: { command: "pwd" } }, { signal: undefined });
  expect(readState(root, "patient").commandAllow).toEqual({ agent: "session" });
  unsubSession();

  // 同一次对话跨「进程重启」：新 broker 读盘仍跳过审批。
  const restored = new ApprovalBroker(root);
  const restoredHandler = await bindToolHandler(restored);
  const seen = vi.fn();
  restored.subscribe(seen);
  await expect(
    restoredHandler(
      { type: "tool_call", toolCallId: "bash-1b", toolName: "bash", input: { command: "pwd" } },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  expect(seen).not.toHaveBeenCalled();

  restored.clearSessionAllow("patient", "agent");
  expect(readState(root, "patient").commandAllow).toEqual({});

  const again = new ApprovalBroker(root);
  const againHandler = await bindToolHandler(again);
  again.subscribe((request) => again.decide(request.id, true, "agent"));
  await againHandler({ type: "tool_call", toolCallId: "bash-2", toolName: "bash", input: { command: "ls" } }, { signal: undefined });
  expect(readState(root, "patient").commandAllow).toEqual({ agent: "agent" });
  again.clearSessionAllow("patient", "agent");
  expect(readState(root, "patient").commandAllow).toEqual({ agent: "agent" });
});

it("lets session-scoped mcp allow skip later calls for the same tool", async () => {
  const broker = new ApprovalBroker();
  const handler = await bindToolHandler(broker);
  const seen = vi.fn();
  broker.subscribe((request) => {
    seen(request);
    broker.decide(request.id, true, "session");
  });

  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "mcp-1",
        toolName: "mcp__hospital__write",
        input: { record: "a" },
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "mcp-2",
        toolName: "mcp__hospital__write",
        input: { record: "b" },
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  expect(seen).toHaveBeenCalledTimes(1);

  const other = vi.fn();
  broker.subscribe((request) => {
    other(request);
    broker.decide(request.id, true, "once");
  });
  await expect(
    handler(
      {
        type: "tool_call",
        toolCallId: "mcp-3",
        toolName: "mcp__hospital__read",
        input: {},
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  expect(other).toHaveBeenCalledTimes(1);
});

it("persists session and agent mcp allow in state.json and restores after restart", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-approval-mcp-"));
  const broker = new ApprovalBroker(root);
  const handler = await bindToolHandler(broker);
  const unsub = broker.subscribe((request) => broker.decide(request.id, true, "agent"));
  await handler(
    {
      type: "tool_call",
      toolCallId: "mcp-1",
      toolName: "mcp__hospital__write",
      input: {},
    },
    { signal: undefined },
  );
  unsub();
  expect(readState(root, "patient").toolAllow).toEqual({
    agent: { "mcp__hospital__write": "agent" },
  });

  const restored = new ApprovalBroker(root);
  const restoredHandler = await bindToolHandler(restored);
  const seen = vi.fn();
  restored.subscribe(seen);
  await expect(
    restoredHandler(
      {
        type: "tool_call",
        toolCallId: "mcp-2",
        toolName: "mcp__hospital__write",
        input: {},
      },
      { signal: undefined },
    ),
  ).resolves.toBeUndefined();
  expect(seen).not.toHaveBeenCalled();

  restored.clearSessionAllow("patient", "agent");
  expect(readState(root, "patient").toolAllow).toEqual({
    agent: { "mcp__hospital__write": "agent" },
  });
});

it("releases a pending approval when the prompt is aborted", async () => {
  const broker = new ApprovalBroker();
  const controller = new AbortController();
  let id = "";
  broker.subscribe((request) => {
    id = request.id;
    controller.abort();
  });
  // abort → false（拒绝），绝不能 undefined（旧语义会被 extension 当成放行）
  await expect(broker.request({
    userId: "patient",
    agentId: "agent",
    toolCallId: "call-1",
    toolName: "mcp__hospital__write",
    args: {},
  }, controller.signal)).resolves.toBe(false);
  expect(broker.decide(id, true)).toBe(false);
});

it("blocks the tool when approval wait is aborted before the user decides", async () => {
  const broker = new ApprovalBroker();
  const handler = await bindToolHandler(broker);
  const controller = new AbortController();
  broker.subscribe(() => {
    controller.abort();
  });
  await expect(
    handler(
      { type: "tool_call", toolCallId: "bash-abort", toolName: "bash", input: { command: "pwd" } },
      { signal: controller.signal },
    ),
  ).resolves.toEqual({ block: true, reason: "用户拒绝了这次工具调用" });
});

it("sweepSettled resolves false so a mid-wait heal cannot auto-allow bash", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-appr-sweep-"));
  try {
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");
    const visitRoot = path.join(root, "users", "patient", "agents", "weather");
    const cwd = path.join(visitRoot, "cwd");
    const sessionDir = path.join(visitRoot, "sessions");
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });
    const manager = SessionManager.create(cwd, sessionDir);
    manager.appendMessage({
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "bash-live",
          name: "bash",
          arguments: { command: "pwd" },
        },
      ],
      stopReason: "toolUse",
      timestamp: Date.now(),
    } as never);

    const broker = new ApprovalBroker(root);
    const handler = await bindToolHandler(broker, "patient", "weather");
    const pending = handler(
      {
        type: "tool_call",
        toolCallId: "bash-live",
        toolName: "bash",
        input: { command: "pwd" },
      },
      { signal: undefined },
    );
    // 等 request 入队（subscribe 同步后 handler 仍在 await）
    await Promise.resolve();
    expect(broker.listPending("patient")).toHaveLength(1);
    // 模拟旧 projectSession 误愈合：先写 toolResult，再 listPending→sweepSettled
    manager.appendMessage({
      role: "toolResult",
      toolCallId: "bash-live",
      toolName: "bash",
      content: [{ type: "text", text: "Tool call interrupted: the app exited before the tool finished." }],
      isError: false,
      timestamp: Date.now(),
    } as never);
    expect(broker.listPending("patient")).toEqual([]);
    await expect(pending).resolves.toEqual({
      block: true,
      reason: "用户拒绝了这次工具调用",
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("listing pending for PA must not decide(true) a weather approval still waiting", async () => {
  const broker = new ApprovalBroker();
  const weatherPending = broker.request({
    userId: "u1",
    agentId: "weather",
    toolCallId: "bash-w",
    toolName: "bash",
    args: { command: "curl wttr.in" },
  });
  await Promise.resolve();
  expect(broker.listPending("u1")).toHaveLength(1);
  // 切到私人助理开聊会 listPending / pendingToolCallIds（整用户扫）——不得放行天气员
  expect(broker.pendingToolCallIds("u1", "personal-assistant").size).toBe(0);
  expect(broker.listPending("u1").map((r) => r.agentId)).toEqual(["weather"]);
  expect(broker.pendingToolCallIds("u1", "weather").has("bash-w")).toBe(true);
  // 仍在等：Promise 未 settle
  let settled = false;
  void weatherPending.then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(broker.decide(broker.listPending("u1")[0]!.id, false, "once")).toBe(true);
  await expect(weatherPending).resolves.toBe(false);
});

it("persists opaque SDK tools by allowKey and does not cross template ids", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-sdk-allow-"));
  try {
    const broker = new ApprovalBroker(root);
    broker.subscribe((request) => broker.decide(request.id, true, "session"));

    await expect(
      broker.request({
        userId: "patient",
        agentId: "pa",
        toolCallId: "bash-1",
        toolName: "Bash",
        allowKey: "codebuddy-sdk/Bash",
        args: { command: "date" },
      }),
    ).resolves.toBe(true);

    expect(readState(root, "patient").toolAllow).toEqual({
      pa: { "codebuddy-sdk/Bash": "session" },
    });
    expect(broker.allowsTool("patient", "pa", "codebuddy-sdk/Bash")).toBe(true);
    // 另一 template 同名不串权
    expect(broker.allowsTool("patient", "pa", "claude-sdk/Bash")).toBe(false);
    // 裸名也不命中（不做 Bash→bash 映射）
    expect(broker.allowsTool("patient", "pa", "Bash")).toBe(false);
    expect(broker.allowsCommand("patient", "pa")).toBe(false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("externalToolAllowKey namespaces vendor tools but leaves MCP alone", async () => {
  const { externalToolAllowKey, sdkToolAllowKey } = await import("../src/session/hitl/approval/tools.js");
  expect(sdkToolAllowKey("codebuddy-sdk", "Bash")).toBe("codebuddy-sdk/Bash");
  expect(externalToolAllowKey("codebuddy-sdk", "Bash")).toBe("codebuddy-sdk/Bash");
  expect(externalToolAllowKey("codebuddy-sdk", "mcp__agentup__delegate_to_agent")).toBe(
    "mcp__agentup__delegate_to_agent",
  );
  expect(externalToolAllowKey("codebuddy-sdk", "delegate_to_agent")).toBe("delegate_to_agent");
  expect(externalToolAllowKey(undefined, "Bash")).toBe("Bash");
});
