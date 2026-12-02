/**
 * 把单个 Electron webContents.debugger 暴露成 Playwright 可连的 loopback CDP HTTP+WS。
 * 浏览器级 Target.* 走 stub（单页映射），page session 再转发 debugger。
 * 每个 WS 客户端独立 session 状态（重连必须再发 attachedToTarget）。
 * 仅绑定 127.0.0.1；无第三方依赖（自研最小文本帧 WS）。
 */
const http = require("node:http");
const crypto = require("node:crypto");
const {
  buildPageTargetInfo,
  handleBrowserLevelMethod,
  stripBrowserContextIdForPage,
} = require("./cdp-protocol.cjs");

/**
 * @typedef {{
 *   pageSessionId: string | null,
 *   browserSessionId: string | null,
 *   autoAttach: boolean,
 *   waitForDebuggerOnStart: boolean,
 *   chain: Promise<void>,
 * }} SocketCdpState
 */

/**
 * @param {Electron.WebContents} webContents
 * @param {{ logInfo?: (m: string) => void, logError?: (m: string) => void }} [opts]
 */
function startGuestBrowserCdpRelay(webContents, opts = {}) {
  const logInfo = opts.logInfo || (() => {});
  const logError = opts.logError || (() => {});
  /**
   * Playwright `_sessionForFrame` 用 frame.id 查 session；Chromium 约定主 frame.id === page targetId。
   * 必须用 Electron 真实主 frame id，不能用随机 UUID，否则 goto 会报 Frame has been detached。
   */
  let targetId = crypto.randomUUID();
  let attached = false;
  /** @type {import('node:net').Socket[]} */
  const sockets = [];
  /** @type {WeakMap<import('node:net').Socket, SocketCdpState>} */
  const socketStates = new WeakMap();

  function ensureAttached() {
    if (attached) return;
    if (webContents.isDestroyed()) throw new Error("webContents 已销毁");
    if (!webContents.debugger.isAttached()) {
      webContents.debugger.attach("1.3");
    }
    attached = true;
  }

  ensureAttached();

  async function syncTargetIdFromMainFrame() {
    try {
      const tree = await webContents.debugger.sendCommand("Page.getFrameTree");
      const frameId = tree?.frameTree?.frame?.id;
      if (typeof frameId === "string" && frameId) {
        targetId = frameId;
        return;
      }
    } catch (error) {
      logError(
        `guest CDP getFrameTree: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** @param {import('node:net').Socket} socket */
  function stateOf(socket) {
    let state = socketStates.get(socket);
    if (!state) {
      state = {
        pageSessionId: null,
        browserSessionId: null,
        autoAttach: false,
        waitForDebuggerOnStart: false,
        chain: Promise.resolve(),
      };
      socketStates.set(socket, state);
    }
    return state;
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const hostHeader = req.headers.host || `127.0.0.1:${addressPort()}`;
    const wsBase = `ws://${hostHeader}`;

    if (url.pathname === "/json/version" || url.pathname === "/json/version/") {
      writeJson(res, {
        Browser: "AgentUp-Guest/1.0",
        "Protocol-Version": "1.3",
        webSocketDebuggerUrl: `${wsBase}/devtools/browser/${targetId}`,
      });
      return;
    }
    if (
      url.pathname === "/json" ||
      url.pathname === "/json/" ||
      url.pathname === "/json/list" ||
      url.pathname === "/json/list/"
    ) {
      writeJson(res, [
        {
          id: targetId,
          type: "page",
          title: safeTitle(webContents),
          url: safeUrl(webContents),
          webSocketDebuggerUrl: `${wsBase}/devtools/page/${targetId}`,
          devtoolsFrontendUrl: "",
        },
      ]);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  server.on("upgrade", (req, socket) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (
      !url.pathname.startsWith("/devtools/page/") &&
      !url.pathname.startsWith("/devtools/browser/")
    ) {
      socket.destroy();
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.destroy();
      return;
    }
    // 无活客户端时再同步主 frame.id（有客户端时改 targetId 会拆掉 Playwright 会话）
    const accept = async () => {
      if (sockets.length === 0) {
        await syncTargetIdFromMainFrame();
      }
      acceptWebSocket(socket, key);
      sockets.push(socket);
      stateOf(socket);
      socket.on("close", () => {
        const i = sockets.indexOf(socket);
        if (i >= 0) sockets.splice(i, 1);
      });
      socket.on("error", () => {
        /* ignore */
      });

      let buffer = Buffer.alloc(0);
      socket.on("data", (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        while (true) {
          const parsed = tryParseWsTextFrame(buffer);
          if (!parsed) break;
          buffer = parsed.rest;
          if (parsed.opcode === 0x8) {
            socket.end();
            return;
          }
          if (parsed.opcode !== 0x1 || !parsed.payload) continue;
          // 同连接串行，避免 setAutoAttach 与 setDownloadBehavior 并发打乱 session
          const state = stateOf(socket);
          state.chain = state.chain
            .then(() => handleCdpMessage(socket, parsed.payload))
            .catch(() => undefined);
        }
      });
    };
    void accept().catch((error) => {
      logError(`guest CDP upgrade: ${error instanceof Error ? error.message : String(error)}`);
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    });
  });

  /**
   * @param {import('node:net').Socket} socket
   * @param {Array<{ method: string, params: Record<string, unknown> }>} events
   */
  function emitEvents(socket, events) {
    for (const event of events) {
      if (!socket.destroyed) {
        sendWsText(socket, JSON.stringify(event));
      }
    }
  }

  /**
   * @param {string | null | undefined} url
   */
  async function maybeNavigate(url) {
    if (!url || typeof url !== "string") return;
    if (webContents.isDestroyed()) return;
    try {
      await webContents.loadURL(url);
    } catch (error) {
      logError(
        `guest CDP navigate: ${error instanceof Error ? error.message : String(error)} url=${url}`,
      );
    }
  }

  /**
   * @param {import('node:net').Socket} socket
   * @param {string} raw
   */
  async function handleCdpMessage(socket, raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    const { id, method, params, sessionId } = message;
    if (typeof method !== "string") return;
    const state = stateOf(socket);

    try {
      ensureAttached();

      // browser session：仍按浏览器级 stub 处理（Playwright newBrowserCDPSession）
      const viaBrowserSession =
        typeof sessionId === "string" &&
        sessionId &&
        state.browserSessionId &&
        sessionId === state.browserSessionId;

      // page flatten session → Electron debugger
      if (
        typeof sessionId === "string" &&
        sessionId &&
        !viaBrowserSession
      ) {
        if (state.pageSessionId && sessionId !== state.pageSessionId) {
          sendWsText(
            socket,
            JSON.stringify({
              id,
              sessionId,
              error: { message: `Unknown sessionId: ${sessionId}` },
            }),
          );
          return;
        }
        if (!state.pageSessionId) state.pageSessionId = sessionId;
        // 页会话上的 Target.*（OOPIF autoAttach）勿丢进 Electron page debugger
        if (method.startsWith("Target.")) {
          sendWsText(socket, JSON.stringify({ id, sessionId, result: {} }));
          return;
        }
        // Page.navigate 必须走 debugger 原样转发：若再 loadURL 会与 Playwright goto 双导航互抢
        // （Navigation interrupted by another navigation）。Agent 开页走控制面 /navigate。
        const pageParams = stripBrowserContextIdForPage(method, params || {});
        const result = await webContents.debugger.sendCommand(method, pageParams);
        sendWsText(socket, JSON.stringify({ id, sessionId, result: result ?? {} }));
        return;
      }

      const browserParams =
        method === "Browser.getVersion"
          ? { ...(params || {}), userAgent: webContents.getUserAgent() }
          : params || {};
      const browserHandled = handleBrowserLevelMethod({
        method,
        params: browserParams,
        targetId,
        pageSessionId: state.pageSessionId,
        autoAttach: state.autoAttach,
        waitForDebuggerOnStart: state.waitForDebuggerOnStart,
        title: safeTitle(webContents),
        url: safeUrl(webContents),
        newSessionId: () => crypto.randomUUID(),
      });

      if (browserHandled.handled) {
        if (browserHandled.nextPageSessionId !== undefined) {
          state.pageSessionId = browserHandled.nextPageSessionId;
        }
        if (browserHandled.nextBrowserSessionId !== undefined) {
          state.browserSessionId = browserHandled.nextBrowserSessionId;
        }
        if (browserHandled.nextAutoAttach !== undefined) {
          state.autoAttach = browserHandled.nextAutoAttach;
        }
        if (browserHandled.nextWaitForDebuggerOnStart !== undefined) {
          state.waitForDebuggerOnStart = browserHandled.nextWaitForDebuggerOnStart;
        }
        if (browserHandled.events?.length) {
          emitEvents(socket, browserHandled.events);
        }
        // createTarget/closeTarget 带 url 时先等宿主 loadURL，再回包，避免 Playwright 抢在导航前操作
        if (browserHandled.navigateUrl) {
          await maybeNavigate(browserHandled.navigateUrl);
        }
        const response = browserHandled.error
          ? { id, error: { message: browserHandled.error } }
          : { id, result: browserHandled.result ?? {} };
        if (viaBrowserSession) response.sessionId = sessionId;
        sendWsText(socket, JSON.stringify(response));
        return;
      }

      const pageParams = stripBrowserContextIdForPage(method, params || {});
      const result = await webContents.debugger.sendCommand(method, pageParams);
      const response = { id, result: result ?? {} };
      if (viaBrowserSession) response.sessionId = sessionId;
      sendWsText(socket, JSON.stringify(response));
    } catch (error) {
      const payload = {
        id,
        error: { message: error instanceof Error ? error.message : String(error) },
      };
      if (typeof sessionId === "string" && sessionId) {
        payload.sessionId = sessionId;
      }
      sendWsText(socket, JSON.stringify(payload));
    }
  }

  const onDebuggerMessage = (_event, method, params) => {
    // 按各客户端自己的 pageSessionId 回推 page 事件
    for (const socket of sockets) {
      if (socket.destroyed) continue;
      const state = socketStates.get(socket);
      const envelope = state?.pageSessionId
        ? { method, params, sessionId: state.pageSessionId }
        : { method, params };
      sendWsText(socket, JSON.stringify(envelope));
    }
  };
  webContents.debugger.on("message", onDebuggerMessage);

  let port = 0;
  function addressPort() {
    return port;
  }

  const ready = (async () => {
    await syncTargetIdFromMainFrame();
    await new Promise((resolve, reject) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (!addr || typeof addr === "string") {
          reject(new Error("CDP relay 监听失败"));
          return;
        }
        port = addr.port;
        logInfo(`guest-browser CDP relay http://127.0.0.1:${port} target=${targetId}`);
        resolve();
      });
      server.on("error", reject);
    });
  })();

  return {
    ready,
    get endpoint() {
      return port ? `http://127.0.0.1:${port}` : "";
    },
    async close() {
      webContents.debugger.removeListener("message", onDebuggerMessage);
      for (const socket of sockets) {
        try {
          socket.destroy();
        } catch {
          /* ignore */
        }
      }
      await new Promise((resolve) => server.close(() => resolve()));
      try {
        if (!webContents.isDestroyed() && webContents.debugger.isAttached()) {
          webContents.debugger.detach();
        }
      } catch (error) {
        logError(`CDP detach: ${error instanceof Error ? error.message : String(error)}`);
      }
      attached = false;
    },
  };
}

function acceptWebSocket(socket, key) {
  const accept = crypto
    .createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
}

/** 服务端→客户端：未掩码文本帧 */
function sendWsText(socket, text) {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }
  socket.write(Buffer.concat([header, payload]));
}

/**
 * 解析客户端掩码文本/关闭帧；数据不够则返回 null。
 * @returns {{ opcode: number, payload: string | null, rest: Buffer } | null}
 */
function tryParseWsTextFrame(buffer) {
  if (buffer.length < 2) return null;
  const first = buffer[0];
  const second = buffer[1];
  const opcode = first & 0x0f;
  const masked = (second & 0x80) !== 0;
  let len = second & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buffer.length < 4) return null;
    len = buffer.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    if (buffer.length < 10) return null;
    len = Number(buffer.readBigUInt64BE(2));
    offset = 10;
  }
  const maskLen = masked ? 4 : 0;
  if (buffer.length < offset + maskLen + len) return null;
  let payloadBuf = buffer.subarray(offset + maskLen, offset + maskLen + len);
  if (masked) {
    const mask = buffer.subarray(offset, offset + 4);
    payloadBuf = Buffer.from(payloadBuf);
    for (let i = 0; i < payloadBuf.length; i += 1) {
      payloadBuf[i] ^= mask[i % 4];
    }
  }
  const rest = buffer.subarray(offset + maskLen + len);
  if (opcode === 0x8) return { opcode, payload: null, rest };
  if (opcode === 0x1) return { opcode, payload: payloadBuf.toString("utf8"), rest };
  return { opcode, payload: null, rest };
}

function writeJson(res, body) {
  const raw = JSON.stringify(body);
  res.writeHead(200, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(raw),
  });
  res.end(raw);
}

function safeTitle(webContents) {
  try {
    return webContents.isDestroyed() ? "" : webContents.getTitle();
  } catch {
    return "";
  }
}

function safeUrl(webContents) {
  try {
    return webContents.isDestroyed() ? "about:blank" : webContents.getURL() || "about:blank";
  } catch {
    return "about:blank";
  }
}

module.exports = { startGuestBrowserCdpRelay };
