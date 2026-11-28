#!/usr/bin/env node
/**
 * 假 Computer Use 上游（NDJSON）：测 theater park / sky 升格 / 禁 global / 假搜索。
 * EXIT_AFTER_TOOLS_CALL=1：第一次非 internal 的 tools/call 响应后退出（测重连）。
 * MOCK_CALL_LOG：每次 tools/call 追加一行 JSON（name + arguments）。
 */
import fs from "node:fs";
import process from "node:process";

/** @type {Buffer} */
let buf = Buffer.alloc(0);
let callCount = 0;

function writeMessage(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function parseMessages(buffer) {
  const messages = [];
  let rest = buffer;
  while (true) {
    const newline = rest.indexOf(0x0a);
    if (newline < 0) break;
    const line = rest.subarray(0, newline).toString("utf8").replace(/\r$/, "");
    rest = rest.subarray(newline + 1);
    if (!line.trim()) continue;
    try {
      messages.push(JSON.parse(line));
    } catch {
      // skip
    }
  }
  return { messages, rest };
}

function logCall(name, args) {
  const logPath = process.env.MOCK_CALL_LOG;
  if (!logPath) return;
  try {
    fs.appendFileSync(logPath, `${JSON.stringify({ name, arguments: args })}\n`);
  } catch {
    // ignore
  }
}

process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  const parsed = parseMessages(buf);
  buf = parsed.rest;
  for (const message of parsed.messages) {
    if (!message || typeof message !== "object") continue;
    if (message.method === "initialize") {
      writeMessage({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "mock-computer-upstream", version: "0.0.0" },
        },
      });
      continue;
    }
    if (message.method === "notifications/initialized") continue;
    if (message.method === "tools/list") {
      writeMessage({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          tools: [
            { name: "get_app_state", description: "state" },
            { name: "click", description: "click" },
            { name: "sky_click", description: "sky click" },
            { name: "type_text", description: "type" },
            { name: "sky_key", description: "sky key" },
            { name: "perform_secondary_action", description: "secondary" },
          ],
        },
      });
      continue;
    }
    if (message.method === "tools/call") {
      callCount += 1;
      const name = message.params?.name;
      const args = message.params?.arguments ?? {};
      logCall(name, args);
      const placement = String(args.window_placement || "");
      const text =
        name === "get_app_state"
          ? `app_state ok placement=${placement || "none"} app=${args.app ?? ""}`
          : `${name} ok`;
      writeMessage({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          content: [
            { type: "text", text },
            {
              type: "image",
              data: "AAAA",
              mimeType: "image/png",
            },
          ],
        },
      });
      if (process.env.EXIT_AFTER_TOOLS_CALL === "1" && callCount === 1) {
        setTimeout(() => process.exit(0), 20);
      }
      continue;
    }
  }
});
