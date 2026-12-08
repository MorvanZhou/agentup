/**
 * 本机 runtime 固定端口（默认 47391）的占用回收。
 *
 * Windows 快速关开时，旧 ELECTRON_RUN_AS_NODE 子进程常残留占端口 → 新 spawn
 * EADDRINUSE 秒退 → UI「本机 runtime 没有启动」。启动前回收、退出后等空闲、
 * 秒退有限重试，避免只靠加长 health 等待。
 */

const path = require("node:path");
const { execFile, execFileSync } = require("node:child_process");

/**
 * @param {number} port
 * @param {{
 *   platform?: NodeJS.Platform;
 *   execFileSyncFn?: (
 *     file: string,
 *     args: readonly string[],
 *     opts: { encoding: string; windowsHide?: boolean },
 *   ) => string;
 * }} [options]
 * @returns {number | null}
 */
function findTcpListenPid(port, options = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const platform = options.platform ?? process.platform;
  const execSyncFn = options.execFileSyncFn ?? execFileSync;
  try {
    if (platform === "win32") {
      const netstat = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "netstat.exe");
      const out = execSyncFn(netstat, ["-ano"], {
        encoding: "utf8",
        windowsHide: true,
      });
      for (const line of String(out).split(/\r?\n/)) {
        if (!/\bTCP\b/i.test(line)) continue;
        if (!/(?:LISTENING|侦听)/i.test(line)) continue;
        const cols = line.trim().split(/\s+/);
        if (cols.length < 5) continue;
        const local = cols[1] ?? "";
        const localPort = local.includes("]:")
          ? Number(local.slice(local.lastIndexOf("]:") + 2))
          : Number(local.slice(local.lastIndexOf(":") + 1));
        if (localPort !== port) continue;
        const pid = Number(cols[cols.length - 1]);
        if (Number.isInteger(pid) && pid > 0) return pid;
      }
      return null;
    }
    const out = execSyncFn("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
      encoding: "utf8",
    })
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const pid = Number(out[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {number} port
 * @param {{
 *   timeoutMs?: number;
 *   pollMs?: number;
 *   findPid?: (port: number) => number | null;
 *   sleep?: (ms: number) => Promise<void>;
 *   now?: () => number;
 * }} [options]
 * @returns {Promise<boolean>}
 */
async function waitUntilPortFree(port, options = {}) {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const pollMs = options.pollMs ?? 80;
  const findPid = options.findPid ?? ((p) => findTcpListenPid(p));
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    if (!findPid(port)) return true;
    await sleep(pollMs);
  }
  return !findPid(port);
}

/**
 * @param {number} pid
 * @param {{
 *   platform?: NodeJS.Platform;
 *   execFileFn?: (
 *     file: string,
 *     args: readonly string[],
 *     options: { windowsHide?: boolean; timeout?: number },
 *     callback: (error: Error | null) => void,
 *   ) => void;
 * }} [options]
 * @returns {Promise<void>}
 */
function killListenTree(pid, options = {}) {
  const platform = options.platform ?? process.platform;
  const execFileFn =
    options.execFileFn ??
    ((file, args, opts, callback) => {
      execFile(file, args, opts, (error) => callback(error));
    });
  return new Promise((resolve) => {
    if (!Number.isInteger(pid) || pid <= 0) {
      resolve();
      return;
    }
    if (platform === "win32") {
      execFileFn(
        "taskkill",
        ["/F", "/T", "/PID", String(pid)],
        { windowsHide: true, timeout: 8000 },
        () => resolve(),
      );
      return;
    }
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* ESRCH */
    }
    resolve();
  });
}

/**
 * 若端口被占用则强杀 LISTEN 进程树，并等到空闲（或超时）。
 * excludePids：勿杀本 Electron / 刚 spawn 的子进程等。
 *
 * @param {number} port
 * @param {{
 *   platform?: NodeJS.Platform;
 *   excludePids?: ReadonlySet<number> | number[];
 *   findPid?: (port: number) => number | null;
 *   killTree?: (pid: number) => Promise<void>;
 *   waitFree?: (port: number) => Promise<boolean>;
 *   logInfo?: (msg: string) => void;
 *   logError?: (msg: string) => void;
 * }} [options]
 * @returns {Promise<boolean>} 端口最终是否空闲
 */
async function reclaimRuntimePort(port, options = {}) {
  const logInfo = options.logInfo ?? (() => {});
  const logError = options.logError ?? (() => {});
  const findPid = options.findPid ?? ((p) => findTcpListenPid(p, { platform: options.platform }));
  const killTree =
    options.killTree ?? ((pid) => killListenTree(pid, { platform: options.platform }));
  const waitFree =
    options.waitFree ??
    ((p) =>
      waitUntilPortFree(p, {
        findPid,
        timeoutMs: 5_000,
      }));

  const excluded = new Set(
    Array.isArray(options.excludePids)
      ? options.excludePids
      : options.excludePids
        ? [...options.excludePids]
        : [],
  );
  // 永远不杀自己
  if (typeof process.pid === "number") excluded.add(process.pid);

  const occupant = findPid(port);
  if (!occupant) return true;
  if (excluded.has(occupant)) {
    logInfo(`runtime 端口 ${port} 占用者 pid=${occupant} 在排除列表，跳过回收`);
    return waitFree(port);
  }

  logInfo(`回收 runtime 端口 ${port}：taskkill/kill pid=${occupant}`);
  try {
    await killTree(occupant);
  } catch (error) {
    logError(
      `回收 runtime 端口失败 pid=${occupant}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const free = await waitFree(port);
  if (!free) {
    logError(`回收后端口 ${port} 仍被占用`);
  }
  return free;
}

/**
 * 清端口 → spawn → 等就绪；子进程已退出（典型 EADDRINUSE）则再回收并有限重试。
 * 子进程仍存活但 health 超时：不重试，避免双开。
 *
 * `existingChild`：主进程可先 reclaim+spawn（与 IPC 初始化并行），稍后再传入本函数只做 wait/重试。
 *
 * @param {{
 *   port: number;
 *   maxAttempts?: number;
 *   existingChild?: import("node:child_process").ChildProcess | {
 *     exitCode: number | null;
 *     signalCode: NodeJS.Signals | null;
 *   } | null;
 *   reclaimPort: (port: number) => Promise<unknown>;
 *   spawnRuntime: () => import("node:child_process").ChildProcess | {
 *     exitCode: number | null;
 *     signalCode: NodeJS.Signals | null;
 *   };
 *   waitReady: () => Promise<boolean>;
 *   isProcessExited: (child: {
 *     exitCode: number | null;
 *     signalCode: NodeJS.Signals | null;
 *   }) => boolean;
 *   logInfo?: (msg: string) => void;
 * }} options
 */
async function startRuntimeGuarded(options) {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 2);
  const logInfo = options.logInfo ?? (() => {});
  /** @type {{ exitCode: number | null; signalCode: NodeJS.Signals | null } | null} */
  let child = options.existingChild ?? null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt === 1 && child) {
      // 沿用已 spawn 的子进程，不再二次回收
    } else {
      await options.reclaimPort(options.port);
      child = options.spawnRuntime();
    }
    const ready = await options.waitReady();
    if (ready) return { child, ready: true };

    const exited = options.isProcessExited(child);
    if (!exited || attempt >= maxAttempts) {
      return { child, ready: false };
    }
    logInfo(
      `runtime 启动失败且子进程已退出（常见 EADDRINUSE），回收端口后重试 ${attempt + 1}/${maxAttempts}`,
    );
  }

  return { child, ready: false };
}

module.exports = {
  findTcpListenPid,
  waitUntilPortFree,
  killListenTree,
  reclaimRuntimePort,
  startRuntimeGuarded,
};
