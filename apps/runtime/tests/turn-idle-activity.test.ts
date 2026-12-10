import { afterEach, expect, it } from "vitest";

import {
  notifyTurnIdleActivity,
  registerTurnIdleBump,
  resetTurnIdleActivityForTests,
  turnIdleKey,
} from "../src/session/turn/turn-idle-activity.js";
import { runExternalTurn } from "../src/session/turn/external-turn.js";

afterEach(() => {
  resetTurnIdleActivityForTests();
});

it("registerTurnIdleBump 可被 notify 续命", () => {
  const key = turnIdleKey("u1", "a1");
  let bumps = 0;
  const unregister = registerTurnIdleBump(key, () => {
    bumps += 1;
  });
  notifyTurnIdleActivity(key);
  notifyTurnIdleActivity(key);
  expect(bumps).toBe(2);
  unregister();
  notifyTurnIdleActivity(key);
  expect(bumps).toBe(2);
});

it("子活动 bump 后不会在静默窗内误报空闲超时", async () => {
  const key = turnIdleKey("u-idle", "agent-idle");
  const chunks: unknown[] = [];
  const outcome = await runExternalTurn({
    source: (async function* () {
      yield {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "先" },
        },
      };
      // 模拟 sync 委托：长时间无 SDK 消息，但每 40ms 子活动续命
      const pump = setInterval(() => notifyTurnIdleActivity(key), 40);
      try {
        await new Promise((resolve) => setTimeout(resolve, 160));
      } finally {
        clearInterval(pump);
      }
      yield {
        type: "result",
        subtype: "success",
        result: "好了",
      };
    })(),
    timeoutMs: 80,
    firstEventTimeoutMs: 1_000,
    idleActivityKey: key,
    write: (batch) => chunks.push(...batch),
    errorPolicy: "prompt",
    locale: "zh",
  });

  expect(outcome.aborted).toBe(false);
  const blob = JSON.stringify(chunks);
  expect(blob).not.toMatch(/超时|无结果|没有给出结果/);
  expect(blob).toMatch(/好了|先/);
});
