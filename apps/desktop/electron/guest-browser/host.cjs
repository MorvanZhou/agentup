/**
 * 互动列内嵌浏览器宿主：共享 persist:agentup-browser partition + WebContentsView 池。
 * Agent Tab 另起 loopback 控制面 / CDP，供 runtime mcp__browser__* 按 scope 操作。
 *
 * 组装入口（实现拆到同目录 host-*.cjs）：
 * - host-scope.cjs   scope → tab 池 / 落盘
 * - host-views.cjs   View 生命周期与 theater 注入
 * - host-agent-tools.cjs  Agent 工具
 * - host-observe.cjs  network / console 缓冲
 * - host-control.cjs  loopback HTTP
 * - host-http.cjs     JSON/CORS 小工具
 */
const { app, session } = require("electron");
const {
  applyGuestSessionFingerprint,
  guestFingerprintInitSource,
} = require("./guest-fingerprint.cjs");
const { attachGuestScope } = require("./host-scope.cjs");
const { attachGuestViews } = require("./host-views.cjs");
const { attachGuestAgentTools } = require("./host-agent-tools.cjs");
const { attachGuestObserve } = require("./host-observe.cjs");
const { attachGuestControl } = require("./host-control.cjs");

const PARTITION = "persist:agentup-browser";
const STATE_FILE = "agentup-browser-guest.json";
const HUMAN_CONTROL_FILE = "agentup-browser-human-control.json";
/** 隐藏时移出视口，避免钉在 (0,0) 被当成「跳到左侧」。 */
const HIDDEN_BOUNDS = { x: -10000, y: -10000, width: 0, height: 0 };
/** theater-init 通过 console 上报接管态 */
const HUMAN_CONTROL_LOG = /\[agentup-theater\]\s*human-control=([01])/;

/**
 * @param {{
 *   getWindow: () => import('electron').BrowserWindow | null,
 *   userDataRoot: () => string,
 *   sendToRenderer: (channel: string, payload: unknown) => void,
 *   isFileAllowed?: (filePath: string) => boolean,
 *   logInfo?: (m: string) => void,
 *   logError?: (m: string) => void,
 * }} deps
 */
function createGuestBrowserHost(deps) {
  /** @type {Record<string, any>} */
  const ctx = {
    deps,
    logInfo: deps.logInfo || (() => {}),
    logError: deps.logError || (() => {}),
    entries: new Map(),
    scopeTabs: new Map(),
    guestScopeById: new Map(),
    recentWindowOpenByOpener: new Map(),
    cdpRelay: null,
    controlServer: null,
    controlPort: 0,
    disposed: false,
    agentHumanControl: false,
    PARTITION,
    STATE_FILE,
    HUMAN_CONTROL_FILE,
    HIDDEN_BOUNDS,
    HUMAN_CONTROL_LOG,
  };

  ctx.guestSession = session.fromPartition(PARTITION);
  const fingerprintLocale =
    typeof app.getLocale === "function" ? app.getLocale() : "en-US";
  ctx.fingerprint = applyGuestSessionFingerprint(ctx.guestSession, {
    platform: process.platform,
    chromeVersion: process.versions.chrome,
    locale: fingerprintLocale,
  });
  ctx.fingerprintInit = guestFingerprintInitSource({
    platform: process.platform,
    locale: fingerprintLocale,
  });
  if (ctx.fingerprint.userAgent) {
    ctx.logInfo(`guest fingerprint UA=${ctx.fingerprint.userAgent.slice(0, 72)}…`);
  }

  attachGuestScope(ctx);
  attachGuestViews(ctx);
  attachGuestAgentTools(ctx);
  attachGuestObserve(ctx);
  // fingerprint 已占 onBeforeSendHeaders；Completed/Error 旁路 network 工具
  ctx.installNetworkCapture();
  attachGuestControl(ctx);

  ctx.dispose = async function dispose() {
    ctx.disposed = true;
    if (ctx.controlServer) {
      await new Promise((resolve) => ctx.controlServer.close(() => resolve()));
      ctx.controlServer = null;
    }
    if (ctx.cdpRelay) {
      await ctx.cdpRelay.close().catch(() => undefined);
      ctx.cdpRelay = null;
    }
    for (const id of [...ctx.entries.keys()]) {
      await ctx.destroy(id);
    }
    try {
      const fs = require("node:fs");
      fs.rmSync(ctx.stateFilePath(), { force: true });
    } catch {
      /* ignore */
    }
  };

  return {
    create: (...args) => ctx.create(...args),
    destroy: (...args) => ctx.destroy(...args),
    navigate: (...args) => ctx.navigate(...args),
    setBounds: (...args) => ctx.setBounds(...args),
    setVisible: (...args) => ctx.setVisible(...args),
    focusVisible: (...args) => ctx.focusVisible(...args),
    hideAll: (...args) => ctx.hideAll(...args),
    goBack: (...args) => ctx.goBack(...args),
    goForward: (...args) => ctx.goForward(...args),
    reload: (...args) => ctx.reload(...args),
    getState: (...args) => ctx.getState(...args),
    ensureAgentTab: (...args) => ctx.ensureAgentTab(...args),
    tabsOnAgent: (...args) => ctx.tabsOnAgent(...args),
    selectAgentGuest: (...args) => ctx.selectAgentGuest(...args),
    startControlServer: (...args) => ctx.startControlServer(...args),
    dispose: (...args) => ctx.dispose(...args),
  };
}

module.exports = {
  createGuestBrowserHost,
};
