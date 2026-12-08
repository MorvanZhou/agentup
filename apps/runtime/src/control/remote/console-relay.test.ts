import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";

import {
  setModelEnabled,
  upsertProviderConnection,
} from "../../config/provider/index.js";
import { createLocalAgent } from "../../local/agents/local-agent.js";
import { ensurePersonalAssistant } from "../../local/assistant/personal-assistant.js";
import { readState, writeUiState } from "../../local/user/state.js";
import { ApprovalBroker } from "../../session/hitl/approval/index.js";
import { RemoteConsoleRelay } from "./console-relay.js";
import { REMOTE_HITL_RESOLVED_EVENT } from "./hitl-kinds.js";
import type { DevicePresence } from "./device-presence.js";

const assistantBase = {
  api: "openai-completions",
  provider: "ollama",
  model: "qwen3:0.6b",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  timestamp: 0,
};

function stubPresence(sent: Array<Record<string, unknown>>): DevicePresence {
  return {
    send(frame: Record<string, unknown>) {
      sent.push(frame);
      return true;
    },
  } as unknown as DevicePresence;
}

describe("RemoteConsoleRelay pull_history", () => {
  it("reads personal-assistant from users/<id>/personal-assistant, not agents/", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-relay-"));
    const userId = "user-a";
    const pa = ensurePersonalAssistant(root, userId);
    const cwd = path.join(pa, "cwd");
    const sessions = path.join(pa, "sessions");
    const manager = SessionManager.continueRecent(cwd, sessions);
    manager.appendMessage({
      role: "user",
      content: "desktop-hi",
      timestamp: Date.UTC(2026, 11, 2, 10, 0, 0),
    } as never);
    manager.appendMessage({
      ...assistantBase,
      timestamp: Date.UTC(2026, 11, 2, 10, 0, 1),
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: "hello-from-desktop" }],
    } as never);

    // 错误路径：若误用 visitSession(agents/personal-assistant) 会读到这里并得到空
    const wrong = path.join(root, "users", userId, "agents", "personal-assistant");
    fs.mkdirSync(path.join(wrong, "sessions"), { recursive: true });
    fs.mkdirSync(path.join(wrong, "cwd"), { recursive: true });

    const sent: Array<Record<string, unknown>> = [];
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false } as never,
      approvals: { subscribe: () => () => undefined, decide: () => false } as never,
      shellHang: { subscribe: () => () => undefined } as never,
      presence: stubPresence(sent),
    });
    relay.start();
    relay.handleFrame({
      type: "rpc",
      id: "h1",
      method: "pull_history",
      params: { agent_id: "personal-assistant", limit: 20 },
    });

    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === "h1")).toBe(true);
    });
    const result = sent.find((f) => f.type === "rpc_result" && f.id === "h1") as {
      ok: boolean;
      result?: { messages?: Array<{ text?: string; role?: string }> };
      error?: string;
    };
    expect(result.ok).toBe(true);
    const texts = (result.result?.messages ?? []).map((m) => m.text);
    expect(texts).toContain("desktop-hi");
    expect(texts).toContain("hello-from-desktop");
  });
});

describe("RemoteConsoleRelay list_visits order", () => {
  it("ranks personal first then last_active_at; HITL pins ahead of idle", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-list-"));
    const userId = "user-list";
    ensurePersonalAssistant(root, userId);
    const oldAgent = await createLocalAgent(root, userId, {
      name: "旧对话",
      role: "a",
      background: "b",
      rules: "c",
    });
    const freshAgent = await createLocalAgent(root, userId, {
      name: "新对话",
      role: "a",
      background: "b",
      rules: "c",
    });
    writeUiState(
      root,
      userId,
      {},
      {},
      {
        [oldAgent.agentId]: 100,
        [freshAgent.agentId]: 200,
        "personal-assistant": 1,
      },
    );

    const sent: Array<Record<string, unknown>> = [];
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false, listPending: () => [] } as never,
      approvals: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [{ id: "appr-1", agentId: oldAgent.agentId, userId }],
      } as never,
      shellHang: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();
    relay.handleFrame({ type: "rpc", id: "lv1", method: "list_visits", params: {} });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === "lv1")).toBe(true);
    });
    const result = sent.find((f) => f.type === "rpc_result" && f.id === "lv1") as {
      ok: boolean;
      result?: { visits?: Array<{ visit_id: string; last_active_at?: number; awaiting_hitl?: boolean }> };
    };
    expect(result.ok).toBe(true);
    const ids = (result.result?.visits ?? []).map((v) => v.visit_id);
    // 私人助理第一；旧对话有审批 → 置顶；新对话按 last_active_at 仍高于无活动项
    expect(ids[0]).toBe("personal-assistant");
    expect(ids[1]).toBe(oldAgent.agentId);
    expect(ids[2]).toBe(freshAgent.agentId);
    const byId = Object.fromEntries(
      (result.result?.visits ?? []).map((v) => [v.visit_id, v]),
    );
    expect(byId[oldAgent.agentId]?.awaiting_hitl).toBe(true);
    expect(byId[freshAgent.agentId]?.last_active_at).toBe(200);
  });

  it("includes agent role for one-to-one visits; groups omit role", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-role-"));
    const userId = "user-role";
    ensurePersonalAssistant(root, userId);
    const agent = await createLocalAgent(root, userId, {
      name: "天气",
      role: "查天气",
      background: "b",
      rules: "c",
    });
    const sent: Array<Record<string, unknown>> = [];
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false, listPending: () => [] } as never,
      approvals: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      shellHang: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      groupTurns: {
        list: () => [
          {
            id: "grp-role",
            title: "小队",
            members: [{ agentId: agent.agentId, name: agent.name }],
            holderSpeaking: false,
            phase: "idle",
          },
        ],
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();
    relay.handleFrame({ type: "rpc", id: "lv-role", method: "list_visits", params: {} });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === "lv-role")).toBe(true);
    });
    const result = sent.find((f) => f.type === "rpc_result" && f.id === "lv-role") as {
      ok: boolean;
      result?: {
        visits?: Array<{ visit_id: string; kind?: string; role?: string }>;
      };
    };
    expect(result.ok).toBe(true);
    const byId = Object.fromEntries((result.result?.visits ?? []).map((v) => [v.visit_id, v]));
    // 私人助理出厂岗位；一对一带 role；群无岗位字段
    expect(byId["personal-assistant"]?.role).toBeTruthy();
    expect(byId[agent.agentId]?.role).toBe("查天气");
    expect(byId["grp-role"]?.kind).toBe("group");
    expect(byId["grp-role"]?.role).toBeUndefined();
  });

  it("includes sidebar preview for agents and last group line", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-preview-"));
    const userId = "user-preview";
    ensurePersonalAssistant(root, userId);
    const agent = await createLocalAgent(root, userId, {
      name: "有预览",
      role: "a",
      background: "b",
      rules: "c",
    });
    writeUiState(
      root,
      userId,
      {},
      { [agent.agentId]: "上海今天晴，24°C。" },
      { [agent.agentId]: 10 },
    );
    const sent: Array<Record<string, unknown>> = [];
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false, listPending: () => [] } as never,
      approvals: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      shellHang: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      groupTurns: {
        list: () => [
          {
            id: "grp-preview",
            title: "小队",
            members: [{ agentId: agent.agentId, name: agent.name }],
            holderSpeaking: false,
            phase: "idle",
            lines: [
              {
                id: "l1",
                at: 1,
                role: "tool",
                authorId: agent.agentId,
                text: "工具过程不进副标题",
                mentionIds: [],
              },
              {
                id: "l2",
                at: 2,
                role: "user",
                authorId: "user",
                text: "帮我看下天气",
                mentionIds: [],
              },
            ],
          },
        ],
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();
    relay.handleFrame({ type: "rpc", id: "lv-preview", method: "list_visits", params: {} });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === "lv-preview")).toBe(true);
    });
    const result = sent.find((f) => f.type === "rpc_result" && f.id === "lv-preview") as {
      ok: boolean;
      result?: { visits?: Array<{ visit_id: string; preview?: string }> };
    };
    expect(result.ok).toBe(true);
    const byId = Object.fromEntries((result.result?.visits ?? []).map((v) => [v.visit_id, v]));
    expect(byId[agent.agentId]?.preview).toBe("上海今天晴，24°C。");
    expect(byId["grp-preview"]?.preview).toBe("帮我看下天气");
  });

  it("includes agent avatar_url and group faces in list_visits", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-av-list-"));
    const userId = "user-av-list";
    ensurePersonalAssistant(root, userId);
    const tinyPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const agent = await createLocalAgent(root, userId, {
      name: "有头像",
      role: "a",
      background: "b",
      rules: "c",
      avatarDataUrl: tinyPng,
    });
    const sent: Array<Record<string, unknown>> = [];
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false, listPending: () => [] } as never,
      approvals: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      shellHang: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      groupTurns: {
        list: () => [
          {
            id: "grp-1",
            title: "小队",
            members: [{ agentId: agent.agentId, name: agent.name }],
            holderSpeaking: false,
            phase: "idle",
          },
        ],
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();
    relay.handleFrame({ type: "rpc", id: "lv-av", method: "list_visits", params: {} });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === "lv-av")).toBe(true);
    });
    const result = sent.find((f) => f.type === "rpc_result" && f.id === "lv-av") as {
      ok: boolean;
      result?: {
        visits?: Array<{
          visit_id: string;
          kind?: string;
          avatar_url?: string;
          faces?: Array<{ agent_id: string; avatar_url?: string }>;
        }>;
      };
    };
    expect(result.ok).toBe(true);
    const byId = Object.fromEntries((result.result?.visits ?? []).map((v) => [v.visit_id, v]));
    expect(byId[agent.agentId]?.avatar_url?.startsWith("data:image/png")).toBe(true);
    expect(byId["grp-1"]?.kind).toBe("group");
    expect(byId["grp-1"]?.faces?.[0]?.agent_id).toBe(agent.agentId);
    expect(byId["grp-1"]?.faces?.[0]?.avatar_url?.startsWith("data:image/png")).toBe(true);
  });

  it("omits oversized local agent data URL avatars in list_visits", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-av-huge-"));
    const userId = "user-av-huge";
    ensurePersonalAssistant(root, userId);
    const tinyPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const agent = await createLocalAgent(root, userId, {
      name: "大头像",
      role: "a",
      background: "b",
      rules: "c",
      avatarDataUrl: tinyPng,
    });
    // 写入超大本机图（与 prod loc-computerassist ~600KB 同形），list_visits 必须省略
    const huge = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      Buffer.alloc(80_000, 1),
    ]);
    fs.writeFileSync(
      path.join(root, "users", userId, "agents", agent.agentId, "assets", "avatar.png"),
      huge,
    );
    const sent: Array<Record<string, unknown>> = [];
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false, listPending: () => [] } as never,
      approvals: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      shellHang: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();
    relay.handleFrame({ type: "rpc", id: "lv-huge", method: "list_visits", params: {} });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === "lv-huge")).toBe(true);
    });
    const result = sent.find((f) => f.type === "rpc_result" && f.id === "lv-huge") as {
      ok: boolean;
      result?: { visits?: Array<{ visit_id: string; avatar_url?: string }> };
    };
    expect(result.ok).toBe(true);
    const row = (result.result?.visits ?? []).find((v) => v.visit_id === agent.agentId);
    expect(row).toBeTruthy();
    expect(row?.avatar_url).toBeUndefined();
    const payload = JSON.stringify(result);
    expect(payload.length).toBeLessThan(10_000);
  });

  it("group busy follows phase only (ignore stuck holderSpeaking when idle)", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-grp-busy-"));
    const userId = "user-grp-busy";
    ensurePersonalAssistant(root, userId);
    const sent: Array<Record<string, unknown>> = [];
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false, listPending: () => [] } as never,
      approvals: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      shellHang: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      groupTurns: {
        list: () => [
          {
            id: "grp-stuck",
            title: "脏位群",
            members: [],
            // 磁盘脏位：已 idle 但 holderSpeaking 仍 true —— /app 不应一直 working
            holderSpeaking: true,
            phase: "idle",
          },
          {
            id: "grp-hold",
            title: "执掌中",
            members: [],
            holderSpeaking: true,
            phase: "holding",
          },
        ],
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();
    relay.handleFrame({ type: "rpc", id: "lv-busy", method: "list_visits", params: {} });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === "lv-busy")).toBe(true);
    });
    const result = sent.find((f) => f.type === "rpc_result" && f.id === "lv-busy") as {
      result?: { visits?: Array<{ visit_id: string; busy?: boolean }> };
    };
    const byId = Object.fromEntries((result.result?.visits ?? []).map((v) => [v.visit_id, v]));
    expect(byId["grp-stuck"]?.busy).toBe(false);
    expect(byId["grp-hold"]?.busy).toBe(true);
  });

  it("bumps last_active_at on turn_complete so reply reorders list", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-bump-"));
    const userId = "user-bump";
    ensurePersonalAssistant(root, userId);
    const agent = await createLocalAgent(root, userId, {
      name: "会回复",
      role: "a",
      background: "b",
      rules: "c",
    });
    writeUiState(root, userId, {}, {}, { [agent.agentId]: 10 });

    const sent: Array<Record<string, unknown>> = [];
    let onProgress: ((event: { type: string; agentId: string }) => void) | undefined;
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: (_uid: string, fn: (event: { type: string; agentId: string }) => void) => {
          onProgress = fn;
          return () => undefined;
        },
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false, listPending: () => [] } as never,
      approvals: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      shellHang: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();
    const before = Date.now();
    onProgress?.({ type: "done", agentId: agent.agentId });
    // turn_complete 在落盘 preview 之后异步发出
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "event" && f.event === "turn_complete")).toBe(true);
    });
    expect(readState(root, userId).lastActiveAt[agent.agentId]).toBeGreaterThanOrEqual(before);
  });
});

describe("RemoteConsoleRelay HITL resolve", () => {
  it("approve and resolve_shell call brokers and fan out hitl_resolved", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const decideApproval = vi.fn((_id: string, _allow: boolean, _scope: string) => true);
    const decideShell = vi.fn((_id: string, _action: string) => true);
    const markTurnDirty = vi.fn();
    const approvalResolved = new Set<(event: unknown) => void>();
    const shellResolved = new Set<(event: unknown) => void>();
    const relay = new RemoteConsoleRelay({
      userDataRoot: os.tmpdir(),
      userId: "u1",
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
        markTurnDirty,
      } as never,
      askUser: {
        subscribe: () => () => undefined,
        answer: () => false,
        listPending: () => [],
        subscribeResolved: () => () => undefined,
      } as never,
      approvals: {
        subscribe: () => () => undefined,
        decide: (id: string, allow: boolean, scope: string) => {
          const ok = decideApproval(id, allow, scope);
          if (ok) {
            for (const listener of approvalResolved) {
              listener({
                request: { id, userId: "u1", agentId: "agent-a" },
                allowed: allow,
                via: "decide",
              });
            }
          }
          return ok;
        },
        listPending: () => [{ id: "appr-1", agentId: "agent-a", userId: "u1" }],
        subscribeResolved: (listener: (event: unknown) => void) => {
          approvalResolved.add(listener);
          return () => approvalResolved.delete(listener);
        },
      } as never,
      shellHang: {
        subscribe: () => () => undefined,
        decide: (id: string, action: string) => {
          const ok = decideShell(id, action);
          if (ok) {
            for (const listener of shellResolved) {
              listener({
                request: { id, userId: "u1", agentId: "agent-a" },
                decision: action,
                via: "decide",
              });
            }
          }
          return ok;
        },
        listPending: () => [{ id: "hang-1", agentId: "agent-a", userId: "u1" }],
        subscribeResolved: (listener: (event: unknown) => void) => {
          shellResolved.add(listener);
          return () => shellResolved.delete(listener);
        },
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();

    relay.handleFrame({
      type: "rpc",
      id: "a1",
      method: "approve",
      params: { id: "appr-1", allow: true, scope: "once" },
    });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === "a1")).toBe(true);
    });
    expect(decideApproval).toHaveBeenCalledWith("appr-1", true, "once");
    expect(markTurnDirty).toHaveBeenCalledWith("u1", "agent-a", "prompt");
    expect(
      sent.some(
        (f) =>
          f.type === "event" &&
          f.event === REMOTE_HITL_RESOLVED_EVENT &&
          f.kind === "approval" &&
          f.id === "appr-1",
      ),
    ).toBe(true);

    relay.handleFrame({
      type: "rpc",
      id: "s1",
      method: "resolve_shell",
      params: { id: "hang-1", action: "kill" },
    });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === "s1")).toBe(true);
    });
    expect(decideShell).toHaveBeenCalledWith("hang-1", "kill");
    expect(markTurnDirty).toHaveBeenCalledWith("u1", "agent-a", "prompt");
  });

  it("Desktop HTTP-style broker.decide fans out hitl_resolved (sync symmetry)", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const markTurnDirty = vi.fn();
    const approvals = new ApprovalBroker();
    const relay = new RemoteConsoleRelay({
      userDataRoot: os.tmpdir(),
      userId: "u1",
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
        markTurnDirty,
      } as never,
      askUser: {
        subscribe: () => () => undefined,
        answer: () => false,
        listPending: () => [],
        subscribeResolved: () => () => undefined,
      } as never,
      approvals,
      shellHang: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
        subscribeResolved: () => () => undefined,
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();

    const pending = approvals.request({
      userId: "u1",
      agentId: "weather",
      toolCallId: "tc-1",
      toolName: "bash",
      args: { command: "pwd" },
    });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "event" && f.event === "hitl_wait")).toBe(true);
    });
    const wait = sent.find((f) => f.type === "event" && f.event === "hitl_wait");
    const approvalId = String((wait?.request as { id?: string } | undefined)?.id ?? "");
    expect(approvalId).toBeTruthy();

    // 模拟 Desktop POST /approvals/:id（不经 RPC）
    expect(approvals.decide(approvalId, true, "once")).toBe(true);
    await expect(pending).resolves.toBe(true);

    expect(
      sent.some(
        (f) =>
          f.type === "event" &&
          f.event === REMOTE_HITL_RESOLVED_EVENT &&
          f.kind === "approval" &&
          f.id === approvalId &&
          f.agent_id === "weather",
      ),
    ).toBe(true);
    expect(markTurnDirty).toHaveBeenCalledWith("u1", "weather", "prompt");
  });

  it("forwards ask_user / approval / shell_hang hitl_wait events", () => {
    const sent: Array<Record<string, unknown>> = [];
    let onAsk: ((req: unknown) => void) | undefined;
    let onApproval: ((req: unknown) => void) | undefined;
    let onShell: ((req: unknown) => void) | undefined;
    const relay = new RemoteConsoleRelay({
      userDataRoot: os.tmpdir(),
      userId: "u1",
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
      } as never,
      askUser: {
        subscribe: (fn: (req: unknown) => void) => {
          onAsk = fn;
          return () => undefined;
        },
        answer: () => false,
        listPending: () => [],
      } as never,
      approvals: {
        subscribe: (fn: (req: unknown) => void) => {
          onApproval = fn;
          return () => undefined;
        },
        decide: () => false,
        listPending: () => [],
      } as never,
      shellHang: {
        subscribe: (fn: (req: unknown) => void) => {
          onShell = fn;
          return () => undefined;
        },
        decide: () => false,
        listPending: () => [],
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();

    onAsk?.({
      id: "ask-1",
      userId: "u1",
      agentId: "personal-assistant",
      toolCallId: "tc",
      questions: [{ question: "q?" }],
    });
    onApproval?.({
      id: "appr-1",
      userId: "u1",
      agentId: "personal-assistant",
      toolName: "bash",
      toolCallId: "tc2",
      args: {},
    });
    onShell?.({
      id: "hang-1",
      userId: "u1",
      agentId: "personal-assistant",
      toolName: "bash",
      command: "sleep 99",
      elapsedMs: 12_000,
    });

    const kinds = sent
      .filter((f) => f.type === "event" && f.event === "hitl_wait")
      .map((f) => f.kind);
    expect(kinds).toEqual(["ask_user", "approval", "shell_hang"]);
  });

  it("list_pending_hitl returns open ask / approval / shell for Web refresh restore", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const relay = new RemoteConsoleRelay({
      userDataRoot: os.tmpdir(),
      userId: "u1",
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
      } as never,
      askUser: {
        subscribe: () => () => undefined,
        answer: () => false,
        listPending: () => [
          {
            id: "ask-1",
            userId: "u1",
            agentId: "agent-a",
            toolCallId: "tc",
            questions: [{ question: "q?", options: [{ title: "A" }], allowMultiple: false }],
          },
        ],
      } as never,
      approvals: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [
          {
            id: "appr-1",
            userId: "u1",
            agentId: "agent-a",
            toolName: "bash",
            toolCallId: "tc2",
            args: { command: "ls" },
          },
        ],
      } as never,
      shellHang: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [
          {
            id: "hang-1",
            userId: "u1",
            agentId: "agent-b",
            toolName: "bash",
            command: "sleep 9",
            elapsedMs: 9000,
          },
        ],
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();
    relay.handleFrame({ type: "rpc", id: "ph1", method: "list_pending_hitl", params: {} });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === "ph1")).toBe(true);
    });
    const result = sent.find((f) => f.type === "rpc_result" && f.id === "ph1") as {
      ok: boolean;
      result?: { items?: Array<{ kind: string; request: { id: string } }> };
    };
    expect(result.ok).toBe(true);
    expect(result.result?.items?.map((row) => row.kind)).toEqual([
      "ask_user",
      "approval",
      "shell_hang",
    ]);
    expect(result.result?.items?.[1]?.request.id).toBe("appr-1");
  });
});

describe("RemoteConsoleRelay clear_context", () => {
  it("aborts, clears personal context, and returns cleared", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-clear-"));
    const userId = "user-clear";
    ensurePersonalAssistant(root, userId);
    const sent: Array<Record<string, unknown>> = [];
    const aborted: string[] = [];
    const released: string[] = [];
    const clearedSession: string[] = [];
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
        abort: async (_uid: string, agentId: string) => {
          aborted.push(agentId);
        },
        release: (_uid: string, agentId: string) => {
          released.push(agentId);
        },
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false, listPending: () => [] } as never,
      approvals: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
        clearSessionAllow: (_uid: string, agentId: string) => {
          clearedSession.push(agentId);
        },
      } as never,
      shellHang: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();
    relay.handleFrame({
      type: "rpc",
      id: "cc1",
      method: "clear_context",
      params: { visit_id: "personal-assistant" },
    });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === "cc1")).toBe(true);
    });
    const result = sent.find((f) => f.type === "rpc_result" && f.id === "cc1") as {
      ok?: boolean;
      result?: { cleared?: boolean };
    };
    expect(result.ok).toBe(true);
    expect(result.result?.cleared).toBe(true);
    expect(aborted).toEqual(["personal-assistant"]);
    expect(released).toEqual(["personal-assistant"]);
    expect(clearedSession).toEqual(["personal-assistant"]);
  });
});

describe("RemoteConsoleRelay focus_visit / unread", () => {
  it("focus_visit clears unread and turn_complete bumps only non-focused agents", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-unread-"));
    const userId = "user-unread";
    ensurePersonalAssistant(root, userId);
    const agent = await createLocalAgent(root, userId, {
      name: "天气",
      role: "查天气",
      background: "b",
      rules: "c",
    });
    writeUiState(root, userId, { [agent.agentId]: 2 }, {}, {});
    const sent: Array<Record<string, unknown>> = [];
    let onProgress: ((event: { type: string; agentId: string }) => void) | undefined;
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: (_uid: string, fn: (event: { type: string; agentId: string }) => void) => {
          onProgress = fn;
          return () => undefined;
        },
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false, listPending: () => [] } as never,
      approvals: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      shellHang: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();

    relay.handleFrame({
      type: "rpc",
      id: "focus-pa",
      method: "focus_visit",
      params: { visit_id: "personal-assistant", kind: "personal" },
    });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === "focus-pa")).toBe(true);
    });

    // 聚焦私人助理时，天气回合结束应 +1 未读
    onProgress?.({ type: "done", agentId: agent.agentId });
    await vi.waitFor(() => {
      expect(readState(root, userId).unread[agent.agentId]).toBe(3);
    });

    // 切到天气并清未读
    relay.handleFrame({
      type: "rpc",
      id: "focus-weather",
      method: "focus_visit",
      params: { visit_id: agent.agentId, kind: "local" },
    });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === "focus-weather")).toBe(true);
    });
    expect(readState(root, userId).unread[agent.agentId]).toBeUndefined();

    // 聚焦天气时，天气自己回合结束不再 +1
    const before = { ...readState(root, userId).unread };
    onProgress?.({ type: "done", agentId: agent.agentId });
    await vi.waitFor(() => {
      expect(sent.filter((f) => f.type === "event" && f.event === "turn_complete").length).toBeGreaterThanOrEqual(2);
    });
    expect(readState(root, userId).unread).toEqual(before);
  });

  it("list_visits exposes hitl_kind for pending approval", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-hitl-kind-"));
    const userId = "user-hitl-kind";
    ensurePersonalAssistant(root, userId);
    const agent = await createLocalAgent(root, userId, {
      name: "账本",
      role: "记账",
      background: "b",
      rules: "c",
    });
    const sent: Array<Record<string, unknown>> = [];
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false, listPending: () => [] } as never,
      approvals: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [{ id: "appr-1", agentId: agent.agentId, userId }],
      } as never,
      shellHang: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();
    relay.handleFrame({ type: "rpc", id: "lv-hk", method: "list_visits", params: {} });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === "lv-hk")).toBe(true);
    });
    const result = sent.find((f) => f.type === "rpc_result" && f.id === "lv-hk") as {
      result?: { visits?: Array<{ visit_id: string; awaiting_hitl?: boolean; hitl_kind?: string }> };
    };
    const row = (result.result?.visits ?? []).find((v) => v.visit_id === agent.agentId);
    expect(row?.awaiting_hitl).toBe(true);
    expect(row?.hitl_kind).toBe("approval");
  });
});

describe("RemoteConsoleRelay visit_list_delta", () => {
  it("emits visit_list_delta after turn_complete", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-delta-"));
    const userId = "user-delta";
    ensurePersonalAssistant(root, userId);
    const sent: Array<Record<string, unknown>> = [];
    let onProgress: ((event: { type: string; agentId: string }) => void) | undefined;
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: (_uid: string, fn: (event: { type: string; agentId: string }) => void) => {
          onProgress = fn;
          return () => undefined;
        },
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false, listPending: () => [] } as never,
      approvals: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      shellHang: {
        subscribe: () => () => undefined,
        decide: () => false,
        listPending: () => [],
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();
    onProgress?.({ type: "done", agentId: "personal-assistant" });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "event" && f.event === "visit_list_delta")).toBe(true);
    });
    const delta = sent.find((f) => f.type === "event" && f.event === "visit_list_delta") as {
      visits?: Array<{ visit_id: string; status?: string }>;
    };
    expect(Array.isArray(delta.visits)).toBe(true);
    expect(delta.visits?.some((v) => v.visit_id === "personal-assistant")).toBe(true);
  });
});

describe("RemoteConsoleRelay session model", () => {
  function seedProvider(root: string): void {
    upsertProviderConnection(root, {
      templateId: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      customModelId: "model-a",
    });
    upsertProviderConnection(root, {
      templateId: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      customModelId: "model-b",
    });
    setModelEnabled(root, { templateId: "ollama", modelId: "model-a" }, true);
    setModelEnabled(root, { templateId: "ollama", modelId: "model-b" }, true);
  }

  async function rpc(
    relay: RemoteConsoleRelay,
    sent: Array<Record<string, unknown>>,
    id: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    relay.handleFrame({ type: "rpc", id, method, params });
    await vi.waitFor(() => {
      expect(sent.some((f) => f.type === "rpc_result" && f.id === id)).toBe(true);
    });
    return sent.find((f) => f.type === "rpc_result" && f.id === id) as Record<string, unknown>;
  }

  it("get_session_model lists enabled models for personal assistant", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-model-"));
    const userId = "user-a";
    seedProvider(root);
    ensurePersonalAssistant(root, userId);

    const sent: Array<Record<string, unknown>> = [];
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
        invalidate: () => undefined,
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false } as never,
      approvals: { subscribe: () => () => undefined, decide: () => false } as never,
      shellHang: { subscribe: () => () => undefined } as never,
      presence: stubPresence(sent),
    });
    relay.start();

    const result = await rpc(relay, sent, "gm1", "get_session_model", {
      agent_id: "personal-assistant",
      lang: "zh",
    });
    expect(result.ok).toBe(true);
    const body = result.result as {
      models?: Array<{ model_id?: string }>;
      configured?: boolean;
    };
    expect(body.configured).toBe(true);
    expect((body.models ?? []).map((m) => m.model_id).sort()).toEqual(["model-a", "model-b"]);
  });

  it("set_session_model writes sidecar and rejects unknown models", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-model-set-"));
    const userId = "user-a";
    seedProvider(root);
    ensurePersonalAssistant(root, userId);

    const sent: Array<Record<string, unknown>> = [];
    const invalidated: string[] = [];
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
        invalidate: (_uid: string, agentId: string) => {
          invalidated.push(agentId);
        },
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false } as never,
      approvals: { subscribe: () => () => undefined, decide: () => false } as never,
      shellHang: { subscribe: () => () => undefined } as never,
      presence: stubPresence(sent),
    });
    relay.start();

    const ok = await rpc(relay, sent, "sm1", "set_session_model", {
      agent_id: "personal-assistant",
      template_id: "ollama",
      model_id: "model-b",
      lang: "zh",
    });
    expect(ok.ok).toBe(true);
    const body = ok.result as { current?: { model_id?: string } };
    expect(body.current?.model_id).toBe("model-b");
    expect(invalidated).toContain("personal-assistant");

    const bad = await rpc(relay, sent, "sm2", "set_session_model", {
      agent_id: "personal-assistant",
      template_id: "ollama",
      model_id: "not-enabled",
    });
    expect(bad.ok).toBe(false);
    expect(String(bad.error ?? "")).toMatch(/启用|模型|model/i);
  });

  it("group get/set supports unified mode, mode switch, and member 1:1 model", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-remote-group-model-"));
    const userId = "user-g";
    seedProvider(root);
    ensurePersonalAssistant(root, userId);
    const agent = await createLocalAgent(root, userId, {
      name: "天气员",
      role: "查天气",
      background: "b",
      rules: "c",
    });
    const room: {
      id: string;
      title: string;
      members: Array<{ agentId: string; name: string }>;
      modelMode: "unified" | "perAgent";
      model: { templateId: string; modelId: string } | null;
      holderSpeaking: boolean;
      phase: string;
      holderId: string;
      defaultHolderId: string;
      lines: unknown[];
    } = {
      id: "grp-model",
      title: "小队",
      members: [{ agentId: agent.agentId, name: agent.name }],
      modelMode: "unified",
      model: null,
      holderSpeaking: false,
      phase: "idle",
      holderId: agent.agentId,
      defaultHolderId: agent.agentId,
      lines: [],
    };

    const sent: Array<Record<string, unknown>> = [];
    const relay = new RemoteConsoleRelay({
      userDataRoot: root,
      userId,
      chats: {
        busy: () => false,
        subscribeTurnProgress: () => () => undefined,
        invalidate: () => undefined,
      } as never,
      askUser: { subscribe: () => () => undefined, answer: () => false } as never,
      approvals: { subscribe: () => () => undefined, decide: () => false } as never,
      shellHang: { subscribe: () => () => undefined } as never,
      groupTurns: {
        list: () => [room],
        get: () => room,
        setModel: (_uid: string, _gid: string, ref: { templateId: string; modelId: string }) => {
          room.model = { templateId: ref.templateId, modelId: ref.modelId };
          return room;
        },
        setModelMode: (_uid: string, _gid: string, mode: "unified" | "perAgent") => {
          room.modelMode = mode;
          return room;
        },
      } as never,
      presence: stubPresence(sent),
    });
    relay.start();

    const setRoom = await rpc(relay, sent, "gsm1", "set_session_model", {
      agent_id: "grp-model",
      kind: "group",
      template_id: "ollama",
      model_id: "model-a",
    });
    expect(setRoom.ok).toBe(true);
    expect((setRoom.result as { current?: { model_id?: string } }).current?.model_id).toBe("model-a");
    expect((setRoom.result as { model_mode?: string }).model_mode).toBe("unified");
    expect(Array.isArray((setRoom.result as { members?: unknown[] }).members)).toBe(true);

    const toPer = await rpc(relay, sent, "gsm2", "set_group_model_mode", {
      agent_id: "grp-model",
      kind: "group",
      mode: "per_agent",
    });
    expect(toPer.ok).toBe(true);
    expect((toPer.result as { model_mode?: string }).model_mode).toBe("per_agent");
    expect(room.modelMode).toBe("perAgent");
    // 切单配不改房间统一模型
    expect(room.model?.modelId).toBe("model-a");

    const setMember = await rpc(relay, sent, "gsm3", "set_session_model", {
      agent_id: "grp-model",
      kind: "group",
      member_agent_id: agent.agentId,
      template_id: "ollama",
      model_id: "model-b",
    });
    expect(setMember.ok).toBe(true);
    expect(room.model?.modelId).toBe("model-a");
    const members = (setMember.result as {
      members?: Array<{ agent_id?: string; current?: { model_id?: string } }>;
    }).members;
    expect(members?.find((m) => m.agent_id === agent.agentId)?.current?.model_id).toBe("model-b");

    // 改模型后扇出 session_model_changed，供对端立刻重拉
    expect(
      sent.some(
        (f) =>
          f.type === "event" &&
          f.event === "session_model_changed" &&
          f.visit_id === "grp-model",
      ),
    ).toBe(true);
    relay.stop();
  });
});
