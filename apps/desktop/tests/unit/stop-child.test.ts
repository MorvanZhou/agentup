import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";

const { childAlive, stopChildProcess } = createRequire(import.meta.url)(
  "../../electron/runtime/stop-child.cjs",
) as {
  childAlive: (child: { exitCode: number | null; signalCode: NodeJS.Signals | null }) => boolean;
  stopChildProcess: (
    child: EventEmitter & {
      pid?: number;
      exitCode: number | null;
      signalCode: NodeJS.Signals | null;
      kill: (signal?: string) => boolean;
    } | null,
    options?: {
      forceMs?: number;
      hardMs?: number;
      platform?: NodeJS.Platform;
      setTimeoutFn?: typeof setTimeout;
      clearTimeoutFn?: typeof clearTimeout;
      sleepFn?: (ms: number) => Promise<void>;
      logInfo?: (msg: string) => void;
      logError?: (msg: string) => void;
      execFileFn?: (
        file: string,
        args: readonly string[],
        options: { windowsHide?: boolean; timeout?: number },
        callback: (error: Error | null) => void,
      ) => void;
    },
  ) => Promise<void>;
};

function fakeChild(pid = 42) {
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    kill: (signal?: string) => boolean;
  };
  child.pid = pid;
  child.exitCode = null;
  child.signalCode = null;
  child.kill = vi.fn((signal?: string) => {
    if (signal === "SIGTERM" || signal === "SIGKILL") {
      child.exitCode = signal === "SIGKILL" ? null : 0;
      child.signalCode = signal as NodeJS.Signals;
      queueMicrotask(() => child.emit("exit", child.exitCode, child.signalCode));
    }
    return true;
  });
  return child;
}

it("childAlive is false after exit codes are set", () => {
  expect(childAlive({ exitCode: null, signalCode: null })).toBe(true);
  expect(childAlive({ exitCode: 0, signalCode: null })).toBe(false);
  expect(childAlive({ exitCode: null, signalCode: "SIGTERM" })).toBe(false);
});

it("stopChildProcess no-ops for null or already-dead child", async () => {
  await stopChildProcess(null);
  const dead = fakeChild();
  dead.exitCode = 0;
  await stopChildProcess(dead);
  expect(dead.kill).not.toHaveBeenCalled();
});

it("stopChildProcess sends SIGTERM and resolves on exit", async () => {
  const child = fakeChild(99);
  const logs: string[] = [];
  await stopChildProcess(child, {
    forceMs: 10_000,
    hardMs: 10_000,
    platform: "darwin",
    logInfo: (msg) => logs.push(msg),
  });
  expect(child.kill).toHaveBeenCalledWith("SIGTERM");
  expect(child.kill).not.toHaveBeenCalledWith("SIGKILL");
  expect(logs.some((line) => line.includes("SIGTERM"))).toBe(true);
});

it("stopChildProcess escalates to SIGKILL after forceMs", async () => {
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    kill: (signal?: string) => boolean;
  };
  child.pid = 7;
  child.exitCode = null;
  child.signalCode = null;
  const signals: string[] = [];
  child.kill = vi.fn((signal?: string) => {
    signals.push(signal ?? "");
    if (signal === "SIGKILL") {
      child.signalCode = "SIGKILL";
      queueMicrotask(() => child.emit("exit", null, "SIGKILL"));
    }
    return true;
  });

  const timers: Array<{ ms: number; fn: () => void }> = [];
  const setTimeoutFn = ((fn: () => void, ms: number) => {
    timers.push({ ms, fn });
    return timers.length as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  const clearTimeoutFn = vi.fn() as unknown as typeof clearTimeout;

  const done = stopChildProcess(child, {
    forceMs: 100,
    hardMs: 200,
    platform: "linux",
    setTimeoutFn,
    clearTimeoutFn,
  });

  expect(signals).toEqual(["SIGTERM"]);
  const force = timers.find((t) => t.ms === 100);
  expect(force).toBeTruthy();
  force!.fn();
  await done;
  expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
});

it("stopChildProcess on win32 uses taskkill /F /T and waits for its callback", async () => {
  // 无 /F 的 /T 对 Chromium/MCP 孙子几乎总失败；打包态 runtime 也是 AgentUp.exe，须整树强杀
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    kill: (signal?: string) => boolean;
  };
  child.pid = 4242;
  child.exitCode = null;
  child.signalCode = null;
  child.kill = vi.fn();

  const calls: Array<{ file: string; args: readonly string[] }> = [];
  let taskkillCallback: ((error: Error | null) => void) | null = null;

  const execFileFn = (
    file: string,
    args: readonly string[],
    _options: { windowsHide?: boolean; timeout?: number },
    callback: (error: Error | null) => void,
  ) => {
    calls.push({ file, args });
    taskkillCallback = callback;
  };

  let finished = false;
  const done = stopChildProcess(child, {
    platform: "win32",
    hardMs: 30_000,
    sleepFn: async () => undefined,
    execFileFn,
  }).then(() => {
    finished = true;
  });

  await Promise.resolve();
  expect(child.kill).not.toHaveBeenCalled();
  expect(calls).toEqual([{ file: "taskkill", args: ["/F", "/T", "/PID", "4242"] }]);
  expect(taskkillCallback).toBeTruthy();
  expect(finished).toBe(false);

  // taskkill 完成前不得因其它路径提前结束（hardMs 很大）
  await Promise.resolve();
  expect(finished).toBe(false);

  child.exitCode = 1;
  queueMicrotask(() => child.emit("exit", 1, null));
  taskkillCallback!(null);
  await done;
  expect(finished).toBe(true);
});

it("stopChildProcess on win32 does not resolve on hardMs before taskkill returns", async () => {
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    kill: (signal?: string) => boolean;
  };
  child.pid = 5150;
  child.exitCode = null;
  child.signalCode = null;
  child.kill = vi.fn();

  let taskkillCallback: ((error: Error | null) => void) | null = null;
  const sleeps: number[] = [];

  const execFileFn = (
    _file: string,
    _args: readonly string[],
    _options: { windowsHide?: boolean; timeout?: number },
    callback: (error: Error | null) => void,
  ) => {
    taskkillCallback = callback;
  };

  let finished = false;
  const done = stopChildProcess(child, {
    platform: "win32",
    hardMs: 10,
    sleepFn: async (ms) => {
      sleeps.push(ms);
      // hardMs race 的 sleep 立刻完成；若旧逻辑会在 taskkill 前 finish，此处会变绿成假阳性
    },
    execFileFn,
  }).then(() => {
    finished = true;
  });

  await Promise.resolve();
  expect(taskkillCallback).toBeTruthy();
  expect(finished).toBe(false);
  expect(sleeps).toEqual([]);

  taskkillCallback!(null);
  // taskkill 返回后才会进入 hardMs/exit 竞态
  await Promise.resolve();
  expect(sleeps).toContain(10);

  child.exitCode = 1;
  child.emit("exit", 1, null);
  await done;
  expect(finished).toBe(true);
});
