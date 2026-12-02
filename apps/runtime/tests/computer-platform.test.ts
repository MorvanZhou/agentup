import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, expect, it } from "vitest";

import {
  COMPUTER_MCP_NAME,
  COMPUTER_MCP_PACKAGE,
  COMPUTER_MCP_VERSION,
  COMPUTER_VIRTUAL_DISPLAY_ENV,
  computerCliPath,
  computerInstallDir,
  computerMcpEntry,
  computerMcpLaunchPath,
  computerNativeExecutablePath,
  computerStdioConfig,
  diagnoseComputerUseInstall,
  ensureComputerUseInstalled,
  injectComputerUseMcp,
  isComputerUseInstalled,
  resetComputerUseInstallForTests,
} from "../src/session/mcp/computer-platform.js";
import { ensureComputerTheaterAssets } from "../src/session/mcp/computer-theater/ensure-assets.js";

afterEach(() => {
  resetComputerUseInstallForTests();
});

it("computer 安装目录在 userData/runtime/open-computer-use，不走系统 npx", () => {
  const root = "/tmp/agentup-user";
  expect(computerInstallDir(root)).toBe(
    path.join(root, "runtime", "open-computer-use"),
  );
  expect(computerCliPath(root)).toBe(
    path.join(
      root,
      "runtime",
      "open-computer-use",
      "node_modules",
      "open-computer-use",
      "bin",
      "open-computer-use",
    ),
  );
  expect(COMPUTER_MCP_PACKAGE).toBe(`open-computer-use@${COMPUTER_MCP_VERSION}`);
});

it("computer stdio 经 theater bridge，上游仍是 launch + userDataRoot，不用 npx", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-computer-stdio-"));
  try {
    const stdio = computerStdioConfig(root);
    expect(stdio.exposure).toBe("deferred");
    expect(stdio.command).toBe(process.execPath);
    expect(stdio.args).toHaveLength(1);
    expect(stdio.args[0]).toMatch(/computer-theater[/\\]mcp-bridge\.mjs$/);
    expect(stdio.args.join(" ")).not.toContain("npx");
    expect(stdio.env.AGENTUP_COMPUTER_USER_DATA_ROOT).toBe(root);
    expect(stdio.env.AGENTUP_COMPUTER_UPSTREAM_COMMAND).toBe(process.execPath);
    const upstreamArgs = JSON.parse(stdio.env.AGENTUP_COMPUTER_UPSTREAM_ARGS_JSON || "[]");
    expect(upstreamArgs).toEqual([computerMcpLaunchPath(), root]);
    // 开虚拟屏能力：MCP 才暴露 window_placement（微信等自绘后台可点）
    expect(stdio.env[COMPUTER_VIRTUAL_DISPLAY_ENV]).toBe("true");
    expect(ensureComputerTheaterAssets(root).bridge).toBe(stdio.args[0]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("Windows 原生 exe 路径对齐上游包布局（launch 直 spawn，避开 windowsHide:false）", () => {
  const root = "/tmp/agentup-user";
  expect(computerNativeExecutablePath(root, "win32", "x64")).toBe(
    path.join(
      root,
      "runtime",
      "open-computer-use",
      "node_modules",
      "open-computer-use",
      "dist",
      "windows",
      "amd64",
      "open-computer-use.exe",
    ),
  );
  expect(computerNativeExecutablePath(root, "darwin", "arm64")).toContain(
    path.join("Open Computer Use.app", "Contents", "MacOS", "OpenComputerUse"),
  );
  expect(computerNativeExecutablePath(root, "aix" as NodeJS.Platform, "x64")).toBeNull();
});

it("computer-mcp-launch 源码直 spawn 原生 exe 且 windowsHide", () => {
  const src = fs.readFileSync(
    path.join(import.meta.dirname, "../src/session/mcp/computer-mcp-launch.ts"),
    "utf8",
  );
  expect(src).toContain("computerNativeExecutablePath");
  expect(src).toMatch(/windowsHide:\s*true/);
  // 禁止再经 JS bin 转发（上游写死 windowsHide: false）
  expect(src).not.toMatch(/spawn\(process\.execPath,\s*\[cli/);
});

it("injectComputerUseMcp 强制平台条目覆盖同名用户 server", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-computer-inject-"));
  try {
    const next = injectComputerUseMcp(
      {
        servers: [
          {
            name: COMPUTER_MCP_NAME,
            source: "user",
            scope: "global" as const,
            config: { command: "echo", args: [], exposure: "direct" as const },
          },
        ],
        errors: [],
      },
      root,
    );
    expect(next.servers).toHaveLength(1);
    expect(next.servers[0]?.name).toBe(COMPUTER_MCP_NAME);
    expect(next.servers[0]?.source).toBe("agentup:platform");
    expect(next.servers[0]?.config).toMatchObject({
      exposure: "deferred",
      command: process.execPath,
    });
    const args = next.servers[0]?.config && "args" in next.servers[0].config
      ? next.servers[0].config.args
      : undefined;
    expect(args?.[0]).toMatch(/computer-theater[/\\]mcp-bridge\.mjs$/);
    expect(computerMcpEntry(root).name).toBe(COMPUTER_MCP_NAME);
  } finally {
    // Vitest 下 inject 不再后台 npm；可安全删（否则 Win 锁目录 EPERM）
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("ensureComputerUseInstalled 把钉版装进 runtime 并写 ready 标记", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-computer-install-"));
  try {
    expect(isComputerUseInstalled(root)).toBe(false);
    await ensureComputerUseInstalled(root);
    expect(isComputerUseInstalled(root)).toBe(true);
    expect(fs.existsSync(computerCliPath(root))).toBe(true);
    const native = computerNativeExecutablePath(root);
    if (native) expect(fs.existsSync(native)).toBe(true);
    expect(
      fs.readFileSync(path.join(computerInstallDir(root), ".agentup-ready"), "utf8").trim(),
    ).toBe(COMPUTER_MCP_VERSION);
    // 二次调用不重装（目录 mtime 可不变；至少仍 ready）
    const before = fs.statSync(computerInstallDir(root)).mtimeMs;
    await ensureComputerUseInstalled(root);
    expect(fs.statSync(computerInstallDir(root)).mtimeMs).toBe(before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

it("仅有 CLI、缺原生 exe 时不算已安装（Win 黑框/起不来同类坑）", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-computer-corrupt-"));
  try {
    const cli = computerCliPath(root);
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.writeFileSync(cli, "#!/usr/bin/env node\n", "utf8");
    fs.writeFileSync(
      path.join(computerInstallDir(root), ".agentup-ready"),
      `${COMPUTER_MCP_VERSION}\n`,
      "utf8",
    );
    // 当前平台若支持原生路径，缺 exe → corrupt；不支持则只认 CLI
    const native = computerNativeExecutablePath(root);
    if (native) {
      expect(diagnoseComputerUseInstall(root)).toBe("corrupt");
      expect(isComputerUseInstalled(root)).toBe(false);
    } else {
      expect(isComputerUseInstalled(root)).toBe(true);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
