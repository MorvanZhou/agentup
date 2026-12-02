import type { Request, Route } from "@playwright/test";

import type { RuntimeDeps } from "../deps";
import { json } from "../http";
import type { LocalAgentRecord } from "../types";

/** e2e runtime mock：市场 / 本机 Agent / 发布 */
export async function tryAgents(
  deps: RuntimeDeps,
  route: Route,
  request: Request,
  path: string,
  url: URL,
): Promise<boolean> {
      if (request.method() === "GET" && path === "/agents/public") {
        const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
        await json(route, 200, {
          agents: deps.agents
            .filter((agent) => {
              if (!q) return true;
              return (
                agent.name.toLowerCase().includes(q) ||
                agent.role.toLowerCase().includes(q) ||
                agent.background.toLowerCase().includes(q) ||
                agent.agent_id.toLowerCase().includes(q)
              );
            })
            .map((agent) => ({ ...agent, recruited: false, remark: "" })),
        });
        return true;
      }
      if (request.method() === "GET" && path === "/agents") {
        const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
        const recruitedOnly = url.searchParams.get("recruited") === "true";
        await json(route, 200, {
          agents: deps.agents.filter((agent) => {
            if (recruitedOnly && !agent.recruited) return false;
            if (!q) return true;
            return (
              agent.name.toLowerCase().includes(q) ||
              agent.role.toLowerCase().includes(q) ||
              agent.background.toLowerCase().includes(q) ||
              agent.agent_id.toLowerCase().includes(q)
            );
          }),
        });
        return true;
      }
      if (request.method() === "GET" && path === "/agents/owned") {
        const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
        await json(route, 200, {
          agents: deps.agents.filter((agent) => {
            if (agent.agent_id !== "writer") return false;
            if (!q) return true;
            return (
              agent.name.toLowerCase().includes(q) ||
              agent.role.toLowerCase().includes(q) ||
              agent.background.toLowerCase().includes(q) ||
              agent.agent_id.toLowerCase().includes(q)
            );
          }),
        });
        return true;
      }
      const recruit = path.match(/^\/agents\/([^/]+)\/recruit$/);
      if (request.method() === "POST" && recruit) {
        const agent = deps.agents.find((item) => item.agent_id === recruit[1]);
        if (!agent) {
          await json(route, 404, { error: "找不到 Agent" });
          return true;
        }
        // 模拟终身台账：同一用户首次招募才 +1
        if (!agent.recruited) agent.recruit_count += 1;
        agent.recruited = true;
        await json(route, 200, {
          user_id: "patient-a",
          agent_id: agent.agent_id,
          name: agent.name,
          latest_version: agent.latest_version,
          latest_digest: agent.latest_digest,
          remark: agent.remark,
        });
        return true;
      }
      const remarkMatch = path.match(/^\/agents\/([^/]+)\/remark$/);
      if (request.method() === "PUT" && remarkMatch) {
        const agent = deps.agents.find((item) => item.agent_id === remarkMatch[1]);
        if (!agent?.recruited) {
          await json(route, 403, { error: "尚未招募" });
          return true;
        }
        const body = request.postDataJSON() as { remark?: string };
        agent.remark =
          typeof body.remark === "string" ? body.remark.trim().replace(/\s+/g, " ").slice(0, 40) : "";
        await json(route, 200, {
          user_id: "patient-a",
          agent_id: agent.agent_id,
          name: agent.name,
          latest_version: agent.latest_version,
          latest_digest: agent.latest_digest,
          remark: agent.remark,
        });
        return true;
      }
      const dismiss = path.match(/^\/agents\/([^/]+)\/dismiss$/);
      if (request.method() === "POST" && dismiss) {
        const agent = deps.agents.find((item) => item.agent_id === dismiss[1]);
        if (!agent?.recruited) {
          await json(route, 403, { error: "尚未招募" });
          return true;
        }
        const agentId = dismiss[1];
        agent.recruited = false;
        agent.remark = "";
        agent.local_version = 0;
        delete deps.histories[agentId];
        delete deps.uiUnread[agentId];
        delete deps.uiPreviews[agentId];
        delete deps.uiLastActiveAt[agentId];
        await json(route, 200, { status: "ok" });
        return true;
      }
      const deleteOwned = path.match(/^\/agents\/([^/]+)$/);
      if (request.method() === "DELETE" && deleteOwned) {
        const agentId = deleteOwned[1];
        const index = deps.agents.findIndex((item) => item.agent_id === agentId);
        if (index < 0) {
          await json(route, 404, { error: "找不到 Agent" });
          return true;
        }
        deps.agents.splice(index, 1);
        delete deps.histories[agentId];
        delete deps.uiUnread[agentId];
        delete deps.uiPreviews[agentId];
        delete deps.uiLastActiveAt[agentId];
        await json(route, 200, { status: "ok" });
        return true;
      }
      if (request.method() === "POST" && path === "/agents/inspect") {
        if (deps.options?.inspectError) {
          await json(route, 400, deps.options.inspectError);
          return true;
        }
        await json(route, 200, { file_count: 2 });
        return true;
      }
      if (request.method() === "POST" && path === "/agents/publish-editor/preview") {
        const body = request.postDataJSON() as { published_agent_id?: string };
        const agent = deps.agents.find((item) => item.agent_id === body.published_agent_id);
        if (!agent) {
          await json(route, 404, { error: "找不到要更新的 Agent" });
          return true;
        }
        await json(route, 200, {
          agent_id: agent.agent_id,
          name: agent.name,
          role: agent.role,
          background: agent.background,
          rules: "",
          skills: [],
          mcp_servers: {},
          avatar_url: agent.avatar_url,
        });
        return true;
      }
      if (request.method() === "POST" && path === "/agents/publish-editor") {
        if (deps.options?.inspectError) {
          await json(route, 400, deps.options.inspectError);
          return true;
        }
        if (deps.options?.publishError) {
          await json(route, 403, { error: deps.options.publishError });
          return true;
        }
        const body = request.postDataJSON() as {
          name: string;
          role?: string;
          background: string;
          agent_id?: string;
          rules?: string;
        };
        await json(route, 200, deps.upsertPublishedWriter(body));
        return true;
      }
      if (request.method() === "POST" && path === "/agents/publish") {
        if (deps.options?.publishError) {
          await json(route, 403, { error: deps.options.publishError });
          return true;
        }
        const body = request.postDataJSON() as {
          name: string;
          role?: string;
          background: string;
          agent_id?: string;
          rules?: string;
        };
        await json(route, 200, deps.upsertPublishedWriter(body));
        return true;
      }
      const cardUpdate = path.match(/^\/agents\/([^/]+)\/card$/);
      if (request.method() === "PUT" && cardUpdate) {
        const agent = deps.agents.find((item) => item.agent_id === cardUpdate[1]);
        if (!agent) {
          await json(route, 404, { error: "找不到这个 Agent" });
          return true;
        }
        const body = request.postDataJSON() as {
          name: string;
          role?: string;
          background: string;
          rules?: string;
          avatar_data_url?: string;
        };
        const nextRole = body.role ?? "";
        const nextRules = typeof body.rules === "string" ? body.rules : (agent.rules ?? "");
        const nextAvatar =
          typeof body.avatar_data_url === "string" && body.avatar_data_url.length > 0
            ? body.avatar_data_url
            : null;
        const cardDirty =
          agent.name !== body.name ||
          agent.role !== nextRole ||
          agent.background !== body.background ||
          (agent.rules ?? "") !== nextRules ||
          nextAvatar !== null;
        agent.name = body.name;
        agent.role = nextRole;
        agent.background = body.background;
        agent.rules = nextRules;
        if (nextAvatar !== null) {
          agent.has_avatar = true;
          agent.avatar_url = nextAvatar;
        }
        // 与 backend 一致：名片有变更才升版，方便顶栏「更新」红点测。
        if (cardDirty) agent.latest_version += 1;
        await json(route, 200, agent);
        return true;
      }
      if (request.method() === "POST" && path === "/agents/local/from-published") {
        const body = request.postDataJSON() as { published_agent_id?: string };
        const published = deps.agents.find((item) => item.agent_id === body.published_agent_id);
        if (!published) {
          await json(route, 404, { error: "找不到已发布 Agent" });
          return true;
        }
        deps.localSeq += 1;
        const created: LocalAgentRecord = {
          agent_id: `loc-writer${deps.localSeq}`,
          name: published.name,
          role: published.role,
          background: published.background,
          rules: "",
          skills: [],
          mcp_servers: {},
          published_agent_id: published.agent_id,
          latest_version: published.latest_version,
          latest_digest: published.latest_digest,
          created_at: "2026-02-01T00:00:00Z",
          updated_at: "2026-02-01T00:00:00Z",
          avatar_url: published.avatar_url,
        };
        deps.localAgents.push(created);
        await json(route, 200, deps.localCard(created));
        return true;
      }
      if (request.method() === "GET" && path === "/agents/local") {
        await json(route, 200, { agents: deps.localAgents.map(deps.localCard) });
        return true;
      }
      if (request.method() === "POST" && path === "/agents/local") {
        const body = request.postDataJSON() as {
          name: string;
          role?: string;
          background: string;
          rules?: string;
          skill_paths?: string[];
          mcp_servers?: Record<string, unknown>;
          avatar_data_url?: string;
        };
        deps.localSeq += 1;
        const created: LocalAgentRecord = {
          agent_id: `loc-writer${deps.localSeq}`,
          name: body.name,
          role: body.role ?? "",
          background: body.background,
          rules: typeof body.rules === "string" ? body.rules : "",
          skills: Array.isArray(body.skill_paths)
            ? body.skill_paths.map((item) => item.split("/").pop() || item)
            : [],
          mcp_servers: body.mcp_servers && typeof body.mcp_servers === "object" ? body.mcp_servers : {},
          published_agent_id: null,
          latest_version: 1,
          latest_digest: `local-digest-${deps.localSeq}`,
          created_at: "2026-02-01T00:00:00Z",
          updated_at: "2026-02-01T00:00:00Z",
          avatar_url:
            typeof body.avatar_data_url === "string" && body.avatar_data_url.length > 0
              ? body.avatar_data_url
              : deps.FAKE_AVATAR,
        };
        deps.localAgents.push(created);
        await json(route, 200, deps.localCard(created));
        return true;
      }
      const localOne = path.match(/^\/agents\/local\/([^/]+)$/);
      if (localOne) {
        const agent = deps.localAgents.find((item) => item.agent_id === localOne[1]);
        if (!agent) {
          await json(route, 404, { error: "找不到本机 Agent" });
          return true;
        }
        if (request.method() === "GET") {
          await json(route, 200, deps.localCard(agent));
          return true;
        }
        if (request.method() === "PUT") {
          const body = request.postDataJSON() as {
            name: string;
            role?: string;
            background: string;
            rules?: string;
            skill_paths?: string[];
            remove_skills?: string[];
            mcp_servers?: Record<string, unknown>;
            avatar_data_url?: string;
          };
          agent.name = body.name;
          agent.role = body.role ?? "";
          agent.background = body.background;
          if (typeof body.rules === "string") agent.rules = body.rules;
          if (typeof body.avatar_data_url === "string" && body.avatar_data_url.length > 0) {
            agent.avatar_url = body.avatar_data_url;
          }
          if (Array.isArray(body.remove_skills)) {
            agent.skills = agent.skills.filter((name) => !body.remove_skills!.includes(name));
          }
          if (Array.isArray(body.skill_paths)) {
            for (const skillPath of body.skill_paths) {
              const label = skillPath.split("/").pop() || skillPath;
              if (!agent.skills.includes(label)) agent.skills.push(label);
            }
          }
          if (body.mcp_servers && typeof body.mcp_servers === "object") {
            agent.mcp_servers = body.mcp_servers;
          }
          agent.updated_at = "2026-02-02T00:00:00Z";
          await json(route, 200, deps.localCard(agent));
          return true;
        }
        if (request.method() === "DELETE") {
          const index = deps.localAgents.findIndex((item) => item.agent_id === localOne[1]);
          if (index >= 0) deps.localAgents.splice(index, 1);
          await json(route, 200, { status: "ok" });
          return true;
        }
      }
      const localBind = path.match(/^\/agents\/local\/([^/]+)\/published$/);
      if (request.method() === "PUT" && localBind) {
        const agent = deps.localAgents.find((item) => item.agent_id === localBind[1]);
        if (!agent) {
          await json(route, 404, { error: "找不到本机 Agent" });
          return true;
        }
        const body = request.postDataJSON() as { published_agent_id: string };
        agent.published_agent_id = body.published_agent_id;
        await json(route, 200, deps.localCard(agent));
        return true;
      }
      const directory = path.match(/^\/agents\/([^/]+)\/directory$/);
      if (request.method() === "POST" && directory) {
        const agentId = directory[1]!;
        if (agentId.startsWith("loc-")) {
          const local = deps.localAgents.find((item) => item.agent_id === agentId);
          if (!local) {
            await json(route, 404, { error: "找不到本机 Agent" });
            return true;
          }
          await json(route, 200, { path: `/tmp/agentup/users/patient-a/agents/${agentId}` });
          return true;
        }
        const agent = deps.agents.find((item) => item.agent_id === agentId);
        if (!agent?.recruited) {
          await json(route, 403, { error: "尚未招募" });
          return true;
        }
        await json(route, 200, { path: `/tmp/agentup/users/patient-a/agents/${agent.agent_id}` });
        return true;
      }
      const sync = path.match(/^\/agents\/([^/]+)\/sync$/);
      if (request.method() === "POST" && sync) {
        const agent = deps.agents.find((item) => item.agent_id === sync[1]);
        if (!agent?.recruited) {
          await json(route, 403, { error: "尚未招募" });
          return true;
        }
        agent.local_version = agent.latest_version;
        await json(route, 200, {
          user_id: "patient-a",
          agent_id: agent.agent_id,
          package_version: agent.latest_version,
          package_digest: agent.latest_digest,
        });
        return true;
      }
  return false;
}
