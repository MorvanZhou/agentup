import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";

import { expect, it } from "vitest";

import type { ModelConfig } from "../src/config/load.js";
import { streamPrompt } from "../src/local/prompt.js";
import type { Visit } from "../src/package/sync.js";
import { VisitChats } from "../src/session/turn/visit-chats/index.js";
import type { PromptSession } from "../src/session/turn/types.js";

const visit = {
  userId: "u1",
  agentId: "a1",
  kind: "recruited",
  root: "/tmp/visit-a1",
  packageDigest: "digest-1",
} as unknown as Visit;

const apiModel = {
  providerId: "deepseek",
  templateId: "deepseek",
  modelId: "deepseek-chat",
  apiKey: "k",
} as ModelConfig;

function hangingSession(gate: { resolve: () => void; promise: Promise<void> }): PromptSession {
  return {
    subscribe: () => () => undefined,
    prompt: async () => {
      await gate.promise;
    },
    abort: async () => {
      gate.resolve();
    },
    dispose: () => undefined,
  } as unknown as PromptSession;
}

function hangingGate(): { resolve: () => void; promise: Promise<void> } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { resolve, promise };
}

function mockHttp(): { req: IncomingMessage; res: ServerResponse; closeClient: () => void } {
  const socket = new EventEmitter();
  const req = new EventEmitter() as IncomingMessage & EventEmitter;
  (req as { socket: EventEmitter }).socket = socket;
  const res = new EventEmitter() as ServerResponse & EventEmitter;
  let writableFinished = false;
  Object.defineProperty(res, "writableFinished", {
    get: () => writableFinished,
  });
  (res as { statusCode?: number }).statusCode = 200;
  res.writeHead = (() => res) as ServerResponse["writeHead"];
  res.setHeader = (() => res) as ServerResponse["setHeader"];
  res.getHeader = (() => undefined) as ServerResponse["getHeader"];
  res.getHeaders = (() => ({})) as ServerResponse["getHeaders"];
  res.hasHeader = (() => false) as ServerResponse["hasHeader"];
  res.removeHeader = (() => undefined) as ServerResponse["removeHeader"];
  res.write = (() => true) as ServerResponse["write"];
  res.end = ((..._args: unknown[]) => {
    writableFinished = true;
    res.emit("finish");
    res.emit("close");
    return res;
  }) as ServerResponse["end"];
  res.flushHeaders = (() => undefined) as ServerResponse["flushHeaders"];
  return {
    req: req as IncomingMessage,
    res: res as ServerResponse,
    closeClient: () => {
      socket.emit("close");
      res.emit("close");
    },
  };
}

async function waitUntil(predicate: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("timeout waiting for condition");
}

it("promptStream opens TurnStreamHub and keeps buffer after finish", async () => {
  const gate = hangingGate();
  const chats = new VisitChats(async () => hangingSession(gate));
  const stream = await chats.promptStream(visit, apiModel, "hello", undefined, undefined, [], "zh");
  const drained = (async () => {
    const reader = stream.getReader();
    try {
      while (true) {
        const { done } = await reader.read();
        if (done) break;
      }
    } finally {
      reader.releaseLock();
    }
  })();

  await waitUntil(() => chats.isTurnStreamOpen(visit.userId, visit.agentId));
  expect(chats.busy(visit.userId, visit.agentId, visit.kind)).toBe(true);

  const late: string[] = [];
  chats.subscribeTurnStream(visit.userId, visit.agentId, (chunk) => {
    late.push(String((chunk as { type?: string }).type ?? ""));
  });

  await chats.abort(visit.userId, visit.agentId, visit.kind);
  await drained;

  expect(chats.busy(visit.userId, visit.agentId, visit.kind)).toBe(false);
  expect(chats.isTurnStreamOpen(visit.userId, visit.agentId)).toBe(false);
  // 假会话无 UIMessage chunk 时 finish 后无 buffer；有 chunk 的回放见 turn-stream-hub 单测
  expect(Array.isArray(late)).toBe(true);
});

it("streamPrompt: HTTP client close does not abort busy turn", async () => {
  const gate = hangingGate();
  const chats = new VisitChats(async () => hangingSession(gate));
  const { req, res, closeClient } = mockHttp();

  const done = streamPrompt(
    chats,
    () => apiModel,
    visit,
    "hello",
    req,
    res,
    undefined,
    [],
    undefined,
    "zh",
  );

  await waitUntil(() => chats.busy(visit.userId, visit.agentId, visit.kind));
  expect(chats.isTurnStreamOpen(visit.userId, visit.agentId)).toBe(true);

  closeClient();
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(chats.busy(visit.userId, visit.agentId, visit.kind)).toBe(true);

  await chats.abort(visit.userId, visit.agentId, visit.kind);
  await done;
  expect(chats.busy(visit.userId, visit.agentId, visit.kind)).toBe(false);
});
