/**
 * 回归：Web pull_history / Desktop 刷新不得在未 Approve 时放行 bash。
 *
 * 复现链（曾在天气员会话出现）：
 * 1) tool_call 进 ApprovalBroker.request，UI 出 Approve Dock
 * 2) 读历史 projectSession 把悬空 bash 落盘写成 interrupted
 * 3) listPending → sweepSettled → resolve(undefined)
 * 4) extension 把 undefined 当放行 → 工具自动跑完
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";

import { startLocalServer } from "../src/local/server.js";
import { ApprovalBroker, createApprovalExtension } from "../src/session/hitl/approval/index.js";
import { INTERRUPTED_TOOL_RESULT, readHistory } from "../src/session/history/history.js";
import { hasDanglingToolCall, hasSettledToolCall } from "../src/session/hitl/repair.js";

const assistantBase = {
  api: "openai-completions",
  provider: "ollama",
  model: "qwen3:0.6b",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  timestamp: 0,
};

async function bindToolHandler(broker: ApprovalBroker, userId: string, agentId: string) {
  let handler:
    | ((event: Record<string, unknown>, context: { signal?: AbortSignal }) => Promise<unknown>)
    | undefined;
  const extension = createApprovalExtension(broker, userId, agentId);
  await extension({
    on(event: string, value: typeof handler) {
      if (event === "tool_call") handler = value;
      return vi.fn();
    },
  } as never);
  return handler!;
}

it("readHistory during pending approval keeps bash dangling and does not auto-allow", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-appr-pending-read-"));
  const userId = "Dd9mDQM9";
  const agentId = "EtcV7LGx";
  const visitRoot = path.join(root, "users", userId, "agents", agentId);
  const cwd = path.join(visitRoot, "cwd");
  const sessions = path.join(visitRoot, "sessions");
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(sessions, { recursive: true });

  try {
    const manager = SessionManager.create(cwd, sessions);
    manager.appendMessage({
      role: "user",
      content: "成都天气",
      timestamp: Date.now(),
    } as never);
    manager.appendMessage({
      ...assistantBase,
      role: "assistant",
      stopReason: "toolUse",
      content: [
        {
          type: "toolCall",
          id: "bash-weather",
          name: "bash",
          arguments: { command: "node check-weather.mjs 成都" },
        },
      ],
    } as never);

    const broker = new ApprovalBroker(root);
    const handler = await bindToolHandler(broker, userId, agentId);
    const pending = handler(
      {
        type: "tool_call",
        toolCallId: "bash-weather",
        toolName: "bash",
        input: { command: "node check-weather.mjs 成都" },
      },
      { signal: undefined },
    );
    await Promise.resolve();
    expect(broker.listPending(userId)).toHaveLength(1);
    expect(hasDanglingToolCall(root, userId, agentId, "bash-weather")).toBe(true);

    // Web pull_history / Desktop 刷新：只投影，不得落盘 interrupted
    const history = await readHistory(root, userId, agentId);
    expect(hasDanglingToolCall(root, userId, agentId, "bash-weather")).toBe(true);
    expect(hasSettledToolCall(root, userId, agentId, "bash-weather")).toBe(false);
    expect(broker.listPending(userId)).toHaveLength(1);
    // UI 可显示中断态，但盘上仍悬空，审批继续等用户
    expect(history.at(-1)?.parts).toMatchObject([
      {
        type: "dynamic-tool",
        toolCallId: "bash-weather",
        toolName: "bash",
        state: "output-available",
        output: INTERRUPTED_TOOL_RESULT,
      },
    ]);

    const id = broker.listPending(userId)[0]!.id;
    expect(broker.decide(id, true, "once")).toBe(true);
    await expect(pending).resolves.toBeUndefined();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("HTTP GET history while approval pending keeps attention approval (Web pull_history path)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-appr-http-hist-"));
  const userId = "Dd9mDQM9";
  const agentId = "EtcV7LGx";
  const visitRoot = path.join(root, "users", userId, "agents", agentId);
  const cwd = path.join(visitRoot, "cwd");
  const sessions = path.join(visitRoot, "sessions");
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(sessions, { recursive: true });

  const manager = SessionManager.create(cwd, sessions);
  manager.appendMessage({
    role: "user",
    content: "上海天气",
    timestamp: Date.now(),
  } as never);
  manager.appendMessage({
    ...assistantBase,
    role: "assistant",
    stopReason: "toolUse",
    content: [
      {
        type: "toolCall",
        id: "bash-http",
        name: "bash",
        arguments: { command: "node check-weather.mjs 上海" },
      },
    ],
  } as never);

  // 先写入盘上 pending（模拟进程内等待；新 server 会 restore 为 orphan）
  const seed = new ApprovalBroker(root);
  void seed.request({
    userId,
    agentId,
    toolCallId: "bash-http",
    toolName: "bash",
    args: { command: "node check-weather.mjs 上海" },
  });
  await Promise.resolve();
  expect(seed.listPending(userId)).toHaveLength(1);

  const local = await startLocalServer({
    backendUrl: "http://127.0.0.1:9",
    userDataRoot: root,
    host: "127.0.0.1",
    port: 0,
  });
  const headers = { authorization: "Bearer token" };
  try {
    // Web pull_history / Desktop 刷新历史
    const hist = await fetch(
      `${local.url}/agents/${agentId}/history?user_id=${encodeURIComponent(userId)}`,
      { headers },
    );
    expect(hist.status).toBe(200);
    expect(hasDanglingToolCall(root, userId, agentId, "bash-http")).toBe(true);

    const attention = await fetch(
      `${local.url}/attention?user_id=${encodeURIComponent(userId)}`,
      { headers },
    );
    expect(attention.status).toBe(200);
    const body = (await attention.json()) as {
      approvals: Array<{ tool_call_id?: string; tool_name?: string }>;
    };
    expect(body.approvals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool_call_id: "bash-http",
          tool_name: "bash",
        }),
      ]),
    );
  } finally {
    await local.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
