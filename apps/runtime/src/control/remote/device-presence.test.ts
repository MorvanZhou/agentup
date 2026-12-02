import { describe, expect, it, vi } from "vitest";

import { DevicePresence, defaultGatewayWsUrl } from "./device-presence.js";

describe("defaultGatewayWsUrl", () => {
  it("maps control-plane 8787 to gateway 8791 /ws/desktop", () => {
    expect(defaultGatewayWsUrl("http://127.0.0.1:8787")).toBe(
      "ws://127.0.0.1:8791/ws/desktop",
    );
  });

  it("maps public https control-plane to Caddy /device-gateway path", () => {
    expect(defaultGatewayWsUrl("https://api.agentup.me")).toBe(
      "wss://api.agentup.me/device-gateway/ws/desktop",
    );
  });

  it("uses explicit override", () => {
    expect(defaultGatewayWsUrl("http://127.0.0.1:8787", "wss://api.example/ws/desktop")).toBe(
      "wss://api.example/ws/desktop",
    );
  });
});

type Listener = (ev?: { data?: string }) => void;

class MockSocket {
  static instances: MockSocket[] = [];
  readyState = 0;
  listeners = new Map<string, Listener[]>();

  constructor(public url: string) {
    MockSocket.instances.push(this);
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  send(): void {}

  close(): void {
    this.readyState = 3;
    this.emit("close");
  }

  emit(type: string, ev?: { data?: string }): void {
    if (type === "open") this.readyState = 1;
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }
}

describe("DevicePresence reconnect", () => {
  it("re-opens socket after unexpected close", async () => {
    MockSocket.instances = [];
    const statuses: string[] = [];
    let registerCount = 0;
    const timers: Array<{ fn: () => void; ms: number }> = [];

    const fetchImpl = vi.fn(async () => {
      registerCount += 1;
      return new Response(
        JSON.stringify({
          device_id: "dev1",
          device_token: `tok-${registerCount}`,
          display_name: "Mac",
          allow_remote: true,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const presence = new DevicePresence({
      backendUrl: "http://127.0.0.1:8787",
      gatewayWsUrl: "ws://127.0.0.1:8791/ws/desktop",
      displayName: "Mac",
      platform: "darwin",
      fetchImpl,
      webSocket: MockSocket as unknown as typeof WebSocket,
      reconnectMinMs: 10,
      reconnectMaxMs: 10,
      schedule: (fn, ms) => {
        timers.push({ fn, ms });
        return timers.length;
      },
      clearSchedule: () => undefined,
      onStatus: (s) => statuses.push(s.state + (s.detail ? `:${s.detail}` : "")),
    });

    const started = presence.start("account-token");
    await vi.waitFor(() => expect(MockSocket.instances.length).toBe(1));
    MockSocket.instances[0]!.emit("open");
    await started;
    expect(presence.getStatus().state).toBe("online");
    expect(registerCount).toBe(1);

    // 模拟 Caddy reload / 网络断开
    MockSocket.instances[0]!.emit("close");
    expect(presence.getStatus().state).toBe("connecting");
    expect(presence.getStatus().detail).toBe("reconnecting");
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBe(10);

    timers[0]!.fn();
    await vi.waitFor(() => expect(MockSocket.instances.length).toBe(2));
    MockSocket.instances[1]!.emit("open");
    await vi.waitFor(() => expect(presence.getStatus().state).toBe("online"));
    expect(registerCount).toBe(2);
    expect(statuses.some((s) => s.includes("reconnecting"))).toBe(true);
  });

  it("stop cancels pending reconnect", async () => {
    MockSocket.instances = [];
    const timers: Array<{ fn: () => void; cleared?: boolean }> = [];
    let handleSeq = 0;

    const fetchImpl = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          device_id: "dev2",
          device_token: "tok",
          display_name: "Mac",
          allow_remote: true,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const presence = new DevicePresence({
      backendUrl: "http://127.0.0.1:8787",
      gatewayWsUrl: "ws://127.0.0.1:8791/ws/desktop",
      displayName: "Mac",
      platform: "darwin",
      fetchImpl,
      webSocket: MockSocket as unknown as typeof WebSocket,
      reconnectMinMs: 1000,
      schedule: (fn) => {
        const id = ++handleSeq;
        timers.push({ fn });
        return id;
      },
      clearSchedule: () => {
        const last = timers[timers.length - 1];
        if (last) last.cleared = true;
      },
    });

    const started = presence.start("account-token");
    await vi.waitFor(() => expect(MockSocket.instances.length).toBe(1));
    MockSocket.instances[0]!.emit("open");
    await started;

    MockSocket.instances[0]!.emit("close");
    expect(timers).toHaveLength(1);

    presence.stop();
    expect(timers[0]!.cleared).toBe(true);
    expect(presence.getStatus().state).toBe("offline");
    // 即使误触发定时器也不应再连
    const before = MockSocket.instances.length;
    timers[0]!.fn();
    await Promise.resolve();
    expect(MockSocket.instances.length).toBe(before);
  });
});
