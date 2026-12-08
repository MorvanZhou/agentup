import type { Request, Route } from "@playwright/test";

import { askUserChunks, askUserQuestions, makeFollowUp, sdkProcessChunks } from "../chunks";
import { json, sse } from "../http";
import type { RuntimeDeps } from "../deps";

/** e2e runtime mock：follow-up / prompt / 审批 / 旁路 turn-stream */
export async function tryChat(
  deps: RuntimeDeps,
  route: Route,
  request: Request,
  path: string,
  url: URL,
): Promise<boolean> {
      // ── followUp 队列 mock（本地 Agent App 接入，见 .cursor/skills/agentup-sdk-adapter/references/follow-up.md） ──
      if (path === "/follow-ups") {
        if (request.method() === "GET") {
          await json(route, 200, { queue: deps.followUpQueue });
          return true;
        }
        if (request.method() === "POST") {
          const body = request.postDataJSON() as { text?: string };
          const item = makeFollowUp(typeof body.text === "string" ? body.text : "");
          deps.followUpQueue.push(item);
          await json(route, 202, { queued: item, queue: deps.followUpQueue });
          return true;
        }
        if (request.method() === "DELETE") {
          const cleared = deps.followUpQueue.length;
          deps.followUpQueue = [];
          await json(route, 200, { cleared });
          return true;
        }
      }
      const followUpItem = path.match(/^\/follow-ups\/([^/]+)(?:\/promote)?$/);
      if (followUpItem) {
        const id = decodeURIComponent(followUpItem[1]!);
        if (path.endsWith("/promote") && request.method() === "POST") {
          const at = deps.followUpQueue.findIndex((item) => item.id === id);
          if (at > 0) {
            const [row] = deps.followUpQueue.splice(at, 1);
            deps.followUpQueue.unshift(row!);
          }
          await json(route, 200, { queue: deps.followUpQueue });
          return true;
        }
        if (request.method() === "PATCH") {
          const body = request.postDataJSON() as { text?: string };
          const row = deps.followUpQueue.find((item) => item.id === id);
          if (row && typeof body.text === "string" && body.text.trim()) row.text = body.text.trim();
          await json(route, 200, { queue: deps.followUpQueue });
          return true;
        }
        if (request.method() === "DELETE") {
          deps.followUpQueue = deps.followUpQueue.filter((item) => item.id !== id);
          await json(route, 200, { queue: deps.followUpQueue });
          return true;
        }
      }

      // 队列被消费的那一轮：桌面连 /turn-stream 看直播（.cursor/skills/agentup-sdk-adapter/references/follow-up.md）。
      // runtime 的顺序是先 echo 拼好的用户那条，再出助手正文——错的那个版本反过来。
      // slow-stream：切走再挂时旁路重放同一回合（close≠abort）。
      if (request.method() === "GET" && path === "/turn-stream") {
        const turnAgentId = url.searchParams.get("agent_id") ?? "";
        // HITL 等待：Hub 未闭合，旁路应挂住；404+onDone 会 reloadHistory 把停止/关闭按钮拆掉。
        if (
          turnAgentId &&
          (deps.pendingApprovals.has(turnAgentId) || deps.pendingAskUsers.has(turnAgentId))
        ) {
          await deps.holdTurnStream(route);
          return true;
        }
        if (deps.options?.prompt === "slow-stream" && turnAgentId) {
          const hub = deps.turnHubs.get(turnAgentId);
          if (!hub) {
            await json(route, 404, { error: "本场景没有旁路流" });
            return true;
          }
          const deadline = Date.now() + 5_000;
          while (!hub.ready && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 40));
          }
          if (!hub.ready) {
            await json(route, 404, { error: "旁路流尚未就绪" });
            return true;
          }
          if (hub.replayCount >= 8) {
            await deps.holdTurnStream(route);
            return true;
          }
          hub.replayCount += 1;
          try {
            await route.fulfill({
              status: 200,
              headers: {
                "content-type": "text/event-stream; charset=utf-8",
                "x-vercel-ai-ui-message-stream": "v1",
                "cache-control": "no-cache",
              },
              body: sse(hub.chunks),
            });
          } catch {
            /* 页面关了 */
          } finally {
            // 旁路播完即闲：下一拍 pulse 不再 busy，历史可接棒。
            deps.busyAgentIds.delete(turnAgentId);
          }
          return true;
        }
        if (deps.options?.prompt !== "follow-up-drain") {
          await json(route, 404, { error: "本场景没有旁路流" });
          return true;
        }
        // 已播过：回放同一份（首轮常被 reload / wake 抖动掐断）。次数用尽再挂住。
        if (deps.drainedEcho !== null) {
          if (deps.drainReplayCount >= 8) {
            await deps.holdTurnStream(route);
            return true;
          }
          deps.drainReplayCount += 1;
          await new Promise((resolve) => setTimeout(resolve, 30));
          await deps.fulfillDrain(route, turnAgentId);
          return true;
        }
        // 等第一轮收完、队列里真有东西，再发消费轮
        const deadline = Date.now() + 15_000;
        while (!(deps.firstDrainTurnServed && deps.followUpQueue.length > 0) && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (deps.drainedEcho !== null) {
          if (deps.drainReplayCount >= 8) {
            await deps.holdTurnStream(route);
            return true;
          }
          deps.drainReplayCount += 1;
          await new Promise((resolve) => setTimeout(resolve, 30));
          await deps.fulfillDrain(route, turnAgentId);
          return true;
        }
        await deps.fulfillDrain(route, turnAgentId);
        return true;
      }

      // 插话：API / Pi 原生接入走 runtime 的 Pi 原生 steer（.cursor/skills/agentup-sdk-adapter/references/follow-up.md）。
      // `interruptible-fallback` 场景 = runtime 没接住（会话没在跑等）→ 退回停止后重发。
      // 成功时写入 history：回合结束后 reloadHistory 能看到中段用户气泡。
      const steerMatch = path.match(/^\/agents\/([^/]+)\/steer$/);
      if (steerMatch && request.method() === "POST") {
        const steered = deps.options?.prompt !== "interruptible-fallback";
        if (steered) {
          const agentId = decodeURIComponent(steerMatch[1]!);
          const body = request.postDataJSON() as { text?: string } | null;
          const text = typeof body?.text === "string" ? body.text.trim() : "";
          if (text) {
            const list = deps.histories[agentId] ?? (deps.histories[agentId] = []);
            list.push({
              id: `steer-${Date.now()}`,
              role: "user",
              parts: [{ type: "text", text }],
            });
          }
        }
        await json(route, 200, { steered });
        return true;
      }

      // 显式停止：解开 busy + 清 HITL（HTTP close 不会走到这里）。
      const abortMatch =
        path === "/personal-assistant/abort"
          ? ["", "personal-assistant"]
          : path.match(/^\/agents\/([^/]+)\/abort$/);
      if (abortMatch && request.method() === "POST") {
        deps.clearVisitTurn(decodeURIComponent(abortMatch[1]!));
        await json(route, 200, { aborted: true });
        return true;
      }

      const promptMatch =
        path === "/personal-assistant/prompt"
          ? ["", "personal-assistant"]
          : path.match(/^\/agents\/([^/]+)\/prompt$/);
      if (request.method() === "POST" && promptMatch) {
        if (deps.options?.prompt === "missing-model") {
          await json(route, 503, { error: "打开会话前请先在设置中配置本地模型" });
          return true;
        }
        // 第一轮挂起（保持 busy）；之后的 prompt 一律 202 入队，模拟 SDK 接入没有 steer。
        // `follow-up-drain` 挂 2.5s：够塞队列；消费轮靠下方 pulse 标 busy，勿再等 12s 空闲拍。
        if (deps.options?.prompt === "follow-up" || deps.options?.prompt === "follow-up-drain") {
          deps.followUpPrompts += 1;
          if (deps.followUpPrompts === 1) {
            const agentId = decodeURIComponent(promptMatch[1]!);
            const firstBody = request.postDataJSON() as { text?: string } | null;
            const firstText =
              typeof firstBody?.text === "string" && firstBody.text.trim()
                ? firstBody.text.trim()
                : "先查全国";
            await new Promise((resolve) =>
              setTimeout(resolve, deps.options?.prompt === "follow-up-drain" ? 2_500 : 20_000),
            );
            // 先落盘再 fulfill：wake 旁路 onDone→reloadHistory 时不能把「旧回复」冲没。
            const hist = deps.histories[agentId] ?? (deps.histories[agentId] = []);
            hist.push(
              {
                id: "follow-up-old-user",
                role: "user",
                parts: [{ type: "text", text: firstText }],
              },
              {
                id: "follow-up-old",
                role: "assistant",
                parts: [{ type: "text", text: "旧回复", state: "done" }],
              },
            );
            deps.firstDrainTurnServed = true;
            if (deps.options?.prompt === "follow-up-drain") deps.drainWake = true;
            try {
              await route.fulfill({
                status: 200,
                headers: {
                  "content-type": "text/event-stream; charset=utf-8",
                  "x-vercel-ai-ui-message-stream": "v1",
                  "cache-control": "no-cache",
                },
                body: sse([
                  { type: "start", messageId: "follow-up-old" },
                  { type: "start-step" },
                  { type: "text-start", id: "follow-up-old-text" },
                  { type: "text-delta", id: "follow-up-old-text", delta: "旧回复" },
                  { type: "text-end", id: "follow-up-old-text" },
                  { type: "finish-step" },
                  { type: "finish" },
                ]),
              });
            } catch {
              /* 客户端已断 */
            }
            return true;
          }
          const body = request.postDataJSON() as { text?: string } | null;
          const item = makeFollowUp(typeof body?.text === "string" ? body.text : "");
          deps.followUpQueue.push(item);
          await json(route, 202, { queued: item, queue: deps.followUpQueue });
          return true;
        }
        // 模拟长回复：先挂起再吐完整 SSE；切走靠 hub + pulse busy 再挂旁路。
        if (deps.options?.prompt === "slow-stream") {
          const agentId = decodeURIComponent(promptMatch[1]!);
          const body = request.postDataJSON() as { text?: string; messages?: unknown } | null;
          const userText =
            typeof body?.text === "string" && body.text.trim()
              ? body.text.trim()
              : "咳嗽三天";
          deps.busyAgentIds.add(agentId);
          const turn = `live-${Date.now()}-${Math.random().toString(16).slice(2)}`;
          const chunks = defaultReplyChunks(turn);
          // 历史提前落盘：慢机切走再挂时 force load 不必等 1.5s / fulfill。
          const list = deps.histories[agentId] ?? (deps.histories[agentId] = []);
          // 历史只放 text：避免 dynamic-tool 解析差异导致整页 history 被丢弃。
          list.push(
            {
              id: `${turn}-user`,
              role: "user",
              parts: [{ type: "text", text: userText }],
            },
            {
              id: `${turn}-assistant`,
              role: "assistant",
              parts: [{ type: "text", text: "你好", state: "done" }],
            },
          );
          const hub = { chunks, ready: false, replayCount: 0 };
          deps.turnHubs.set(agentId, hub);
          // Win 慢机：切走再挂常在 1.5s 内；过长延迟会让旁路 404，只剩空历史
          await new Promise((resolve) => setTimeout(resolve, 400));
          hub.ready = true;
          try {
            await route.fulfill({
              status: 200,
              headers: {
                "content-type": "text/event-stream; charset=utf-8",
                "x-vercel-ai-ui-message-stream": "v1",
                "cache-control": "no-cache",
              },
              body: sse(chunks),
            });
          } catch {
            /* 客户端已断 */
          }
          // 不论 fulfill 是否抛错都保留 busy+hub：旁路 /turn-stream 播完再清。
          return true;
        }
        // 第一轮挂起，直到客户端中止或下一轮 prompt 到来；第二轮立刻返回新助手正文。
        // `interruptible-fallback` 同样挂起第一轮，只是 /steer 会回 false（见上）
        if (deps.options?.prompt === "interruptible" || deps.options?.prompt === "interruptible-fallback") {
          deps.interruptiblePrompts += 1;
          if (deps.interruptiblePrompts === 1) {
            await new Promise<void>((resolve) => {
              deps.releaseFirstInterrupt = resolve;
              setTimeout(resolve, 30_000);
            });
            try {
              await route.fulfill({
                status: 200,
                headers: {
                  "content-type": "text/event-stream; charset=utf-8",
                  "x-vercel-ai-ui-message-stream": "v1",
                  "cache-control": "no-cache",
                },
                body: sse([
                  { type: "start", messageId: "interrupt-old" },
                  { type: "start-step" },
                  { type: "text-start", id: "interrupt-old-text" },
                  { type: "text-delta", id: "interrupt-old-text", delta: "旧回复" },
                  { type: "text-end", id: "interrupt-old-text" },
                  { type: "finish-step" },
                  { type: "finish" },
                ]),
              });
              return true;
            } catch {
              return true;
            }
          }
          deps.releaseFirstInterrupt?.();
          await route.fulfill({
            status: 200,
            headers: {
              "content-type": "text/event-stream; charset=utf-8",
              "x-vercel-ai-ui-message-stream": "v1",
              "cache-control": "no-cache",
            },
            body: sse([
              { type: "start", messageId: `interrupt-new-${deps.interruptiblePrompts}` },
              { type: "start-step" },
              { type: "text-start", id: "interrupt-new-text" },
              { type: "text-delta", id: "interrupt-new-text", delta: "新回复" },
              { type: "text-end", id: "interrupt-new-text" },
              { type: "finish-step" },
              { type: "finish" },
            ]),
          });
          return true;
        }
        const agentId = decodeURIComponent(promptMatch[1]!);
        const turn = `live-${Date.now()}-${Math.random().toString(16).slice(2)}`;
        const approvalId = `approval-${agentId}`;
        const askUserId = `ask-user-${agentId}`;
        const toolCallId = `${turn}-call`;
        const promptBody = request.postDataJSON() as { text?: string } | null;
        const userText =
          typeof promptBody?.text === "string" && promptBody.text.trim()
            ? promptBody.text.trim()
            : "你好";
        // HITL：流可 finish，但 busy+pending 要留到显式决定/停止（防 idle 幽灵清理）。
        // 同时写入 history：停止后 busy 消失会 force load，空历史会把现场消息刷没。
        if (deps.options?.prompt === "approval") {
          const args = { command: "node weather.mjs" };
          deps.busyAgentIds.add(agentId);
          deps.pendingApprovals.set(agentId, {
            id: approvalId,
            agent_id: agentId,
            tool_call_id: toolCallId,
            tool_name: "bash",
            args,
          });
          seedHitlHistory(deps, agentId, turn, userText, {
            type: "dynamic-tool",
            toolCallId,
            toolName: "bash",
            state: "input-available",
            input: args,
          });
        } else if (
          deps.options?.prompt === "ask-user" ||
          deps.options?.prompt === "ask-user-multi"
        ) {
          const multi = deps.options.prompt === "ask-user-multi";
          const questions = askUserQuestions(multi);
          deps.busyAgentIds.add(agentId);
          deps.pendingAskUsers.set(agentId, {
            id: askUserId,
            agent_id: agentId,
            tool_call_id: toolCallId,
            questions,
          });
          seedHitlHistory(deps, agentId, turn, userText, {
            type: "dynamic-tool",
            toolCallId,
            toolName: "ask_user",
            state: "input-available",
            input: { questions },
          });
        }
        const chunks =
          deps.options?.prompt === "approval"
            ? [
                { type: "start", messageId: `${turn}-assistant` },
                { type: "start-step" },
                {
                  type: "tool-input-available",
                  toolCallId,
                  toolName: "bash",
                  input: { command: "node weather.mjs" },
                  dynamic: true,
                },
                {
                  type: "data-agentup-approval",
                  data: {
                    id: approvalId,
                    toolCallId,
                    toolName: "bash",
                    args: { command: "node weather.mjs" },
                  },
                  transient: true,
                },
                { type: "finish-step" },
                { type: "finish" },
              ]
            : deps.options?.prompt === "ask-user" || deps.options?.prompt === "ask-user-multi"
              ? [
                  ...askUserChunks(turn, askUserId, deps.options.prompt === "ask-user-multi"),
                  { type: "finish-step" },
                  { type: "finish" },
                ]
              : deps.options?.prompt === "sdk-process"
                ? sdkProcessChunks(turn)
                : defaultReplyChunks(turn);
        await route.fulfill({
          status: 200,
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "x-vercel-ai-ui-message-stream": "v1",
            "cache-control": "no-cache",
          },
          body: sse(chunks),
        });
        return true;
      }
      if (request.method() === "POST" && /^\/approvals\/[^/]+$/.test(path)) {
        const id = decodeURIComponent(path.slice("/approvals/".length));
        for (const [agentId, row] of deps.pendingApprovals) {
          if (row.id === id) {
            deps.clearVisitTurn(agentId);
            break;
          }
        }
        await json(route, 200, { decided: true });
        return true;
      }
      if (request.method() === "POST" && /^\/ask-user\/[^/]+$/.test(path)) {
        const id = decodeURIComponent(path.slice("/ask-user/".length));
        for (const [agentId, row] of deps.pendingAskUsers) {
          if (row.id === id) {
            deps.clearVisitTurn(agentId);
            break;
          }
        }
        await json(route, 200, { answered: true });
        return true;
      }
  return false;
}

/** busy 解除后 ConversationPage 会 force load；HITL 现场必须已在 history。 */
function seedHitlHistory(
  deps: RuntimeDeps,
  agentId: string,
  turn: string,
  userText: string,
  toolPart: Record<string, unknown>,
): void {
  const list = deps.histories[agentId] ?? (deps.histories[agentId] = []);
  list.push(
    {
      id: `${turn}-user`,
      role: "user",
      parts: [{ type: "text", text: userText }],
    },
    {
      id: `${turn}-assistant`,
      role: "assistant",
      parts: [toolPart],
    },
  );
}

function defaultReplyChunks(turn: string): unknown[] {
  return [
    { type: "start", messageId: `${turn}-assistant` },
    { type: "start-step" },
    { type: "reasoning-start", id: `${turn}-reasoning` },
    { type: "reasoning-delta", id: `${turn}-reasoning`, delta: "先看" },
    { type: "reasoning-end", id: `${turn}-reasoning` },
    { type: "text-start", id: `${turn}-text` },
    { type: "text-delta", id: `${turn}-text`, delta: "你好" },
    { type: "text-end", id: `${turn}-text` },
    {
      type: "tool-input-start",
      toolCallId: `${turn}-call`,
      toolName: "read",
      dynamic: true,
    },
    {
      type: "tool-input-delta",
      toolCallId: `${turn}-call`,
      inputTextDelta: '{"path":"note"}',
    },
    {
      type: "tool-input-available",
      toolCallId: `${turn}-call`,
      toolName: "read",
      input: { path: "note" },
      dynamic: true,
    },
    {
      type: "tool-output-available",
      toolCallId: `${turn}-call`,
      output: "病历",
      dynamic: true,
      preliminary: true,
    },
    {
      type: "tool-output-available",
      toolCallId: `${turn}-call`,
      output: "病历",
      dynamic: true,
    },
    { type: "finish-step" },
    { type: "finish" },
  ];
}
