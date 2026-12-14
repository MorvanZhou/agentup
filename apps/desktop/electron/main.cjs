const { createOAuthLoopback } = require("./auth/oauth-loopback.cjs");
const { createGuestBrowserHost } = require("./guest-browser/host.cjs");
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, safeStorage, shell, systemPreferences, Tray } =
  require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { applyAppBadge } = require("./ui/app-badge.cjs");
const {
  flashTaskbarAttention,
  parseNoticeDeepLink,
  showSystemBanner,
} = require("./ui/system-banner.cjs");
const { createMenuBarController } = require("./ui/menu-bar.cjs");
const { ensureRuntimeModules } = require("./runtime/ensure-runtime-modules.cjs");
const {
  collectErasePaths,
  eraseLocalDataPaths,
  resolveAgentDataRoot,
  writeDataRootMarker,
} = require("./runtime/erase-local-data.cjs");
const {
  defaultExportZipName,
  exportDiagnosticsBundle,
} = require("./runtime/export-diagnostics.cjs");
const { resolveHostOpenPath, resolveUserWorkspacePath } = require("./runtime/user-workspace-path.cjs");
const { applicationMenuTemplate } = require("./ui/menu.cjs");
const {
  localeFromSystemTag,
  menuCopy,
  normalizeUiLocale,
} = require("./ui/menu-i18n.cjs");
const {
  shouldHideInsteadOfClose,
  shouldQuitWhenAllWindowsClosed,
} = require("./ui/window-lifecycle.cjs");
const {
  CHECK_INTERVAL_MS,
  checkForAppUpdate,
} = require("./update/app-update.cjs");
const { initLogger, logError, logInfo, logPath } = require("./lib/logger.cjs");
const {
  env: releaseEnv,
  backendUrl: releaseBackendUrl,
  webUrl: releaseWebUrl,
  downloadsUrl: releaseDownloadsUrl,
} = require("./config/release-config.cjs");
const { createSecretCrypto } = require("./auth/secret-crypto.cjs");
const { createSessionVault } = require("./auth/session-vault.cjs");
const { mergeShellEnv, resolveUserShellEnv } = require("./runtime/shell-env.cjs");
const { childAlive, stopChildProcess } = require("./runtime/stop-child.cjs");
const {
  reclaimRuntimePort,
  startRuntimeGuarded,
  waitUntilPortFree,
} = require("./runtime/ensure-runtime-port.cjs");
const {
  runtimeReadyDeadlineMs,
  waitForOwnRuntime: waitRuntimeHealth,
} = require("./runtime/wait-runtime-ready.cjs");
const { ensureHiddenConsole } = require("./runtime/windows-hidden-console.cjs");

const { randomBytes } = require("node:crypto");

/** 粘贴内存文件的临时目录与上限：与 from-path staging 的 512MB 磁盘上限一致。 */
const STAGED_IN_MEMORY_PREFIX = "agentup-paste-";
const STAGED_IN_MEMORY_MAX_BYTES = 512 * 1024 * 1024;
const STAGED_IN_MEMORY_TTL_MS = 60 * 60 * 1000;

function stagedInMemoryTempDir() {
  return path.join(os.tmpdir(), "agentup-paste");
}

/** 贴入文件名净化：basename + 去控制字符/空白，防路径注入。 */
function sanitizeStagedInMemoryName(raw) {
  const base = String(raw || "file")
    .split(/[\\/]/)
    .pop() // basename
    .replace(/[\u0000-\u001f<>:"|?*]/g, "_")
    .replace(/\s+/g, "_")
    .slice(0, 180);
  return base || "file";
}

/** 顺手清理超过 TTL 的历史粘贴临时文件；失败不阻塞本次上传。 */
async function cleanupStaleStagedInMemoryFiles(dir) {
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  const now = Date.now();
  for (const entry of entries) {
    try {
      const full = path.join(dir, entry.name);
      const st = await fsp.stat(full);
      if (now - st.mtimeMs > STAGED_IN_MEMORY_TTL_MS) await fsp.rm(full, { force: true });
    } catch {
      /* 已消失则忽略 */
    }
  }
}

const runtimeHost = "127.0.0.1";
const runtimePort = process.env.AGENTUP_RUNTIME_PORT || "47391";
const runtimeUrl = `http://${runtimeHost}:${runtimePort}`;
const desktopUrl = process.env.AGENTUP_DESKTOP_URL || "http://127.0.0.1:5173";
const appIconPath = path.join(
  __dirname,
  "assets",
  process.platform === "darwin" ? "icon.icns" : process.platform === "win32" ? "icon.ico" : "icon.png",
);

/** 开发态 `electron .` 时 app.getName/getVersion 仍是 Electron 自身，About 需显式覆盖。 */
const desktopPkg = require("../package.json");
const appProductName =
  typeof desktopPkg.productName === "string" && desktopPkg.productName.trim()
    ? desktopPkg.productName.trim()
    : "AgentUp";
const appProductVersion =
  typeof desktopPkg.version === "string" && desktopPkg.version.trim() ? desktopPkg.version.trim() : "0.0.0";
app.setName(appProductName);
// Windows toast 要认这个 ID，须与 electron-builder appId 一致；开发态不设则横幅被系统丢掉。
if (process.platform === "win32") app.setAppUserModelId("com.agentup.app");

/* nativeTheme 跟随应用主题（system/light/dark），DevTools / 菜单与内容一致。 */

initLogger();
logInfo(
  `start packaged=${app.isPackaged} env=${releaseEnv} backend=${releaseBackendUrl} web=${releaseWebUrl} downloads=${releaseDownloadsUrl} platform=${process.platform} version=${appProductVersion} electron=${app.getVersion()}`,
);

/** 应用更新检查进行中时忽略重复点击 / 轮询。 */
let appUpdateCheckInFlight = false;
/** @type {ReturnType<typeof setInterval> | null} */
let appUpdateTimer = null;

/**
 * @param {{ interactive: boolean }} opts
 * interactive=true：菜单手动检查，始终回报结果；false：静默轮询，仅有新版本时通知。
 */
async function runAppUpdateCheck(opts) {
  if (appUpdateCheckInFlight) return;
  if (process.platform !== "darwin" && process.platform !== "win32") return;
  if (!releaseDownloadsUrl) return;
  appUpdateCheckInFlight = true;
  if (opts.interactive) {
    sendToAllRenderers("agentup:update-check-result", { status: "checking" });
  }
  try {
    const result = await checkForAppUpdate({
      downloadsBase: releaseDownloadsUrl,
      platform: process.platform,
      currentVersion: appProductVersion,
    });
    if (result.updateAvailable) {
      sendToAllRenderers("agentup:update-check-result", {
        status: "available",
        latestVersion: result.latestVersion,
        currentVersion: result.currentVersion,
        downloadUrl: result.downloadUrl,
        sha512: result.sha512,
        fileName: result.fileName,
      });
    } else if (opts.interactive) {
      sendToAllRenderers("agentup:update-check-result", {
        status: "up-to-date",
        latestVersion: result.latestVersion,
        currentVersion: result.currentVersion,
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logError(`检查更新失败：${message}`);
    if (opts.interactive) {
      sendToAllRenderers("agentup:update-check-result", {
        status: "error",
        message,
      });
    }
  } finally {
    appUpdateCheckInFlight = false;
  }
}

/** 登录回调页「打开 AgentUp」按钮：agentup://open */
const DEEP_LINK_SCHEME = "agentup";

if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, [
      path.resolve(process.argv[1]),
    ]);
  }
} else {
  app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
}

/** 壳层菜单语言：启动先按系统，渲染进程 applyUiLocale 后再对齐 agentup.locale。 */
let uiLocale = localeFromSystemTag(typeof app.getLocale === "function" ? app.getLocale() : "");

const menuBar = createMenuBarController({
  platform: process.platform,
  Tray,
  Menu,
  nativeImage,
  iconPath: path.join(__dirname, "assets", "icon.png"),
  productName: appProductName,
  locale: uiLocale,
  onOpen: focusAppWindows,
});

function applyApplicationMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      applicationMenuTemplate({
        locale: uiLocale,
        onEraseLocalData: () => {
          void confirmAndEraseLocalData();
        },
        onExportLogs: () => {
          void confirmAndExportLogs();
        },
        onCheckForUpdates: () => {
          void runAppUpdateCheck({ interactive: true });
        },
      }),
    ),
  );
}

/**
 * @param {unknown} next
 * @returns {"zh" | "en"}
 */
function applyUiLocale(next) {
  const normalized = normalizeUiLocale(next) || uiLocale;
  uiLocale = normalized;
  menuBar.setLocale(uiLocale);
  applyApplicationMenu();
  return uiLocale;
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

/** @type {import("node:child_process").ChildProcess | null} */
let runtime = null;
if (gotSingleInstanceLock) {
  app.on("second-instance", (_event, argv) => {
    const url = argv.find((arg) => typeof arg === "string" && arg.startsWith(`${DEEP_LINK_SCHEME}://`));
    if (url) {
      logInfo(`deep-link second-instance ${url}`);
      handleDeepLink(url);
      return;
    }
    focusAppWindows();
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    logInfo(`deep-link open-url ${url}`);
    handleDeepLink(url);
  });
}

/** 窗口还在加载时先记下，等渲染进程起来再取；已加载则直接推给监听。 */
let pendingSystemBanner = null;

function deliverSystemBanner(target) {
  focusAppWindows();
  const ready = BrowserWindow.getAllWindows().filter(
    (win) => !win.isDestroyed() && !win.webContents.isLoading(),
  );
  if (ready.length === 0) {
    pendingSystemBanner = target;
    return;
  }
  pendingSystemBanner = null;
  for (const win of ready) win.webContents.send("agentup:system-banner-open", target);
}

/** Windows toast 按钮走协议激活；其它深链只拉前台。 */
function handleDeepLink(url) {
  const notice = parseNoticeDeepLink(url);
  if (notice) {
    deliverSystemBanner(notice);
    return;
  }
  focusAppWindows();
}

function focusAppWindows() {
  const windows = BrowserWindow.getAllWindows();
  if (windows.length === 0) {
    if (app.isReady()) createWindow();
    return;
  }
  for (const win of windows) {
    if (win.isMinimized()) win.restore();
    // 拉前台前先停掉黄闪，避免 focus 后仍闪。
    if (typeof win.flashFrame === "function") win.flashFrame(false);
    win.show();
    win.focus();
  }
  if (process.platform === "darwin" && app.dock) app.dock.show();
}

/** 互动列 WebContentsView 宿主；createWindow 后挂上。 */
let guestBrowserHost = null;

/** macOS ⌘Q / 全清退出时为 true，关窗不再 hide。 */
let isQuitting = false;

function createWindow() {
  const darwin = process.platform === "darwin";
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    // 与界面 730px 桌面断点对齐，避免缩到移动端布局（尚未做移动端适配）
    minWidth: 730,
    minHeight: 620,
    backgroundColor: "#191919",
    title: "AgentUp",
    icon: appIconPath,
    // Windows 常显窗口菜单（File / Help…）；macOS 应用菜单在系统顶栏，autoHide 无影响
    autoHideMenuBar: darwin,
    titleBarStyle: darwin ? "hiddenInset" : "default",
    // 72px 轨：灯组约 52×12，左右各 ~10px；y 与渲染层 --app-titlebar-inset 对齐
    trafficLightPosition: darwin ? { x: 10, y: 18 } : undefined,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });
  // macOS：⌘W / 红灯 → hide，保留 Vue 与会话内存；⌘Q 才销毁。
  window.on("close", (event) => {
    if (!shouldHideInsteadOfClose(process.platform, isQuitting)) return;
    event.preventDefault();
    window.hide();
  });
  window.webContents.on("did-fail-load", (_event, code, description, url) => {
    logError(`did-fail-load code=${code} desc=${description} url=${url}`);
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    logError(`render-process-gone reason=${details.reason} exitCode=${details.exitCode}`);
  });
  window.webContents.on("console-message", (_event, level, message, line, sourceId) => {
    const tag = ["verbose", "info", "warning", "error"][level] ?? String(level);
    if (tag === "error" || tag === "warning") logError(`renderer[${tag}] ${message} (${sourceId}:${line})`);
    else logInfo(`renderer[${tag}] ${message}`);
  });

  if (app.isPackaged) {
    const page = path.join(__dirname, "../dist/renderer/index.html");
    logInfo(`loadFile ${page}`);
    void window.loadFile(page).catch((error) => {
      logError(`loadFile 失败：${error instanceof Error ? error.message : String(error)}`);
    });
  } else {
    logInfo(`loadURL ${desktopUrl}`);
    void window.loadURL(desktopUrl);
  }
  if (!app.isPackaged && process.env.AGENTUP_OPEN_DEVTOOLS === "1") {
    window.webContents.openDevTools({ mode: "right" });
  }
  return window;
}

function sendToAllRenderers(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

function ensureGuestBrowserHost() {
  if (guestBrowserHost) return guestBrowserHost;
  guestBrowserHost = createGuestBrowserHost({
    getWindow: () => BrowserWindow.getAllWindows()[0] ?? null,
    userDataRoot: () => dataRoot(),
    sendToRenderer: sendToAllRenderers,
    isFileAllowed: (filePath) => {
      // file: 仅允许落在本机 dataRoot 下（同步粗检；细门禁仍靠 open-path 路径）
      try {
        const root = path.resolve(dataRoot());
        const target = path.resolve(filePath);
        const rel = path.relative(root, target);
        return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
      } catch {
        return false;
      }
    },
    logInfo,
    logError,
  });
  return guestBrowserHost;
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  initLogger(app.getPath("logs"));
  logInfo(`userData=${app.getPath("userData")} logs=${logPath()}`);

  // 采用户 login shell 环境后再起 runtime，使打包 App 内 bash 能找到 nvm/Homebrew 等本机工具
  const shellEnv = await resolveUserShellEnv({ logInfo, logError });
  Object.assign(process.env, mergeShellEnv(process.env, shellEnv));

  // 打包态 runtime 依赖是 node_modules.tgz（见 pack-runtime-modules.cjs）；此处展开后再 spawn
  let packagedRuntimeRoot = null;
  if (app.isPackaged) {
    try {
      packagedRuntimeRoot = ensureRuntimeModules({
        runtimeRoot: path.join(process.resourcesPath, "runtime"),
        userDataRoot: app.getPath("userData"),
        appVersion: app.getVersion(),
        logInfo,
        logError,
      });
    } catch (error) {
      logError(`展开 runtime 依赖失败：${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  }

  // 先回收残留端口再 spawn，与后续 IPC 初始化并行加载；秒退重试见下方 startRuntimeGuarded
  const runtimePortNumber = Number(runtimePort);
  await reclaimRuntimePort(runtimePortNumber, {
    excludePids: [process.pid],
    logInfo,
    logError,
  });
  runtime = spawnRuntime(packagedRuntimeRoot);
  runtime.on("exit", (code, signal) => {
    logError(`runtime 退出：code=${code ?? "null"} signal=${signal ?? "null"}`);
  });

  if (process.platform === "darwin" && app.dock) {
    app.dock.setIcon(path.join(__dirname, "assets", "icon.png"));
  }
  menuBar.attach();
  const sessionVault = createSessionVault({
    safeStorage,
    userDataPath: app.getPath("userData"),
    fs: fsp,
    path,
  });
  const secretCrypto = createSecretCrypto({ safeStorage });
  const oauthLoopback = createOAuthLoopback({ onOpenApp: focusAppWindows });
  ipcMain.handle("agentup:session-read", () => sessionVault.read());
  ipcMain.handle("agentup:session-write", (_event, session) => sessionVault.write(session));
  ipcMain.handle("agentup:session-clear", () => sessionVault.clear());
  ipcMain.handle("agentup:secret-ready", () => secretCrypto.encryptionReady());
  ipcMain.handle("agentup:secret-encrypt", (_event, plaintext) => secretCrypto.encrypt(plaintext));
  ipcMain.handle("agentup:secret-decrypt", (_event, cipher) => secretCrypto.decrypt(cipher));
  ipcMain.handle("agentup:open-external", async (_event, rawUrl) => {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) throw new Error("链接无效");
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error("链接无效");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("只允许打开 http(s) 链接");
    }
    await shell.openExternal(parsed.toString());
  });
  // 互动列 Guest WebContentsView：create / navigate / bounds / 导航
  const guestHost = ensureGuestBrowserHost();
  ipcMain.handle("agentup:guest-browser-create", (_event, input) => guestHost.create(input || {}));
  ipcMain.handle("agentup:guest-browser-destroy", (_event, id) => guestHost.destroy(id));
  ipcMain.handle("agentup:guest-browser-navigate", (_event, id, url) => guestHost.navigate(id, url));
  ipcMain.handle("agentup:guest-browser-set-bounds", (_event, id, bounds) =>
    guestHost.setBounds(id, bounds || {}),
  );
  ipcMain.handle("agentup:guest-browser-set-visible", (_event, id, visible) =>
    guestHost.setVisible(id, visible),
  );
  ipcMain.handle("agentup:guest-browser-focus-visible", (_event, id, bounds) =>
    guestHost.focusVisible(id, bounds || {}),
  );
  ipcMain.handle("agentup:guest-browser-hide-all", () => guestHost.hideAll());
  ipcMain.handle("agentup:guest-browser-go-back", (_event, id) => guestHost.goBack(id));
  ipcMain.handle("agentup:guest-browser-go-forward", (_event, id) => guestHost.goForward(id));
  ipcMain.handle("agentup:guest-browser-reload", (_event, id) => guestHost.reload(id));
  ipcMain.handle("agentup:guest-browser-get-state", (_event, id) => guestHost.getState(id));
  ipcMain.handle("agentup:guest-browser-ensure-agent", () => guestHost.ensureAgentTab());
  ipcMain.handle("agentup:guest-browser-select-agent", (_event, id) =>
    guestHost.selectAgentGuest(id),
  );
  ipcMain.handle("agentup:oauth-loopback-start", (_event, locale) =>
    oauthLoopback.start(locale === "en" || locale === "zh" ? locale : undefined),
  );
  ipcMain.handle("agentup:oauth-loopback-wait", (_event, timeoutMs) =>
    oauthLoopback.waitForCode(typeof timeoutMs === "number" ? timeoutMs : undefined),
  );
  ipcMain.handle("agentup:oauth-loopback-take-pending", () => oauthLoopback.takePending());
  ipcMain.handle("agentup:oauth-loopback-cancel-wait", () => oauthLoopback.cancelWait());
  ipcMain.handle("agentup:oauth-loopback-stop", () => oauthLoopback.stop());
  ipcMain.handle("agentup:web-url", () => {
    const fromEnv = process.env.AGENTUP_WEB_URL?.trim();
    return (fromEnv || releaseWebUrl || "http://127.0.0.1:3000").replace(/\/$/, "");
  });
  // 设置「关于」与系统 About 同源：产品名 / package.json 版本（开发态勿用 Electron 版本）
  ipcMain.handle("agentup:app-about", () => ({
    name: appProductName,
    version: appProductVersion,
  }));
  // 粘贴的内存文件（截图等）拿不到磁盘路径：主进程写临时文件返回路径，
  // 渲染层继续走 from-path 复制 staging，字节不经 base64 / JSON。
  ipcMain.handle("agentup:stage-in-memory-file", async (_event, name, bytes) => {
    if (!(bytes instanceof ArrayBuffer) && !ArrayBuffer.isView(bytes)) return null;
    const size = bytes.byteLength;
    if (size === 0 || size > STAGED_IN_MEMORY_MAX_BYTES) return null;
    const dir = stagedInMemoryTempDir();
    await fsp.mkdir(dir, { recursive: true });
    await cleanupStaleStagedInMemoryFiles(dir).catch(() => {});
    const fileName = `${STAGED_IN_MEMORY_PREFIX}${randomBytes(4).toString("hex")}-${sanitizeStagedInMemoryName(name)}`;
    const filePath = path.join(dir, fileName);
    await fsp.writeFile(filePath, Buffer.from(bytes));
    return filePath;
  });
  ipcMain.handle("agentup:discard-staged-temp-file", async (_event, filePath) => {
    if (typeof filePath !== "string") return;
    const resolved = path.resolve(filePath);
    const dir = stagedInMemoryTempDir();
    // 只删自己管理的粘贴临时目录内文件，拒绝任意路径
    if (!resolved.startsWith(`${path.resolve(dir)}${path.sep}`)) return;
    await fsp.rm(resolved, { force: true }).catch(() => {});
  });
  ipcMain.handle("agentup:select-skill-package", async (_event, kind) => {
    const window = BrowserWindow.getFocusedWindow();
    if (kind !== "directory" && kind !== "zip") throw new Error("选择类型无效");
    const result =
      kind === "directory"
        ? await dialog.showOpenDialog(window, {
            title: "选择 Skill 文件夹",
            properties: ["openDirectory"],
          })
        : await dialog.showOpenDialog(window, {
            title: "选择 Skill ZIP",
            properties: ["openFile"],
            filters: [{ name: "ZIP", extensions: ["zip"] }],
          });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle("agentup:select-directory", async () => {
    const window = BrowserWindow.getFocusedWindow();
    const result = await dialog.showOpenDialog(window, {
      title: "选择项目目录",
      properties: ["openDirectory"],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle("agentup:select-save-path", async (_event, defaultName) => {
    const window = BrowserWindow.getFocusedWindow();
    const suggested =
      typeof defaultName === "string" && defaultName.trim() ? defaultName.trim() : "skill.zip";
    const result = await dialog.showSaveDialog(window, {
      title: "导出 Skill",
      defaultPath: suggested,
      filters: [{ name: "ZIP", extensions: ["zip"] }],
    });
    return result.canceled ? null : result.filePath ?? null;
  });
  ipcMain.handle("agentup:open-visit-directory", async (_event, directory) => {
    if (typeof directory !== "string") throw new Error("目录无效");
    const root = await fsp.realpath(dataRoot());
    const target = await fsp.realpath(directory);
    const relative = path.relative(root, target);
    const parts = relative.split(path.sep);
    if (relative.startsWith("..") || path.isAbsolute(relative) || parts.length !== 4 || parts[0] !== "users" || parts[2] !== "agents") {
      throw new Error("只能打开已招募 Agent 的本机目录");
    }
    const failure = await shell.openPath(target);
    if (failure) throw new Error(failure);
  });
  ipcMain.handle("agentup:reveal-in-folder", async (_event, targetPath) => {
    const target = await resolveUserWorkspacePath(targetPath, dataRoot(), "只能显示本机工作文件");
    shell.showItemInFolder(target);
  });
  ipcMain.handle("agentup:open-path", async (_event, targetPath) => {
    const target = await resolveUserWorkspacePath(targetPath, dataRoot(), "只能打开本机工作文件");
    const failure = await shell.openPath(target);
    if (failure) throw new Error(failure);
  });
  // 聊天 Markdown 链化的工作区外绝对路径：存在且非敏感根才系统打开
  ipcMain.handle("agentup:open-host-path", async (_event, targetPath) => {
    const target = await resolveHostOpenPath(targetPath, "无法打开该文件");
    const failure = await shell.openPath(target);
    if (failure) throw new Error(failure);
  });
  ipcMain.handle("agentup:set-theme-source", (_event, mode) => {
    if (mode !== "system" && mode !== "light" && mode !== "dark") {
      throw new Error("主题无效");
    }
    nativeTheme.themeSource = mode;
  });
  ipcMain.handle("agentup:set-app-badge", (_event, count) => {
    applyAppBadge(count, {
      platform: process.platform,
      dock: app.dock,
      setBadgeCount: (value) => app.setBadgeCount(value),
    });
  });
  ipcMain.handle("agentup:show-system-banner", (_event, payload) => {
    showSystemBanner(payload, {
      platform: process.platform,
      Notification,
      isSupported: () => (typeof Notification.isSupported === "function" ? Notification.isSupported() : true),
      icon: appIconPath,
      flashTaskbar() {
        flashTaskbarAttention({
          platform: process.platform,
          getWindows: () => BrowserWindow.getAllWindows(),
        });
      },
      onClick(target) {
        deliverSystemBanner(target);
      },
    });
  });
  ipcMain.handle("agentup:take-pending-system-banner", () => {
    const pending = pendingSystemBanner;
    pendingSystemBanner = null;
    return pending;
  });
  ipcMain.handle("agentup:set-menu-bar-unread", (_event, count) => menuBar.setUnread(count));
  ipcMain.handle("agentup:check-for-updates", async () => {
    await runAppUpdateCheck({ interactive: true });
  });
  ipcMain.handle("agentup:open-update-download", async (_event, rawUrl) => {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) throw new Error("链接无效");
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error("链接无效");
    }
    if (parsed.protocol !== "https:") {
      throw new Error("更新下载只允许 https");
    }
    const allowedHost = (() => {
      try {
        return new URL(releaseDownloadsUrl).host;
      } catch {
        return "";
      }
    })();
    if (!allowedHost || parsed.host !== allowedHost) {
      throw new Error("更新下载域名不匹配");
    }
    await shell.openExternal(parsed.toString());
  });
  ipcMain.handle("agentup:set-menu-bar-visible", (_event, visible) => {
    menuBar.setVisible(visible);
  });
  // 界面语言 → 应用菜单 / 状态栏右键文案
  ipcMain.handle("agentup:set-ui-locale", (_event, locale) => applyUiLocale(locale));
  // themeSource 非 system 时 matchMedia 不再反映真实系统外观，故走本机 API
  ipcMain.on("agentup:system-prefers-dark", (event) => {
    event.returnValue = systemPrefersDark();
  });
  if (process.platform === "darwin") {
    systemPreferences.subscribeNotification("AppleInterfaceThemeChangedNotification", () => {
      const prefersDark = systemPrefersDark();
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send("agentup:system-theme-changed", prefersDark);
      }
    });
  }
  // macOS「关于 AgentUp」：显式写入产品名与 package.json 版本（避免开发态显示 Electron）
  app.setAboutPanelOptions({
    applicationName: appProductName,
    applicationVersion: appProductVersion,
    version: appProductVersion,
  });
  try {
    await writeDataRootMarker({
      userDataPath: app.getPath("userData"),
      agentDataRoot: dataRoot(),
    });
  } catch (error) {
    logError(`写入 data-root 标记失败：${error instanceof Error ? error.message : String(error)}`);
  }
  applyApplicationMenu();
  const readyMs = runtimeReadyDeadlineMs({ platform: process.platform, packaged: app.isPackaged });
  logInfo(`等待 runtime 就绪 ${runtimeUrl}（最长 ${readyMs}ms；已预回收端口，失败且秒退会再试）`);
  const guarded = await startRuntimeGuarded({
    port: runtimePortNumber,
    maxAttempts: 2,
    existingChild: runtime,
    reclaimPort: async (port) => {
      await reclaimRuntimePort(port, {
        excludePids: [process.pid],
        logInfo,
        logError,
      });
    },
    spawnRuntime: () => {
      const child = spawnRuntime(packagedRuntimeRoot);
      child.on("exit", (code, signal) => {
        logError(`runtime 退出：code=${code ?? "null"} signal=${signal ?? "null"}`);
      });
      runtime = child;
      return child;
    },
    waitReady: () => waitForOwnRuntime(),
    isProcessExited: (child) => child.exitCode !== null || child.signalCode !== null,
    logInfo,
  });
  runtime = guarded.child;
  const healthy = guarded.ready;
  if (!healthy) {
    logError(
      `runtime 未就绪：${runtimeUrl}。常见原因：1) Win 冷启动仍超时 2) EADDRINUSE 旧 AgentUp/runtime 占 ${runtimeHost}:${runtimePort}。可查 runtime.log；或设 AGENTUP_RUNTIME_READY_MS 加大等待。`,
    );
  } else {
    logInfo(`runtime 就绪：${runtimeUrl}`);
  }
  createWindow();
  // 控制面 loopback：runtime theater POST /ensure → 起 Agent Tab + CDP
  void ensureGuestBrowserHost()
    .startControlServer()
    .catch((error) => {
      logError(
        `guest-browser control 启动失败：${error instanceof Error ? error.message : String(error)}`,
      );
    });
  // Windows toast 按钮在应用未运行时会再启一份进程；冷启动 argv 里带 notice 深链。
  const launchUrl = process.argv.find(
    (arg) => typeof arg === "string" && arg.startsWith(`${DEEP_LINK_SCHEME}://`),
  );
  if (launchUrl) handleDeepLink(launchUrl);
  // 启动后稍晚静默查一次，再每 4 小时；有新版本才推提示条
  setTimeout(() => {
    void runAppUpdateCheck({ interactive: false });
  }, 15_000);
  if (appUpdateTimer) clearInterval(appUpdateTimer);
  appUpdateTimer = setInterval(() => {
    void runAppUpdateCheck({ interactive: false });
  }, CHECK_INTERVAL_MS);
  if (typeof appUpdateTimer.unref === "function") appUpdateTimer.unref();
});

/** 退出时先 SIGTERM，超时再 SIGKILL，避免关窗/Cmd+Q 后 runtime 孤儿占端口。 */
let stoppingRuntime = false;
/** 全清数据后直接 exit，避免 before-quit 再写已删目录。 */
let erasingLocalData = false;

async function stopRuntime() {
  const child = runtime;
  runtime = null;
  await stopChildProcess(child, { logInfo, logError });
  // 退出契约：进程停掉后还要等固定端口空闲，否则快速重开会撞 EADDRINUSE
  const portNumber = Number(runtimePort);
  if (Number.isInteger(portNumber) && portNumber > 0) {
    const free = await waitUntilPortFree(portNumber, { timeoutMs: 5_000 });
    if (!free) {
      logError(`runtime 停止后端口 ${portNumber} 仍被占用，尝试再回收一次`);
      await reclaimRuntimePort(portNumber, {
        excludePids: [process.pid],
        logInfo,
        logError,
      });
    } else {
      logInfo(`runtime 端口 ${portNumber} 已空闲`);
    }
  }
}

let exportingLogs = false;

async function confirmAndExportLogs() {
  if (exportingLogs) return;
  const copy = menuCopy(uiLocale);
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined;
  const confirm = await dialog.showMessageBox(parent, {
    type: "info",
    buttons: [copy.exportLogsConfirmCancel, copy.exportLogsConfirmOk],
    defaultId: 1,
    cancelId: 0,
    title: copy.exportLogsConfirmTitle,
    message: copy.exportLogsConfirmMessage,
    detail: copy.exportLogsConfirmDetail,
  });
  if (confirm.response !== 1) return;

  const save = await dialog.showSaveDialog(parent, {
    title: copy.exportLogs,
    defaultPath: defaultExportZipName(),
    filters: [{ name: "ZIP", extensions: ["zip"] }],
  });
  if (save.canceled || !save.filePath) return;

  const zipPath = save.filePath.toLowerCase().endsWith(".zip")
    ? save.filePath
    : `${save.filePath}.zip`;

  exportingLogs = true;
  try {
    await exportDiagnosticsBundle({
      agentDataRoot: dataRoot(),
      logsPath: path.dirname(logPath()),
      zipPath,
      meta: {
        appVersion: app.getVersion(),
        electronVersion: process.versions.electron,
        locale: uiLocale,
        packaged: app.isPackaged,
        platform: process.platform,
        arch: process.arch,
      },
    });
    logInfo(`exported diagnostics ${zipPath}`);
    const done = await dialog.showMessageBox(parent, {
      type: "info",
      buttons: [copy.exportLogsDoneOk, copy.exportLogsDoneReveal],
      defaultId: 0,
      cancelId: 0,
      title: copy.exportLogsDoneTitle,
      message: copy.exportLogsDoneMessage,
      detail: zipPath,
    });
    if (done.response === 1) {
      shell.showItemInFolder(zipPath);
    }
  } catch (error) {
    logError(`导出日志失败：${error instanceof Error ? error.message : String(error)}`);
    await dialog.showMessageBox(parent, {
      type: "error",
      buttons: [copy.exportLogsFailedOk],
      defaultId: 0,
      title: copy.exportLogsFailedTitle,
      message: copy.exportLogsFailedMessage,
      detail: error instanceof Error ? error.message : String(error),
    });
  } finally {
    exportingLogs = false;
  }
}

async function confirmAndEraseLocalData() {
  if (erasingLocalData) return;
  const copy = menuCopy(uiLocale);
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined;
  const result = await dialog.showMessageBox(parent, {
    type: "warning",
    buttons: [copy.eraseConfirmCancel, copy.eraseConfirmOk],
    defaultId: 0,
    cancelId: 0,
    title: copy.eraseConfirmTitle,
    message: copy.eraseConfirmMessage,
    detail: copy.eraseConfirmDetail,
  });
  if (result.response !== 1) return;

  erasingLocalData = true;
  stoppingRuntime = true;
  try {
    await stopRuntime();
    const paths = collectErasePaths({
      agentDataRoot: dataRoot(),
      userDataPath: app.getPath("userData"),
      logsPath: path.dirname(logPath()),
    });
    await eraseLocalDataPaths({ paths, logInfo, logError });
  } catch (error) {
    erasingLocalData = false;
    stoppingRuntime = false;
    logError(`全清本机数据失败：${error instanceof Error ? error.message : String(error)}`);
    await dialog.showMessageBox(parent, {
      type: "error",
      buttons: [copy.eraseFailedOk],
      defaultId: 0,
      title: copy.eraseFailedTitle,
      message: copy.eraseFailedMessage,
      detail: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  app.exit(0);
}

app.on("before-quit", (event) => {
  // 先打退出标，后续 close 不再 hide，否则 ⌘Q 会被 hide 挡住。
  isQuitting = true;
  if (erasingLocalData) return;
  if (!runtime || !childAlive(runtime) || stoppingRuntime) return;
  event.preventDefault();
  stoppingRuntime = true;
  void stopRuntime().finally(() => {
    app.quit();
  });
});

app.on("window-all-closed", () => {
  // macOS 关窗多为 hide，此回调少见；Windows/Linux 关光即退。
  if (shouldQuitWhenAllWindowsClosed()) app.quit();
});

// 点 Dock 图标：已 hide 的窗 show；若无窗则新建（focusAppWindows）
app.on("activate", () => {
  focusAppWindows();
});

app.on("will-quit", () => {
  if (guestBrowserHost) {
    void guestBrowserHost.dispose().catch(() => undefined);
    guestBrowserHost = null;
  }
});

/**
 * @param {string | null} packagedRuntimeRoot 打包态经 ensureRuntimeModules 解析后的 runtime 根
 */
function spawnRuntime(packagedRuntimeRoot) {
  const env = { ...process.env };
  if (!env.AGENTUP_BACKEND_URL?.trim()) {
    env.AGENTUP_BACKEND_URL = releaseBackendUrl;
  }
  // 平台 MCP npm 选源：国内友好偏好读界面语言（与时区信号并用）
  env.AGENTUP_UI_LOCALE = uiLocale;
  const cli = runtimeCliPath(packagedRuntimeRoot);
  logInfo(`spawn runtime cli=${cli} backend=${env.AGENTUP_BACKEND_URL}`);
  if (app.isPackaged) {
    env.ELECTRON_RUN_AS_NODE = "1";
    // SDK 接入：runtime 用本机 Electron 当 Node 跑 afterPack 注入的 npm-cli.js
    const bundledNpmCli = path.join(process.resourcesPath, "npm", "bin", "npm-cli.js");
    if (fs.existsSync(bundledNpmCli)) {
      env.AGENTUP_NPM_CLI = bundledNpmCli;
    } else {
      logInfo(`packaged npm missing at ${bundledNpmCli}（SDK 接入将回落系统 npm）`);
    }
    // 预置 local Agent 模板（浏览器/电脑/微信助手）
    const presetAgentsRoot = path.join(process.resourcesPath, "preset-agents");
    if (fs.existsSync(presetAgentsRoot)) {
      env.AGENTUP_PRESET_AGENTS_ROOT = presetAgentsRoot;
    } else {
      logInfo(`packaged preset-agents missing at ${presetAgentsRoot}`);
    }
    const logDir = path.dirname(logPath());
    const stdout = fs.openSync(path.join(logDir, "runtime.log"), "a");
    const stderr = fs.openSync(path.join(logDir, "runtime.log"), "a");
    const cwd = packagedRuntimeRoot || path.join(process.resourcesPath, "runtime");
    // Windows：打包 GUI 通常无 TTY → windowsHide 藏 runtime；有 TTY 则继承防孙子闪窗
    const hiddenConsole = process.platform === "win32" && ensureHiddenConsole();
    if (hiddenConsole) {
      env.AGENTUP_HIDDEN_CONSOLE = "1";
    }
    return spawn(process.execPath, [cli], {
      stdio: ["ignore", stdout, stderr],
      env,
      cwd,
      windowsHide: !hiddenConsole,
    });
  }
  // 开发态从终端拉起：标记可继承控制台，bash 勿再 CREATE_NO_WINDOW
  if (process.platform === "win32" && ensureHiddenConsole()) {
    env.AGENTUP_HIDDEN_CONSOLE = "1";
  }
  return spawn(process.env.AGENTUP_NODE || "node", [cli], {
    stdio: "inherit",
    env,
    windowsHide: false,
  });
}

/**
 * @param {string | null} packagedRuntimeRoot
 */
function runtimeCliPath(packagedRuntimeRoot) {
  if (app.isPackaged) {
    const root = packagedRuntimeRoot || path.join(process.resourcesPath, "runtime");
    return path.join(root, "dist", "local", "cli.js");
  }
  return path.join(__dirname, "../../runtime/dist/local/cli.js");
}

function dataRoot() {
  return resolveAgentDataRoot({ env: process.env, homedir: os.homedir() });
}

/**
 * 真实系统是否深色（不受应用 themeSource 覆盖影响）。
 * darwin 上 themeSource≠system 时 shouldUseDarkColors / prefers-color-scheme 会跟着应用走，
 * 故读用户默认值 AppleInterfaceStyle。
 */
function systemPrefersDark() {
  if (process.platform === "darwin") {
    return systemPreferences.getUserDefault("AppleInterfaceStyle", "string") === "Dark";
  }
  return nativeTheme.shouldUseDarkColorsForSystemUi ?? nativeTheme.shouldUseDarkColors;
}

function runtimeProcessExited() {
  if (!runtime) return true;
  return runtime.exitCode !== null || runtime.signalCode !== null;
}

/** 确认是本进程拉起的 runtime，避免端口被旧 AgentUp 占用时误判 /health 成功。 */
function waitForOwnRuntime() {
  return waitRuntimeHealth({
    runtimeUrl,
    runtimePort,
    packaged: app.isPackaged,
    platform: process.platform,
    isProcessExited: runtimeProcessExited,
    getExitCode: () => (runtime ? runtime.exitCode : null),
    expectedBackendUrl: process.env.AGENTUP_BACKEND_URL || releaseBackendUrl || "",
    logError,
  });
}
