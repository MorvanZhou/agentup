import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { spawnArgsForCommand } from "../environment.js";
import { killProcessTree } from "../hitl/shell-hang/process-kill.js";
import { shouldWindowsHideChild } from "../windows-hide.js";
import type { ScheduleConditionTrigger } from "./types.js";

/** 探针超时：远低于脚本 executor 的 10 分钟。 */
export const DEFAULT_CONDITION_PROBE_TIMEOUT_MS = 15_000;
/** 探针输出上限：只够判断，不当产物库。 */
export const MAX_CONDITION_PROBE_OUTPUT_BYTES = 16 * 1024;

export type ConditionProbeResult = {
  fired: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
  startedAt: string;
  finishedAt: string;
};

/**
 * 跑一次条件探针（廉价、短超时、独立临时 cwd）。
 * exit 0 → fired；其它 / 超时 / 启动失败 → 不 fire。
 */
export async function runConditionProbe(
  trigger: ScheduleConditionTrigger,
  options?: {
    timeoutMs?: number;
    maxOutputBytes?: number;
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
  },
): Promise<ConditionProbeResult> {
  const startedAt = new Date().toISOString();
  const timeoutMs = options?.timeoutMs ?? DEFAULT_CONDITION_PROBE_TIMEOUT_MS;
  const maxOutputBytes = options?.maxOutputBytes ?? MAX_CONDITION_PROBE_OUTPUT_BYTES;
  const command = trigger.command.trim();
  if (!command) {
    const finishedAt = new Date().toISOString();
    return {
      fired: false,
      exitCode: null,
      stdout: "",
      stderr: "",
      error: "empty probe command",
      startedAt,
      finishedAt,
    };
  }

  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-probe-"));
  const spawnSpec = spawnArgsForCommand(command);

  try {
    return await new Promise<ConditionProbeResult>((resolve) => {
      let settled = false;
      let timedOut = false;
      let aborted = false;
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;

      const appendCapped = (chunk: Buffer, target: Buffer[], current: number): number => {
        if (current >= maxOutputBytes) return current;
        const remain = maxOutputBytes - current;
        if (chunk.length <= remain) {
          target.push(chunk);
          return current + chunk.length;
        }
        target.push(chunk.subarray(0, remain));
        return maxOutputBytes;
      };

      const finish = (result: Omit<ConditionProbeResult, "startedAt" | "finishedAt">) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options?.signal?.removeEventListener("abort", onAbort);
        resolve({
          ...result,
          startedAt,
          finishedAt: new Date().toISOString(),
        });
      };

      let child;
      try {
        child = spawn(spawnSpec.file, spawnSpec.args, {
          cwd,
          detached: process.platform !== "win32",
          env: { ...process.env, ...(options?.env ?? {}) },
          stdio: [spawnSpec.stdinCommand != null ? "pipe" : "ignore", "pipe", "pipe"],
          windowsHide: shouldWindowsHideChild(),
        });
      } catch (err) {
        finish({
          fired: false,
          exitCode: null,
          stdout: "",
          stderr: "",
          error: err instanceof Error ? err.message : "probe spawn failed",
        });
        return;
      }

      if (spawnSpec.stdinCommand != null) {
        child.stdin?.on("error", () => {});
        child.stdin?.end(spawnSpec.stdinCommand);
      }

      const timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        if (child.pid) killProcessTree(child.pid);
      }, timeoutMs);

      const onAbort = () => {
        if (settled) return;
        aborted = true;
        if (child.pid) killProcessTree(child.pid);
      };
      options?.signal?.addEventListener("abort", onAbort, { once: true });
      if (options?.signal?.aborted) onAbort();

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutBytes = appendCapped(chunk, stdoutChunks, stdoutBytes);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderrBytes = appendCapped(chunk, stderrChunks, stderrBytes);
      });

      child.on("error", (err) => {
        finish({
          fired: false,
          exitCode: null,
          stdout: Buffer.concat(stdoutChunks).toString("utf8").trim(),
          stderr: Buffer.concat(stderrChunks).toString("utf8").trim(),
          error: err.message || "probe process error",
        });
      });

      child.on("close", (code) => {
        const stdout = Buffer.concat(stdoutChunks).toString("utf8").trim();
        const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
        if (aborted) {
          finish({
            fired: false,
            exitCode: code,
            stdout,
            stderr,
            error: "aborted",
          });
          return;
        }
        if (timedOut) {
          finish({
            fired: false,
            exitCode: code,
            stdout,
            stderr,
            error: "probe timed out",
          });
          return;
        }
        finish({
          fired: code === 0,
          exitCode: code,
          stdout,
          stderr,
          error: null,
        });
      });
    });
  } finally {
    try {
      fs.rmSync(cwd, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}
