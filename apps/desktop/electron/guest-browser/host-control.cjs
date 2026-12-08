/**
 * Guest Browser loopback 控制面：POST /ensure|/navigate|/snapshot|/network|/console|…
 */
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { readBrowserScopeFromRequest } = require("./agent-scopes.cjs");
const { corsHeaders, writeJson, readJsonBody } = require("./host-http.cjs");

/**
 * @param {object} ctx
 */
function attachGuestControl(ctx) {
  ctx.reapStaleBrowserUseHost = function reapStaleBrowserUseHost() {
    const root = ctx.deps.userDataRoot();
    if (!root) return;
    const lockPath = path.join(root, "runtime", "browser-use.host.lock");
    const portPath = path.join(root, "runtime", "browser-use.port");
    try {
      const raw = fs.readFileSync(lockPath, "utf8").trim();
      const pid = Number(raw);
      if (Number.isFinite(pid) && pid > 0) {
        try {
          process.kill(pid, "SIGTERM");
          ctx.logInfo(`reap stale browser-use host pid=${pid}`);
        } catch {
          /* 已退出 */
        }
      }
    } catch {
      /* 无锁 */
    }
    for (const p of [lockPath, portPath]) {
      try {
        fs.unlinkSync(p);
      } catch {
        /* ignore */
      }
    }
  }

  ctx.startControlServer = async function startControlServer() {
    if (ctx.controlServer) return ctx.controlPort;
    ctx.reapStaleBrowserUseHost();
    ctx.controlServer = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        // 页内 fetch（https 页面 → loopback）预检；仅 127.0.0.1 监听
        if (req.method === "OPTIONS") {
          res.writeHead(204, corsHeaders());
          res.end();
          return;
        }
        if (req.method === "GET" && url.pathname === "/health") {
          const scope = readBrowserScopeFromRequest({
            headers: req.headers,
            body: { scope: url.searchParams.get("scope") || "" },
          });
          const st = ctx.getScopeTabs(scope);
          writeJson(res, {
            ok: true,
            cdpEndpoint: ctx.cdpRelay?.endpoint || "",
            scope,
            agentTabId: ctx.currentAgentId(scope),
            agentTabIds: [...st.tabIds],
          });
          return;
        }
        // Guest / 系统窗剧场共用：Take Control → 落盘，theater 拒自动化
        if (req.method === "POST" && url.pathname === "/human-control") {
          const body = await readJsonBody(req);
          const next = body && body.humanControl === true;
          await ctx.writeHumanControl(next);
          writeJson(res, { ok: true, humanControl: ctx.agentHumanControl }, true);
          return;
        }
        if (req.method === "POST" && url.pathname === "/ensure") {
          const body = await readJsonBody(req);
          const scope = readBrowserScopeFromRequest({ headers: req.headers, body });
          const result = await ctx.ensureAgentTab({ scope });
          writeJson(res, result);
          return;
        }
        // theater browser_tabs → 多 Agent guest Tab（对齐 system）
        if (req.method === "POST" && url.pathname === "/tabs") {
          const body = await readJsonBody(req);
          const payload = body && typeof body === "object" ? { ...body } : {};
          payload.scope = readBrowserScopeFromRequest({ headers: req.headers, body: payload });
          const result = await ctx.tabsOnAgent(payload);
          writeJson(res, result);
          return;
        }
        // theater 拦截 browser_navigate：宿主 loadURL，避免 Playwright page.goto 与 CDP 双导航
        // 契约路径 `/navigate`（runtime / 文档）；`/ctx.navigate` 仅兼容旧误名，勿再新增调用
        if (
          req.method === "POST" &&
          (url.pathname === "/navigate" || url.pathname === "/ctx.navigate")
        ) {
          const body = await readJsonBody(req);
          const scope = readBrowserScopeFromRequest({ headers: req.headers, body });
          await ctx.ensureAgentTab({ focus: true, scope });
          const target =
            body && typeof body.url === "string" ? body.url : "";
          if (!target.trim()) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "url required" }));
            return;
          }
          await ctx.navigate(ctx.currentAgentId(scope), target);
          // loadURL resolve 后偶发仍 loading；再等停稳 + SPA 出内容，免得紧接着 snapshot 空树
          await ctx.waitAgentTabSettled(scope, 1500);
          await ctx.waitAgentTabContentReady(scope, 4000);
          const state = ctx.getState(ctx.currentAgentId(scope));
          writeJson(res, {
            ok: true,
            scope,
            ...state,
            cdpEndpoint: ctx.cdpRelay?.endpoint || "",
          });
          return;
        }
        // theater 拦截 browser_snapshot：宿主 AX 树 + ref，不经 Playwright MCP
        if (req.method === "POST" && url.pathname === "/snapshot") {
          const body = await readJsonBody(req);
          const scope = readBrowserScopeFromRequest({ headers: req.headers, body });
          const shot = await ctx.captureAgentSnapshot(5000, scope);
          writeJson(res, shot);
          return;
        }
        // theater 拦截 click/hover/type/fill：按 data-agentup-ref 操作
        if (req.method === "POST" && url.pathname === "/act") {
          const body = await readJsonBody(req);
          const payload = body && typeof body === "object" ? { ...body } : {};
          payload.scope = readBrowserScopeFromRequest({ headers: req.headers, body: payload });
          const acted = await ctx.actOnAgent(payload);
          writeJson(res, acted);
          return;
        }
        // theater 拦截 browser_evaluate：宿主 executeJavaScript
        if (req.method === "POST" && url.pathname === "/evaluate") {
          const body = await readJsonBody(req);
          const payload = body && typeof body === "object" ? { ...body } : {};
          payload.scope = readBrowserScopeFromRequest({ headers: req.headers, body: payload });
          const evaluated = await ctx.evaluateOnAgent(payload);
          writeJson(res, evaluated);
          return;
        }
        if (req.method === "POST" && url.pathname === "/wait") {
          const body = await readJsonBody(req);
          const payload = body && typeof body === "object" ? { ...body } : {};
          payload.scope = readBrowserScopeFromRequest({ headers: req.headers, body: payload });
          const waited = await ctx.waitOnAgent(payload);
          writeJson(res, waited);
          return;
        }
        if (req.method === "POST" && url.pathname === "/screenshot") {
          const body = await readJsonBody(req);
          const payload = body && typeof body === "object" ? { ...body } : {};
          payload.scope = readBrowserScopeFromRequest({ headers: req.headers, body: payload });
          const shot = await ctx.screenshotOnAgent(payload);
          writeJson(res, shot);
          return;
        }
        if (req.method === "POST" && url.pathname === "/back") {
          const body = await readJsonBody(req);
          const scope = readBrowserScopeFromRequest({ headers: req.headers, body });
          await ctx.ensureAgentTab({ focus: true, scope });
          const state = ctx.goBack(ctx.currentAgentId(scope));
          await ctx.waitAgentTabSettled(scope, 1500);
          writeJson(res, { ok: true, scope, ...state, cdpEndpoint: ctx.cdpRelay?.endpoint || "" });
          return;
        }
        // theater 拦截 browser_network_requests：session webRequest 缓冲
        if (req.method === "POST" && url.pathname === "/network") {
          const body = await readJsonBody(req);
          const payload = body && typeof body === "object" ? { ...body } : {};
          payload.scope = readBrowserScopeFromRequest({ headers: req.headers, body: payload });
          const listed = await ctx.networkOnAgent(payload);
          writeJson(res, listed);
          return;
        }
        // theater 拦截 browser_console_messages：宿主 console-message 缓冲
        if (req.method === "POST" && url.pathname === "/console") {
          const body = await readJsonBody(req);
          const payload = body && typeof body === "object" ? { ...body } : {};
          payload.scope = readBrowserScopeFromRequest({ headers: req.headers, body: payload });
          const listed = await ctx.consoleOnAgent(payload);
          writeJson(res, listed);
          return;
        }
        res.writeHead(404);
        res.end("not found");
      } catch (error) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    });
    await new Promise((resolve, reject) => {
      ctx.controlServer.listen(0, "127.0.0.1", () => resolve());
      ctx.controlServer.on("error", reject);
    });
    const addr = ctx.controlServer.address();
    ctx.controlPort = addr && typeof addr !== "string" ? addr.port : 0;
    ctx.logInfo(`guest-browser control http://127.0.0.1:${ctx.controlPort}`);
    // 冷启动清掉上次残留的接管态，避免系统/Guest 工具被误拒
    await ctx.writeHumanControl(false);
    await ctx.writeStateFile();
    return ctx.controlPort;
  }

}

module.exports = {
  attachGuestControl,
};
