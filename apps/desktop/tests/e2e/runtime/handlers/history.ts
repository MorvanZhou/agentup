import type { Request, Route } from "@playwright/test";

import { json, sse } from "../http";
import { sessionModelPayload } from "../session-model";
import type { RuntimeDeps } from "../deps";

/** e2e runtime mock：历史 / 会话模型 / 委托流 */
export async function tryHistory(
  deps: RuntimeDeps,
  route: Route,
  request: Request,
  path: string,
  url: URL,
): Promise<boolean> {
      if (request.method() === "GET" && path === "/personal-assistant/skills") {
        await json(route, 200, {
          skills: deps.userSkills
            .filter((skill) => skill.enabled)
            .map(({ name, description }) => ({ name, description })),
        });
        return true;
      }
      const agentSkills = path.match(/^\/agents\/([^/]+)\/skills$/);
      if (request.method() === "GET" && agentSkills) {
        const agentId = decodeURIComponent(agentSkills[1]);
        if (agentId === "weather") {
          await json(route, 200, {
            skills: [{ name: "check-weather", description: "查询城市天气" }],
          });
          return true;
        }
        await json(route, 200, { skills: [] });
        return true;
      }
      const agentApprovals = path.match(/^\/agents\/([^/]+)\/approvals$/);
      if (agentApprovals && (request.method() === "GET" || request.method() === "PUT")) {
        const empty = {
          command: "once",
          tools: [] as Array<{
            tool_name: string;
            kind: "mcp_server" | "mcp_tool";
            label: string;
            scope: string;
          }>,
          delegation: { anyone: "once", targets: [] as Array<{ agent_id: string; scope: string }> },
        };
        if (request.method() === "GET") {
          await json(route, 200, empty);
          return true;
        }
        const body = request.postDataJSON() as {
          command?: string;
          tools?: Array<{ tool_name: string; scope: string }>;
          delegation?: { anyone?: string; targets?: Array<{ agent_id: string; scope: string }> };
        };
        await json(route, 200, {
          command: body.command ?? empty.command,
          tools: (body.tools ?? []).map((item) => ({
            tool_name: item.tool_name,
            kind:
              item.tool_name.startsWith("mcp__") && !item.tool_name.slice(5).includes("__")
                ? "mcp_server"
                : "mcp_tool",
            label: item.tool_name,
            scope: item.scope,
          })),
          delegation: {
            anyone: body.delegation?.anyone ?? "once",
            targets: (body.delegation?.targets ?? [])
              .filter((item) => item.scope !== "once")
              .map((item) => ({ agent_id: item.agent_id, scope: item.scope })),
          },
        });
        return true;
      }
      if (request.method() === "GET" && path === "/personal-assistant/history") {
        await json(route, 200, { messages: deps.histories["personal-assistant"] ?? [] });
        return true;
      }
      if (request.method() === "GET" && path === "/personal-assistant/session/model") {
        await json(route, 200, sessionModelPayload(deps.providerSettings, deps.options?.prompt === "follow-up" || deps.options?.prompt === "follow-up-drain"));
        return true;
      }
      if (request.method() === "PUT" && path === "/personal-assistant/session/model-mode") {
        const body = request.postDataJSON() as { mode?: string };
        deps.providerSettings = {
          ...deps.providerSettings,
          model_mode: body.mode === "per_agent" ? "per_agent" : "unified",
        };
        await json(route, 200, sessionModelPayload(deps.providerSettings, deps.options?.prompt === "follow-up" || deps.options?.prompt === "follow-up-drain"));
        return true;
      }
      if (request.method() === "PUT" && path === "/personal-assistant/session/model") {
        const body = request.postDataJSON() as { template_id: string; model_id: string };
        deps.providerSettings = {
          ...deps.providerSettings,
          active_model: { template_id: body.template_id, model_id: body.model_id },
          configured: true,
        };
        await json(route, 200, sessionModelPayload(deps.providerSettings, deps.options?.prompt === "follow-up" || deps.options?.prompt === "follow-up-drain"));
        return true;
      }
      const agentSessionModel = path.match(/^\/agents\/([^/]+)\/session\/model$/);
      if (agentSessionModel && request.method() === "GET") {
        await json(route, 200, sessionModelPayload(deps.providerSettings, deps.options?.prompt === "follow-up" || deps.options?.prompt === "follow-up-drain"));
        return true;
      }
      if (path.match(/^\/agents\/([^/]+)\/session\/model-mode$/) && request.method() === "PUT") {
        const body = request.postDataJSON() as { mode?: string };
        deps.providerSettings = {
          ...deps.providerSettings,
          model_mode: body.mode === "per_agent" ? "per_agent" : "unified",
        };
        await json(route, 200, sessionModelPayload(deps.providerSettings, deps.options?.prompt === "follow-up" || deps.options?.prompt === "follow-up-drain"));
        return true;
      }
      if (agentSessionModel && request.method() === "PUT") {
        const body = request.postDataJSON() as { template_id: string; model_id: string };
        deps.providerSettings = {
          ...deps.providerSettings,
          active_model: { template_id: body.template_id, model_id: body.model_id },
          configured: true,
        };
        await json(route, 200, sessionModelPayload(deps.providerSettings, deps.options?.prompt === "follow-up" || deps.options?.prompt === "follow-up-drain"));
        return true;
      }
      const delegationHistory = path.match(
        /^\/personal-assistant\/delegations\/([^/]+)\/history$/,
      );
      if (request.method() === "GET" && delegationHistory) {
        const taskId = decodeURIComponent(delegationHistory[1]);
        const messages = deps.delegationHistories[taskId] ?? [];
        await json(route, 200, {
          task: {
            id: taskId,
            status: "completed",
            to_agent_id: "weather",
            to_agent_name: "天气",
            brief: "查询当前天气情况",
            result_summary: "晴",
            error: null,
          },
          messages,
        });
        return true;
      }
      const delegationStream = path.match(
        /^\/personal-assistant\/delegations\/([^/]+)\/stream$/,
      );
      if (request.method() === "GET" && delegationStream) {
        // 已完成任务：空流，客户端走 history
        await route.fulfill({
          status: 200,
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "x-vercel-ai-ui-message-stream": "v1",
            "cache-control": "no-cache",
          },
          body: sse([{ type: "start", messageId: "empty" }, { type: "finish-step" }, { type: "finish" }]),
        });
        return true;
      }
      if (request.method() === "DELETE" && path === "/personal-assistant/history") {
        delete deps.histories["personal-assistant"];
        delete deps.uiUnread["personal-assistant"];
        delete deps.uiPreviews["personal-assistant"];
        delete deps.uiLastActiveAt["personal-assistant"];
        await json(route, 200, { cleared: true });
        return true;
      }
      if (request.method() === "POST" && path === "/personal-assistant/context") {
        deps.clearVisitTurn("personal-assistant");
        const current = deps.histories["personal-assistant"] ?? [];
        deps.histories["personal-assistant"] = [
          ...current,
          {
            id: `context-reset-${Date.now()}`,
            role: "system",
            parts: [{ type: "text", text: "已开始新对话，之后不再带入此前上下文" }],
            metadata: { custom: { agentUpKind: "context-reset" } },
          },
        ];
        await json(route, 200, { cleared: true });
        return true;
      }
      const history = path.match(/^\/agents\/([^/]+)\/history$/);
      if (request.method() === "GET" && history) {
        // e2e：勿因 user_id 拼写/时序差异吐空页（Win 切回会话曾因此永远看不到「你好」）
        const agentId = decodeURIComponent(history[1]!);
        await json(route, 200, { messages: deps.histories[agentId] ?? [] });
        return true;
      }
      if (request.method() === "DELETE" && history) {
        if (url.searchParams.get("user_id") !== "patient-a") {
          await json(route, 400, { error: "请求无效" });
          return true;
        }
        const agentId = history[1];
        delete deps.histories[agentId];
        delete deps.uiUnread[agentId];
        delete deps.uiPreviews[agentId];
        delete deps.uiLastActiveAt[agentId];
        await json(route, 200, { cleared: true });
        return true;
      }
      const context = path.match(/^\/agents\/([^/]+)\/context$/);
      if (request.method() === "POST" && context) {
        const agentId = context[1]!;
        deps.clearVisitTurn(agentId);
        const current = deps.histories[agentId] ?? [];
        deps.histories[agentId] = [
          ...current,
          {
            id: `context-reset-${Date.now()}`,
            role: "system",
            parts: [{ type: "text", text: "已开始新对话，之后不再带入此前上下文" }],
            metadata: { custom: { agentUpKind: "context-reset" } },
          },
        ];
        await json(route, 200, { cleared: true });
        return true;
      }
  return false;
}
