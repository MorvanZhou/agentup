/**
 * 停掉 spawn 出的子进程：先温和信号，超时再强杀。
 * 供 Desktop 退出时清理 runtime，避免孤儿占端口 / 锁住安装目录。
 *
 * Windows：打包态 runtime 是 ELECTRON_RUN_AS_NODE 的同名 AgentUp.exe，
 * `child.kill` 只打本 pid、不带进程树。实测无 `/F` 的 `taskkill /T` 对
 * Chromium/MCP 等孙子进程几乎总是失败，须直接 `/F /T`，并等 taskkill 回调
 * 后再结束（勿在 taskkill 未完成时仅靠 hardMs 放行，否则快速重开会撞 EADDRINUSE）。
 *
 * @param {import("node:child_process").ChildProcess | null | undefined} child
 * @param {{
 *   forceMs?: number;
 *   hardMs?: number;
 *   platform?: NodeJS.Platform;
 *   logInfo?: (msg: string) => void;
 *   logError?: (msg: string) => void;
 *   setTimeoutFn?: typeof setTimeout;
 *   clearTimeoutFn?: typeof clearTimeout;
 *   execFileFn?: (
 *     file: string,
 *     args: readonly string[],
 *     options: { windowsHide?: boolean; timeout?: number },
 *     callback: (error: Error | null) => void,
 *   ) => void;
 *   sleepFn?: (ms: number) => Promise<void>;
 * }} [options]
 * @returns {Promise<void>}
 */
function stopChildProcess(child, options = {}) {
  const platform = options.platform ?? process.platform;
  const logInfo = options.logInfo ?? (() => {});
  const logError = options.logError ?? (() => {});
  const execFileFn =
    options.execFileFn ??
    ((file, args, opts, callback) => {
      require("node:child_process").execFile(file, args, opts, (error) => callback(error));
    });
  const sleepFn =
    options.sleepFn ??
    ((ms) =>
      new Promise((resolve) => {
        (options.setTimeoutFn ?? setTimeout)(resolve, ms);
      }));

  if (!child || !childAlive(child)) {
    return Promise.resolve();
  }

  if (platform === "win32") {
    return stopChildWindows(child, {
      forceMs: options.forceMs ?? 0,
      hardMs: options.hardMs ?? 8_000,
      logInfo,
      logError,
      execFileFn,
      sleepFn,
      setTimeoutFn: options.setTimeoutFn,
      clearTimeoutFn: options.clearTimeoutFn,
    });
  }

  return stopChildUnix(child, {
    forceMs: options.forceMs ?? 1500,
    hardMs: options.hardMs ?? 2000,
    logInfo,
    logError,
    setTimeoutFn: options.setTimeoutFn ?? setTimeout,
    clearTimeoutFn: options.clearTimeoutFn ?? clearTimeout,
  });
}

/**
 * @param {import("node:child_process").ChildProcess} child
 * @param {{
 *   forceMs: number;
 *   hardMs: number;
 *   logInfo: (msg: string) => void;
 *   logError: (msg: string) => void;
 *   execFileFn: (
 *     file: string,
 *     args: readonly string[],
 *     options: { windowsHide?: boolean; timeout?: number },
 *     callback: (error: Error | null) => void,
 *   ) => void;
 *   sleepFn: (ms: number) => Promise<void>;
 *   setTimeoutFn?: typeof setTimeout;
 *   clearTimeoutFn?: typeof clearTimeout;
 * }} options
 */
async function stopChildWindows(child, options) {
  const exitPromise = new Promise((resolve) => {
    if (!childAlive(child)) {
      resolve();
      return;
    }
    child.once("exit", () => resolve());
  });

  if (options.forceMs > 0) {
    await options.sleepFn(options.forceMs);
  }
  if (!childAlive(child)) return;

  await new Promise((done) => {
    if (!child.pid) {
      done();
      return;
    }
    const args = ["/F", "/T", "/PID", String(child.pid)];
    options.execFileFn("taskkill", args, { windowsHide: true, timeout: 8000 }, (error) => {
      if (error && childAlive(child)) {
        options.logError(
          `taskkill /F /T pid=${child.pid} 失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      done();
    });
    options.logInfo(`stop child pid=${child.pid} taskkill /F /T`);
  });

  // taskkill 已返回后再竞态等 exit；hardMs 仅作兜底，避免僵尸句柄拖死退出
  await Promise.race([exitPromise, options.sleepFn(options.hardMs)]);
}

/**
 * @param {import("node:child_process").ChildProcess} child
 * @param {{
 *   forceMs: number;
 *   hardMs: number;
 *   logInfo: (msg: string) => void;
 *   logError: (msg: string) => void;
 *   setTimeoutFn: typeof setTimeout;
 *   clearTimeoutFn: typeof clearTimeout;
 * }} options
 */
function stopChildUnix(child, options) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      options.clearTimeoutFn(forceTimer);
      options.clearTimeoutFn(hardTimer);
      resolve();
    };
    child.once("exit", finish);

    const forceTimer = options.setTimeoutFn(() => {
      try {
        if (!childAlive(child) || !child.pid) return;
        child.kill("SIGKILL");
        options.logInfo(`stop child pid=${child.pid} SIGKILL`);
      } catch (error) {
        options.logError(`child 强杀失败：${error instanceof Error ? error.message : String(error)}`);
        finish();
      }
    }, options.forceMs);
    const hardTimer = options.setTimeoutFn(finish, options.hardMs);

    try {
      child.kill("SIGTERM");
      options.logInfo(`stop child pid=${child.pid ?? "?"} SIGTERM`);
    } catch (error) {
      options.logError(`child 温和停止失败：${error instanceof Error ? error.message : String(error)}`);
      finish();
    }
  });
}

/** @param {import("node:child_process").ChildProcess} child */
function childAlive(child) {
  return child.exitCode === null && child.signalCode === null;
}

module.exports = { stopChildProcess, childAlive };
