import type { Request, Route } from "@playwright/test";

import { json } from "../http";
import type { RuntimeDeps } from "../deps";

/** e2e runtime mock：技能 / MCP / AGENTS.md */
export async function trySettings(
  deps: RuntimeDeps,
  route: Route,
  request: Request,
  path: string,
  url: URL,
): Promise<boolean> {
      if (request.method() === "GET" && path === "/settings/skills") {
        await json(route, 200, { skills: deps.userSkills });
        return true;
      }
      if (request.method() === "POST" && path === "/settings/skills/inspect") {
        const body = request.postDataJSON() as { path?: string };
        if (typeof body.path !== "string" || !body.path.trim()) {
          await json(route, 400, { error: "请求无效" });
          return true;
        }
        const base = body.path.replace(/\\/g, "/").split("/").pop() || "note-taker";
        const name = base.replace(/\.zip$/i, "") || "note-taker";
        await json(route, 200, { name, description: "整理笔记" });
        return true;
      }
      if (request.method() === "POST" && path === "/settings/skills/install") {
        const body = request.postDataJSON() as { path?: string; expect_name?: string };
        if (typeof body.path !== "string" || !body.path.trim()) {
          await json(route, 400, { error: "请求无效" });
          return true;
        }
        const name = body.expect_name?.trim() || "note-taker";
        const skill = {
          name,
          description: "整理笔记",
          enabled: deps.userSkills.find((item) => item.name === name)?.enabled ?? true,
        };
        deps.userSkills = [skill, ...deps.userSkills.filter((item) => item.name !== skill.name)];
        await json(route, 200, skill);
        return true;
      }
      const skillEnabled = path.match(/^\/settings\/skills\/([^/]+)\/enabled$/);
      if (request.method() === "PUT" && skillEnabled) {
        const body = request.postDataJSON() as { enabled?: boolean };
        if (typeof body.enabled !== "boolean") {
          await json(route, 400, { error: "请求无效" });
          return true;
        }
        const name = decodeURIComponent(skillEnabled[1]);
        const current = deps.userSkills.find((item) => item.name === name);
        if (!current) {
          await json(route, 400, { error: "技能不存在" });
          return true;
        }
        current.enabled = body.enabled;
        await json(route, 200, current);
        return true;
      }
      const skillDelete = path.match(/^\/settings\/skills\/([^/]+)$/);
      if (request.method() === "DELETE" && skillDelete) {
        const name = decodeURIComponent(skillDelete[1]);
        deps.userSkills = deps.userSkills.filter((item) => item.name !== name);
        await json(route, 200, { deleted: true });
        return true;
      }
      if (request.method() === "GET" && path === "/settings/mcp") {
        await json(route, 200, { mcp_servers: deps.userMcpServers });
        return true;
      }
      if (request.method() === "PUT" && path === "/settings/mcp") {
        const body = request.postDataJSON() as { mcp_servers?: Record<string, unknown> };
        if (!body.mcp_servers || typeof body.mcp_servers !== "object" || Array.isArray(body.mcp_servers)) {
          await json(route, 400, { error: "mcp_servers 必须是对象" });
          return true;
        }
        deps.userMcpServers = body.mcp_servers;
        await json(route, 200, { mcp_servers: deps.userMcpServers });
        return true;
      }
      if (request.method() === "GET" && path === "/settings/agents-md") {
        await json(route, 200, { content: deps.userAgentsMd });
        return true;
      }
      if (request.method() === "PUT" && path === "/settings/agents-md") {
        const body = request.postDataJSON() as { content?: string };
        if (typeof body.content !== "string") {
          await json(route, 400, { error: "AGENTS.md 内容无效" });
          return true;
        }
        deps.userAgentsMd = body.content.trim()
          ? body.content.endsWith("\n")
            ? body.content
            : `${body.content}\n`
          : "";
        await json(route, 200, { content: deps.userAgentsMd });
        return true;
      }
      if (request.method() === "GET" && path === "/settings/network") {
        await json(route, 200, deps.networkSettings);
        return true;
      }
      if (request.method() === "PUT" && path === "/settings/network") {
        const body = request.postDataJSON() as {
          mode?: string;
          proxy_url?: string;
          http_proxy?: string;
        };
        if (body.mode !== "system" && body.mode !== "custom" && body.mode !== "off") {
          await json(route, 400, { error: "网络配置 mode 无效" });
          return true;
        }
        const proxyUrl =
          typeof body.proxy_url === "string"
            ? body.proxy_url.trim()
            : typeof body.http_proxy === "string"
              ? body.http_proxy.trim()
              : "";
        if (body.mode === "custom" && !proxyUrl) {
          await json(route, 400, { error: "自定义代理须填写代理地址" });
          return true;
        }
        deps.networkSettings = {
          version: 1,
          mode: body.mode,
          proxy_url: proxyUrl,
        };
        await json(route, 200, deps.networkSettings);
        return true;
      }
  return false;
}
