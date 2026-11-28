#!/usr/bin/env node
/**
 * AgentUp Computer Use MCP bridge 入口。
 *
 * - 转发 open-computer-use stdio（NDJSON）
 * - 默认不打断：写操作前 park agent_display、升 sky_*、禁 global/Raise（无接管）
 * - 微信搜索假成功 → 结构化失败；连接结束 restore
 * - 单例：设 AGENTUP_COMPUTER_USER_DATA_ROOT 后多会话连同一宿主
 *
 * env:
 *   AGENTUP_COMPUTER_UPSTREAM_COMMAND
 *   AGENTUP_COMPUTER_UPSTREAM_ARGS_JSON
 *   AGENTUP_COMPUTER_USER_DATA_ROOT
 *   AGENTUP_COMPUTER_HOST=1
 *   AGENTUP_COMPUTER_TAKEOVER=1（或 runtime/computer-use.takeover 旗标）
 */
import process from "node:process";
import { fileURLToPath } from "node:url";

import { runClient, runHost, runStandalone } from "./singleton.mjs";
import { createUpstreamHub } from "./upstream-hub.mjs";

const upstreamCommand = process.env.AGENTUP_COMPUTER_UPSTREAM_COMMAND || process.execPath;
let upstreamArgs = [];
try {
  upstreamArgs = JSON.parse(process.env.AGENTUP_COMPUTER_UPSTREAM_ARGS_JSON || "[]");
} catch {
  upstreamArgs = [];
}
if (!Array.isArray(upstreamArgs) || upstreamArgs.length === 0) {
  console.error("AGENTUP_COMPUTER_UPSTREAM_ARGS_JSON missing");
  process.exit(1);
}

const userDataRoot = (process.env.AGENTUP_COMPUTER_USER_DATA_ROOT || "").trim();
const isHost = process.env.AGENTUP_COMPUTER_HOST === "1";
const selfPath = fileURLToPath(import.meta.url);

if (isHost) {
  if (!userDataRoot) {
    console.error("AGENTUP_COMPUTER_HOST requires AGENTUP_COMPUTER_USER_DATA_ROOT");
    process.exit(1);
  }
  const hub = createUpstreamHub({
    upstreamCommand,
    upstreamArgs,
    mode: "host",
  });
  runHost({ root: userDataRoot, hub });
} else if (userDataRoot) {
  runClient({
    root: userDataRoot,
    selfPath,
    upstreamCommand,
    upstreamArgs,
  }).catch((error) => {
    console.error("computer mcp client failed", error);
    process.exit(1);
  });
} else {
  const hub = createUpstreamHub({
    upstreamCommand,
    upstreamArgs,
    mode: "standalone",
  });
  runStandalone({ hub });
}
