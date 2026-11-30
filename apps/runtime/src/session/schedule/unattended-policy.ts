import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access as fsAccess } from "node:fs/promises";

import {
  createBashToolDefinition,
  createPowerShellToolDefinition,
  getPowerShellConfig,
  getShellConfig,
  type BashOperations,
  type ExtensionFactory,
  type ToolCallEvent,
} from "@earendil-works/pi-coding-agent";

import type { CommandToolName } from "../environment.js";
import {
  CAPABILITY_COMPUTER_USE_TAKEOVER,
  capabilityAllowKey,
  isDelegationTool,
  needsComputerTakeover,
} from "../hitl/approval/tools.js";
import { killProcessTree } from "../hitl/shell-hang/process-kill.js";
import { shouldWindowsHideChild } from "../windows-hide.js";

export const UNATTENDED_SHELL_IDLE_MS = 60_000;
export const UNATTENDED_SHELL_MAX_MS = 5 * 60_000;

/**
 * 无人值守审批闸门（仅用于 `ExecutionMode: "schedule"`）：
 * - 不传 `projectMount`：越界文件读写一律由 `fs-guard` 硬拦，绝不自动挂载外部目录
 * - 常规命令、MCP、`browser-use`、后台 `computer-use` 在本次 run 内内存放行，不写 `state.json`
 * - 硬拦截 `computer-use-takeover`（raise / global 点击），防止后台任务抢夺用户真鼠标与焦点
 * - 硬拦截 `ask_user` 与嵌套委托工具
 */
export function createUnattendedApprovalExtension(): ExtensionFactory {
  return (pi) => {
    pi.on("tool_call", async (event: ToolCallEvent) => {
      const input = (event.input ?? {}) as Record<string, unknown>;
      if (event.toolName === "ask_user") {
        return {
          block: true,
          reason: "Unattended scheduled task cannot ask the user questions.",
        };
      }
      if (isDelegationTool(event.toolName)) {
        return {
          block: true,
          reason: "Unattended scheduled task cannot delegate subtasks.",
        };
      }
      const allowKey = capabilityAllowKey(event.toolName, input);
      if (allowKey === CAPABILITY_COMPUTER_USE_TAKEOVER || needsComputerTakeover(event.toolName, input)) {
        return {
          block: true,
          reason:
            "Unattended scheduled task cannot raise windows or take global mouse control. Use background AX actions instead.",
        };
      }
      return undefined;
    });
  };
}

/**
 * 无人值守 shell 硬超时扩展（替代人审版 `createShellHangExtension`）：
 * 命令连续无输出超过 `idleMs` 或总时长超过 `maxDurationMs` 时直接终止进程树并返回超时退出码，
 * 绝不 park 进程或弹出桌面 HITL Dock。
 */
export function createUnattendedShellExtension(options: {
  cwd: string;
  shellTools?: CommandToolName[];
  idleMs?: number;
  maxDurationMs?: number;
}): ExtensionFactory {
  const shellTools = options.shellTools?.length ? options.shellTools : (["bash"] as CommandToolName[]);
  const idleMs = options.idleMs ?? UNATTENDED_SHELL_IDLE_MS;
  const maxDurationMs = options.maxDurationMs ?? UNATTENDED_SHELL_MAX_MS;

  return (pi) => {
    for (const shellName of shellTools) {
      const ops = createUnattendedBashOps(shellName, idleMs, maxDurationMs);
      if (shellName === "powershell") {
        pi.registerTool(createPowerShellToolDefinition(options.cwd, { operations: ops }));
      } else {
        pi.registerTool(createBashToolDefinition(options.cwd, { operations: ops }));
      }
    }
  };
}

function createUnattendedBashOps(
  shellName: "bash" | "powershell",
  idleMs: number,
  maxDurationMs: number,
): BashOperations {
  return {
    exec: async (command, cwd, { onData, signal, timeout, env }) => {
      if (signal?.aborted) throw new Error("aborted");
      try {
        await fsAccess(cwd, constants.F_OK);
      } catch {
        throw new Error(`Working directory does not exist: ${cwd}`);
      }

      const explicitTimeoutMs =
        typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0
          ? Math.min(timeout * 1000, maxDurationMs)
          : maxDurationMs;

      const shellConfig = shellName === "powershell" ? getPowerShellConfig() : getShellConfig();
      const commandFromStdin = shellConfig.commandTransport === "stdin";
      const child = spawn(
        shellConfig.shell,
        commandFromStdin ? shellConfig.args : [...shellConfig.args, command],
        {
          cwd,
          detached: process.platform !== "win32",
          env: env ?? { ...process.env },
          stdio: [commandFromStdin ? "pipe" : "ignore", "pipe", "pipe"],
          windowsHide: shouldWindowsHideChild(),
        },
      );
      if (commandFromStdin) {
        child.stdin?.on("error", () => {});
        child.stdin?.end(command);
      }

      return new Promise((resolve, reject) => {
        let settled = false;
        let idleTimer: ReturnType<typeof setTimeout> | undefined;
        let totalTimer: ReturnType<typeof setTimeout> | undefined;

        const clearTimers = () => {
          if (idleTimer) clearTimeout(idleTimer);
          if (totalTimer) clearTimeout(totalTimer);
        };

        const armIdle = () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            if (settled) return;
            settled = true;
            clearTimers();
            onData(Buffer.from(`\n[unattended timeout: command produced no output for ${Math.round(idleMs / 1000)}s]\n`));
            if (child.pid) killProcessTree(child.pid);
            resolve({ exitCode: 124 });
          }, idleMs);
        };

        totalTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          clearTimers();
          onData(Buffer.from(`\n[unattended timeout: command exceeded ${Math.round(explicitTimeoutMs / 1000)}s]\n`));
          if (child.pid) killProcessTree(child.pid);
          resolve({ exitCode: 124 });
        }, explicitTimeoutMs);

        armIdle();

        const handleChunk = (chunk: Buffer) => {
          if (settled) return;
          armIdle();
          onData(chunk);
        };
        child.stdout?.on("data", handleChunk);
        child.stderr?.on("data", handleChunk);

        const onAbort = () => {
          if (settled) return;
          settled = true;
          clearTimers();
          if (child.pid) killProcessTree(child.pid);
          reject(new Error("aborted"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });

        child.once("error", (err) => {
          if (settled) return;
          settled = true;
          clearTimers();
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        });

        child.once("close", (code) => {
          if (settled) return;
          settled = true;
          clearTimers();
          signal?.removeEventListener("abort", onAbort);
          resolve({ exitCode: code });
        });
      });
    },
  };
}
