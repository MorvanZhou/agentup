import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE = path.resolve(HERE, "../src/session/mcp/computer-theater/mcp-bridge.mjs");
const MOCK = path.resolve(HERE, "fixtures/computer-mcp-upstream-mock.mjs");

const children: ChildProcessWithoutNullStreams[] = [];

afterEach(() => {
  for (const child of children.splice(0)) {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
});

function writeMessage(proc: ChildProcessWithoutNullStreams, message: unknown) {
  proc.stdin.write(`${JSON.stringify(message)}\n`);
}

function readMessages(
  proc: ChildProcessWithoutNullStreams,
  count: number,
  timeoutMs = 10000,
): Promise<any[]> {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const out: any[] = [];
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timeout waiting for ${count} messages, got ${out.length}`));
    }, timeoutMs);

    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        const newline = buf.indexOf(0x0a);
        if (newline < 0) break;
        const line = buf.subarray(0, newline).toString("utf8").replace(/\r$/, "");
        buf = buf.subarray(newline + 1);
        if (!line.trim()) continue;
        out.push(JSON.parse(line));
        if (out.length >= count) {
          cleanup();
          resolve(out);
          return;
        }
      }
    };

    const onExit = (code: number | null) => {
      cleanup();
      reject(new Error(`bridge exited early code=${code}`));
    };

    const cleanup = () => {
      clearTimeout(timer);
      proc.stdout.off("data", onData);
      proc.off("exit", onExit);
    };

    proc.stdout.on("data", onData);
    proc.on("exit", onExit);
  });
}

function startBridge(env: Record<string, string>) {
  const callLog = path.join(os.tmpdir(), `agentup-computer-mock-log-${process.pid}-${Date.now()}.jsonl`);
  fs.writeFileSync(callLog, "");
  const bridge = spawn(process.execPath, [BRIDGE], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      AGENTUP_COMPUTER_UPSTREAM_COMMAND: process.execPath,
      AGENTUP_COMPUTER_UPSTREAM_ARGS_JSON: JSON.stringify([MOCK]),
      AGENTUP_COMPUTER_FORCE_SKY: "1",
      // 测试用：跳过真实 open/pbcopy，避免依赖本机是否装了目标 App
      AGENTUP_COMPUTER_MOCK_ACTIVATE: "1",
      MOCK_CALL_LOG: callLog,
      ...env,
    },
  });
  children.push(bridge);
  return { bridge, callLog };
}

async function handshake(bridge: ChildProcessWithoutNullStreams) {
  writeMessage(bridge, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test", version: "0.0.0" },
    },
  });
  const initMsgs = await readMessages(bridge, 1);
  expect(initMsgs[0]?.result?.serverInfo?.name).toBe("mock-computer-upstream");
  writeMessage(bridge, { jsonrpc: "2.0", method: "notifications/initialized" });
}

function readCallLog(callLog: string): Array<{ name: string; arguments: Record<string, unknown> }> {
  return fs
    .readFileSync(callLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

it("默认不 park；仅升 click_method=sky_click（工具名仍是 click）", async () => {
  const { bridge, callLog } = startBridge({});
  await handshake(bridge);

  writeMessage(bridge, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "click",
      arguments: { app: "Notes", x: 40, y: 120 },
    },
  });
  const msgs = await readMessages(bridge, 1);
  expect(msgs[0]?.id).toBe(2);
  expect(msgs[0]?.result?.isError).not.toBe(true);

  const calls = readCallLog(callLog);
  // 默认不挪到私有屏，否则用户前台点不开微信
  expect(
    calls.some(
      (c) => c.name === "get_app_state" && c.arguments.window_placement === "agent_display",
    ),
  ).toBe(false);
  const action = calls.find((c) => c.name === "click" || c.name === "sky_click");
  expect(action?.name).toBe("click");
  expect(action?.arguments.click_method).toBe("sky_click");
});

it("AGENTUP_COMPUTER_AUTO_PARK=1 时写操作前才 park agent_display", async () => {
  const { bridge, callLog } = startBridge({ AGENTUP_COMPUTER_AUTO_PARK: "1" });
  await handshake(bridge);

  writeMessage(bridge, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "click",
      arguments: { app: "Notes", x: 40, y: 120 },
    },
  });
  await readMessages(bridge, 1);
  const calls = readCallLog(callLog);
  expect(
    calls.some(
      (c) => c.name === "get_app_state" && c.arguments.window_placement === "agent_display",
    ),
  ).toBe(true);
});

it("type_text / auto 升为 key_method=sky_key，工具名仍是 type_text", async () => {
  const { bridge, callLog } = startBridge({});
  await handshake(bridge);

  writeMessage(bridge, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "type_text",
      arguments: { app: "Notes", text: "hello", key_method: "auto" },
    },
  });
  await readMessages(bridge, 1);
  const calls = readCallLog(callLog);
  const action = calls.find((c) => c.name === "type_text" || c.name === "sky_key");
  expect(action?.name).toBe("type_text");
  expect(action?.arguments.key_method).toBe("sky_key");
});

it("未开接管时拒绝 click_method=global 与 Raise", async () => {
  const { bridge, callLog } = startBridge({});
  await handshake(bridge);

  writeMessage(bridge, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "click",
      arguments: { app: "Notes", x: 10, y: 10, click_method: "global" },
    },
  });
  const globalMsg = await readMessages(bridge, 1);
  expect(globalMsg[0]?.result?.isError).toBe(true);
  expect(String(globalMsg[0]?.result?.content?.[0]?.text || "")).toContain(
    "computer.takeover_required",
  );

  writeMessage(bridge, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "perform_secondary_action",
      arguments: { app: "Notes", action: "Raise", element_index: 1 },
    },
  });
  const raiseMsg = await readMessages(bridge, 1);
  expect(raiseMsg[0]?.result?.isError).toBe(true);
  expect(String(raiseMsg[0]?.result?.content?.[0]?.text || "")).toContain(
    "computer.takeover_required",
  );

  const calls = readCallLog(callLog);
  expect(calls.some((c) => c.name === "click" && c.arguments.click_method === "global")).toBe(
    false,
  );
  expect(calls.some((c) => c.name === "perform_secondary_action")).toBe(false);
});

it("微信点搜索区后打字：未开接管则假搜索失败", async () => {
  const { bridge, callLog } = startBridge({});
  await handshake(bridge);

  writeMessage(bridge, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "click",
      arguments: { app: "WeChat", x: 80, y: 36 },
    },
  });
  await readMessages(bridge, 1);

  writeMessage(bridge, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "type_text",
      arguments: { app: "WeChat", text: "文件传输助手" },
    },
  });
  const typed = await readMessages(bridge, 1);
  expect(typed[0]?.result?.isError).toBe(true);
  expect(String(typed[0]?.result?.content?.[0]?.text || "")).toContain(
    "computer.wechat_search_unverified",
  );
  expect(readCallLog(callLog).some((c) => c.name === "type_text")).toBe(false);
});

it("未开接管时微信 cmd+f 直接结构化失败（禁止后台假成功）", async () => {
  const { bridge, callLog } = startBridge({});
  await handshake(bridge);

  writeMessage(bridge, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "press_key",
      arguments: { app: "WeChat", key: "cmd+f" },
    },
  });
  const msgs = await readMessages(bridge, 1);
  expect(msgs[0]?.result?.isError).toBe(true);
  expect(String(msgs[0]?.result?.content?.[0]?.text || "")).toContain(
    "computer.wechat_search_unverified",
  );
  const calls = readCallLog(callLog);
  expect(calls.some((c) => c.name === "press_key")).toBe(false);
});

it("已开接管时微信键盘：Host 激活前台后转发 OCU 默认按键（剥掉 key_method）", async () => {
  // 接管下 Host 用 open 把微信拉到前台，再转发 OCU 默认 press_key（不传 sky_key）
  const { bridge, callLog } = startBridge({ AGENTUP_COMPUTER_TAKEOVER: "1" });
  await handshake(bridge);

  writeMessage(bridge, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "press_key",
      arguments: { app: "com.tencent.xinWeChat", key: "cmd+f", key_method: "sky_key" },
    },
  });
  const msgs = await readMessages(bridge, 1);
  expect(msgs[0]?.result?.isError).not.toBe(true);

  const calls = readCallLog(callLog);
  const press = calls.find((c) => c.name === "press_key");
  expect(press).toBeTruthy();
  // 剥掉 key_method：走 OCU 默认按键（sky_key 对微信假成功，prod 已踩）
  expect(press?.arguments.key_method ?? "").toBe("");
  expect(press?.arguments.key).toBe("cmd+f");
  // 不再转发 perform_secondary_action
  expect(calls.some((c) => c.name === "perform_secondary_action")).toBe(false);
});

it("Raise 在接管下由 Host 处理为真实前台（不再转发 OCU perform_secondary_action）", async () => {
  const { bridge, callLog } = startBridge({ AGENTUP_COMPUTER_TAKEOVER: "1" });
  await handshake(bridge);

  writeMessage(bridge, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "perform_secondary_action",
      arguments: { app: "com.tencent.xinWeChat", action: "Raise", element_index: "0" },
    },
  });
  const msgs = await readMessages(bridge, 1);
  expect(msgs[0]?.result).toBeTruthy();
  const calls = readCallLog(callLog);
  expect(calls.some((c) => c.name === "perform_secondary_action")).toBe(false);
});

it("禁止 get_app_state.window_placement=agent_display（避免藏窗）", async () => {
  const { bridge, callLog } = startBridge({});
  await handshake(bridge);

  writeMessage(bridge, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "get_app_state",
      arguments: { app: "WeChat", window_placement: "agent_display" },
    },
  });
  const msgs = await readMessages(bridge, 1);
  expect(msgs[0]?.result?.isError).toBe(true);
  expect(String(msgs[0]?.result?.content?.[0]?.text || "")).toContain(
    "computer.private_display_blocked",
  );
  const calls = readCallLog(callLog);
  expect(
    calls.some(
      (c) => c.name === "get_app_state" && c.arguments.window_placement === "agent_display",
    ),
  ).toBe(false);
});

it("开接管后微信搜人：type_text 先 cmd+a 再 cmd+v，都走 OCU 默认按键", async () => {
  const { bridge, callLog } = startBridge({ AGENTUP_COMPUTER_TAKEOVER: "1" });
  await handshake(bridge);

  writeMessage(bridge, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "click",
      arguments: { app: "com.tencent.xinWeChat", x: 80, y: 36 },
    },
  });
  await readMessages(bridge, 1);

  writeMessage(bridge, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "type_text",
      arguments: { app: "com.tencent.xinWeChat", text: "文件传输助手" },
    },
  });
  const typed = await readMessages(bridge, 1);
  // 接管下：type_text 改为先全选再粘贴，避免接到搜索框残留关键字后面
  expect(String(typed[0]?.result?.content?.[0]?.text || "")).not.toContain(
    "computer.wechat_search_unverified",
  );
  const calls = readCallLog(callLog);
  expect(calls.some((c) => c.name === "type_text")).toBe(false);
  const keys = calls.filter((c) => c.name === "press_key").map((c) => c.arguments.key);
  expect(keys).toEqual(["cmd+a", "cmd+v"]);
  for (const press of calls.filter((c) => c.name === "press_key")) {
    expect(press.arguments.key_method ?? "").toBe("");
  }
  expect(calls.some((c) => c.name === "perform_secondary_action")).toBe(false);
});
