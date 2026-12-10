const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("agentUp", {
  platform: process.platform,
  readSession: () => ipcRenderer.invoke("agentup:session-read"),
  saveSession: (session) => ipcRenderer.invoke("agentup:session-write", session),
  clearSession: () => ipcRenderer.invoke("agentup:session-clear"),
  secretEncryptionReady: () => ipcRenderer.invoke("agentup:secret-ready"),
  encryptSecret: (plaintext) => ipcRenderer.invoke("agentup:secret-encrypt", plaintext),
  decryptSecret: (cipher) => ipcRenderer.invoke("agentup:secret-decrypt", cipher),
  selectSkillPackage: (kind) => ipcRenderer.invoke("agentup:select-skill-package", kind),
  /** 取用户选择/拖拽文件的本地绝对路径（粘贴的内存文件拿不到，返回 null）。 */
  filePathForStaging: (file) => {
    try {
      return webUtils.getPathForFile(file) || null;
    } catch {
        return null;
    }
  },
  /** 粘贴的内存文件：主进程写临时文件并返回路径（之后走 from-path 复制）。 */
  stageInMemoryFile: (name, bytes) => ipcRenderer.invoke("agentup:stage-in-memory-file", name, bytes),
  /** staging 完成后删除粘贴临时文件。 */
  discardStagedTempFile: (filePath) => ipcRenderer.invoke("agentup:discard-staged-temp-file", filePath),
  selectDirectory: () => ipcRenderer.invoke("agentup:select-directory"),
  selectSavePath: (defaultName) => ipcRenderer.invoke("agentup:select-save-path", defaultName),
  openVisitDirectory: (directory) => ipcRenderer.invoke("agentup:open-visit-directory", directory),
  revealInFolder: (target) => ipcRenderer.invoke("agentup:reveal-in-folder", target),
  openPath: (target) => ipcRenderer.invoke("agentup:open-path", target),
  /** 打开工作区外的本机绝对路径（敏感根仍拒；供聊天路径链化）。 */
  openHostPath: (target) => ipcRenderer.invoke("agentup:open-host-path", target),
  openExternal: (url) => ipcRenderer.invoke("agentup:open-external", url),
  /** 互动列 WebContentsView：创建/销毁/导航/bounds */
  guestBrowserCreate: (input) => ipcRenderer.invoke("agentup:guest-browser-create", input),
  guestBrowserDestroy: (id) => ipcRenderer.invoke("agentup:guest-browser-destroy", id),
  guestBrowserNavigate: (id, url) => ipcRenderer.invoke("agentup:guest-browser-navigate", id, url),
  guestBrowserSetBounds: (id, bounds) =>
    ipcRenderer.invoke("agentup:guest-browser-set-bounds", id, bounds),
  guestBrowserSetVisible: (id, visible) =>
    ipcRenderer.invoke("agentup:guest-browser-set-visible", id, visible),
  guestBrowserFocusVisible: (id, bounds) =>
    ipcRenderer.invoke("agentup:guest-browser-focus-visible", id, bounds),
  guestBrowserHideAll: () => ipcRenderer.invoke("agentup:guest-browser-hide-all"),
  guestBrowserGoBack: (id) => ipcRenderer.invoke("agentup:guest-browser-go-back", id),
  guestBrowserGoForward: (id) => ipcRenderer.invoke("agentup:guest-browser-go-forward", id),
  guestBrowserReload: (id) => ipcRenderer.invoke("agentup:guest-browser-reload", id),
  guestBrowserGetState: (id) => ipcRenderer.invoke("agentup:guest-browser-get-state", id),
  guestBrowserEnsureAgent: () => ipcRenderer.invoke("agentup:guest-browser-ensure-agent"),
  /** 侧栏点到某 Agent guest → 同步 browser_tabs 当前页 */
  guestBrowserSelectAgent: (id) => ipcRenderer.invoke("agentup:guest-browser-select-agent", id),
  onGuestBrowserState: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on("agentup:guest-browser-state", handler);
    return () => ipcRenderer.removeListener("agentup:guest-browser-state", handler);
  },
  /** Runtime 确保 Agent Tab 时：主进程通知 renderer 打开 browser 空间 */
  onGuestBrowserAgentFocus: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on("agentup:guest-browser-agent-focus", handler);
    return () => ipcRenderer.removeListener("agentup:guest-browser-agent-focus", handler);
  },
  onGuestBrowserTabOpened: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on("agentup:guest-browser-tab-opened", handler);
    return () => ipcRenderer.removeListener("agentup:guest-browser-tab-opened", handler);
  },
  onGuestBrowserTabClosed: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on("agentup:guest-browser-tab-closed", handler);
    return () => ipcRenderer.removeListener("agentup:guest-browser-tab-closed", handler);
  },
  oauthLoopbackStart: (locale) => ipcRenderer.invoke("agentup:oauth-loopback-start", locale),
  oauthLoopbackWait: (timeoutMs) => ipcRenderer.invoke("agentup:oauth-loopback-wait", timeoutMs),
  oauthLoopbackTakePending: () => ipcRenderer.invoke("agentup:oauth-loopback-take-pending"),
  oauthLoopbackCancelWait: () => ipcRenderer.invoke("agentup:oauth-loopback-cancel-wait"),
  oauthLoopbackStop: () => ipcRenderer.invoke("agentup:oauth-loopback-stop"),
  webUrl: () => ipcRenderer.invoke("agentup:web-url"),
  /** 产品名与版本（与系统 About 同源，非 Electron 自身版本） */
  getAppAbout: () => ipcRenderer.invoke("agentup:app-about"),
  setThemeSource: (mode) => ipcRenderer.invoke("agentup:set-theme-source", mode),
  setAppBadge: (count) => ipcRenderer.invoke("agentup:set-app-badge", count),
  /** macOS 通知中心 / Windows toast。target 为 { kind: "agent"|"group", id }。 */
  showSystemBanner: (payload) => ipcRenderer.invoke("agentup:show-system-banner", payload),
  /** 点击横幅时窗口尚在加载，启动后取走一次待打开的会话。 */
  takePendingSystemBanner: () => ipcRenderer.invoke("agentup:take-pending-system-banner"),
  onSystemBannerOpen: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on("agentup:system-banner-open", handler);
    return () => ipcRenderer.removeListener("agentup:system-banner-open", handler);
  },
  setMenuBarUnread: (count) => ipcRenderer.invoke("agentup:set-menu-bar-unread", count),
  setMenuBarVisible: (visible) => ipcRenderer.invoke("agentup:set-menu-bar-visible", visible),
  /** 同步壳层应用菜单 / 状态栏右键语言（zh|en） */
  setUiLocale: (locale) => ipcRenderer.invoke("agentup:set-ui-locale", locale),
  /** 菜单 / 设置触发的手动检查更新 */
  checkForUpdates: () => ipcRenderer.invoke("agentup:check-for-updates"),
  /** 打开已校验域名的安装包下载链接（系统浏览器） */
  openUpdateDownload: (url) => ipcRenderer.invoke("agentup:open-update-download", url),
  /** 主进程推送的检查结果：checking / available / up-to-date / error */
  onUpdateCheckResult: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on("agentup:update-check-result", handler);
    return () => ipcRenderer.removeListener("agentup:update-check-result", handler);
  },
  /** themeSource 覆盖后 matchMedia 可能不准；同步读真实系统外观 */
  systemPrefersDark: () => Boolean(ipcRenderer.sendSync("agentup:system-prefers-dark")),
  onSystemThemeChanged: (listener) => {
    const handler = (_event, prefersDark) => listener(Boolean(prefersDark));
    ipcRenderer.on("agentup:system-theme-changed", handler);
    return () => ipcRenderer.removeListener("agentup:system-theme-changed", handler);
  },
});
