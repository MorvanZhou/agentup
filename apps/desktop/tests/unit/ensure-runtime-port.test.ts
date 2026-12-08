import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";

const {
  findTcpListenPid,
  waitUntilPortFree,
  reclaimRuntimePort,
  startRuntimeGuarded,
} = createRequire(import.meta.url)("../../electron/runtime/ensure-runtime-port.cjs") as {
  findTcpListenPid: (
    port: number,
    options?: {
      platform?: NodeJS.Platform;
      execFileSyncFn?: (file: string, args: readonly string[], opts: object) => string;
    },
  ) => number | null;
  waitUntilPortFree: (
    port: number,
    options?: {
      timeoutMs?: number;
      pollMs?: number;
      findPid?: (port: number) => number | null;
      sleep?: (ms: number) => Promise<void>;
      now?: () => number;
    },
  ) => Promise<boolean>;
  reclaimRuntimePort: (
    port: number,
    options?: {
      platform?: NodeJS.Platform;
      excludePids?: ReadonlySet<number> | number[];
      findPid?: (port: number) => number | null;
      killTree?: (pid: number) => Promise<void>;
      waitFree?: (port: number) => Promise<boolean>;
      logInfo?: (msg: string) => void;
      logError?: (msg: string) => void;
    },
  ) => Promise<boolean>;
  startRuntimeGuarded: (options: {
    port: number;
    maxAttempts?: number;
    existingChild?: { exitCode: number | null; signalCode: NodeJS.Signals | null } | null;
    reclaimPort: (port: number) => Promise<unknown>;
    spawnRuntime: () => { exitCode: number | null; signalCode: NodeJS.Signals | null };
    waitReady: () => Promise<boolean>;
    isProcessExited: (child: {
      exitCode: number | null;
      signalCode: NodeJS.Signals | null;
    }) => boolean;
    logInfo?: (msg: string) => void;
  }) => Promise<{ child: { exitCode: number | null; signalCode: NodeJS.Signals | null }; ready: boolean }>;
};

it("findTcpListenPid parses Windows netstat LISTENING lines for the port", () => {
  const out = [
    "  TCP    127.0.0.1:47391        0.0.0.0:0              LISTENING       4242",
    "  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       99",
  ].join("\r\n");
  const pid = findTcpListenPid(47391, {
    platform: "win32",
    execFileSyncFn: () => out,
  });
  expect(pid).toBe(4242);
});

it("findTcpListenPid parses Chinese 侦听 state on Windows", () => {
  const out = "  TCP    0.0.0.0:47391           0.0.0.0:0              侦听            777";
  expect(
    findTcpListenPid(47391, {
      platform: "win32",
      execFileSyncFn: () => out,
    }),
  ).toBe(777);
});

it("waitUntilPortFree resolves true once listen pid disappears", async () => {
  let occupied = true;
  const free = await waitUntilPortFree(47391, {
    timeoutMs: 1_000,
    pollMs: 10,
    findPid: () => (occupied ? 1 : null),
    sleep: async () => {
      occupied = false;
    },
    now: (() => {
      let t = 0;
      return () => {
        t += 10;
        return t;
      };
    })(),
  });
  expect(free).toBe(true);
});

it("reclaimRuntimePort kills the listen pid then waits until free", async () => {
  const killed: number[] = [];
  const logs: string[] = [];
  const ok = await reclaimRuntimePort(47391, {
    findPid: () => 4242,
    excludePids: [1],
    killTree: async (pid) => {
      killed.push(pid);
    },
    waitFree: async () => true,
    logInfo: (msg) => logs.push(msg),
  });
  expect(ok).toBe(true);
  expect(killed).toEqual([4242]);
  expect(logs.some((line) => line.includes("4242"))).toBe(true);
});

it("reclaimRuntimePort skips killing excluded pids (self / parent)", async () => {
  const killed: number[] = [];
  const ok = await reclaimRuntimePort(47391, {
    findPid: () => 100,
    excludePids: [100],
    killTree: async (pid) => {
      killed.push(pid);
    },
    waitFree: async () => true,
  });
  expect(ok).toBe(true);
  expect(killed).toEqual([]);
});

it("reclaimRuntimePort is a no-op when port is already free", async () => {
  const killed: number[] = [];
  const ok = await reclaimRuntimePort(47391, {
    findPid: () => null,
    killTree: async (pid) => {
      killed.push(pid);
    },
    waitFree: async () => true,
  });
  expect(ok).toBe(true);
  expect(killed).toEqual([]);
});

it("startRuntimeGuarded reclaims and retries once when spawn exits before ready", async () => {
  const reclaimCalls: number[] = [];
  const children: Array<{ exitCode: number | null; signalCode: NodeJS.Signals | null }> = [];
  let attempt = 0;

  const result = await startRuntimeGuarded({
    port: 47391,
    maxAttempts: 2,
    reclaimPort: async (port) => {
      reclaimCalls.push(port);
    },
    spawnRuntime: () => {
      attempt += 1;
      const child = {
        exitCode: attempt === 1 ? 1 : null,
        signalCode: null as NodeJS.Signals | null,
      };
      children.push(child);
      return child;
    },
    waitReady: async () => attempt >= 2,
    isProcessExited: (child) => child.exitCode !== null || child.signalCode !== null,
    logInfo: () => undefined,
  });

  expect(result.ready).toBe(true);
  expect(reclaimCalls).toEqual([47391, 47391]);
  expect(children).toHaveLength(2);
  expect(result.child).toBe(children[1]);
});

it("startRuntimeGuarded does not retry when child is still alive after wait failure", async () => {
  const reclaimCalls: number[] = [];
  let spawns = 0;
  const result = await startRuntimeGuarded({
    port: 47391,
    maxAttempts: 3,
    reclaimPort: async (port) => {
      reclaimCalls.push(port);
    },
    spawnRuntime: () => {
      spawns += 1;
      return { exitCode: null, signalCode: null };
    },
    waitReady: async () => false,
    isProcessExited: () => false,
  });
  expect(result.ready).toBe(false);
  expect(spawns).toBe(1);
  expect(reclaimCalls).toEqual([47391]);
});

it("startRuntimeGuarded with existingChild waits first then retries after exit", async () => {
  // 主进程先 spawn 与 IPC 并行；此处只 wait，失败且已退出再回收重试
  const existing = { exitCode: 1 as number | null, signalCode: null as NodeJS.Signals | null };
  const reclaimCalls: number[] = [];
  let spawns = 0;
  let waits = 0;
  const result = await startRuntimeGuarded({
    port: 47391,
    maxAttempts: 2,
    existingChild: existing,
    reclaimPort: async (port) => {
      reclaimCalls.push(port);
    },
    spawnRuntime: () => {
      spawns += 1;
      return { exitCode: null, signalCode: null };
    },
    waitReady: async () => {
      waits += 1;
      return waits >= 2;
    },
    isProcessExited: (child) => child.exitCode !== null || child.signalCode !== null,
  });
  expect(result.ready).toBe(true);
  expect(spawns).toBe(1);
  expect(reclaimCalls).toEqual([47391]);
  expect(waits).toBe(2);
});
