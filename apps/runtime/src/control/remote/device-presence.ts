/**
 * 本机 → Device Gateway outbound WebSocket（presence + 控制台中继）。
 * 电脑主动连云；Gateway 校验 device token 后记 online，并转发 event / rpc。
 * 非主动 stop 时指数退避自动重连（Caddy reload / 网络闪断）。
 */

import { registerRemoteDevice } from "./api.js";

export type DevicePresenceStatus = {
  state: "idle" | "connecting" | "online" | "offline" | "error";
  deviceId?: string;
  detail?: string;
};

export type DevicePresenceOptions = {
  backendUrl: string;
  /** 派生：默认把控制面 :8787 换成 :8791，或显式 AGENTUP_DEVICE_GATEWAY_WS_URL */
  gatewayWsUrl: string;
  displayName: string;
  platform: string;
  fetchImpl?: typeof fetch;
  webSocket?: typeof WebSocket;
  onStatus?: (status: DevicePresenceStatus) => void;
  /** Gateway → 本机：rpc / presence 等帧 */
  onMessage?: (frame: Record<string, unknown>) => void;
  /** 测试可注入；默认 setTimeout / clearTimeout */
  schedule?: (fn: () => void, ms: number) => unknown;
  clearSchedule?: (handle: unknown) => void;
  /** 重连首延迟（ms），默认 1s */
  reconnectMinMs?: number;
  /** 重连上限（ms），默认 30s */
  reconnectMaxMs?: number;
};

const DEFAULT_RECONNECT_MIN_MS = 1_000;
const DEFAULT_RECONNECT_MAX_MS = 30_000;

export class DevicePresence {
  private readonly opts: DevicePresenceOptions;
  private ws: WebSocket | null = null;
  private deviceId: string | undefined;
  private deviceToken: string | undefined;
  private stopping = false;
  private status: DevicePresenceStatus = { state: "idle" };
  private accountToken: string | undefined;
  private reconnectAttempt = 0;
  private reconnectTimer: unknown = null;
  private connectGeneration = 0;

  constructor(opts: DevicePresenceOptions) {
    this.opts = opts;
  }

  getStatus(): DevicePresenceStatus {
    return this.status;
  }

  getAccountToken(): string | undefined {
    return this.accountToken;
  }

  /** 向 Gateway 推事件（turn_complete / hitl_wait）或 rpc_result */
  send(frame: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  async start(accountToken: string, existingDeviceId?: string): Promise<DevicePresenceStatus> {
    this.stopping = false;
    this.clearReconnectTimer();
    this.reconnectAttempt = 0;
    this.accountToken = accountToken;
    this.setStatus({ state: "connecting", deviceId: existingDeviceId });
    await this.registerAndOpen(existingDeviceId);
    return this.status;
  }

  stop(): void {
    this.stopping = true;
    this.clearReconnectTimer();
    this.connectGeneration += 1;
    this.ws?.close();
    this.ws = null;
    this.accountToken = undefined;
    this.deviceToken = undefined;
    this.setStatus({ state: "offline", deviceId: this.deviceId });
  }

  private async registerAndOpen(existingDeviceId?: string): Promise<void> {
    const accountToken = this.accountToken;
    if (!accountToken) throw new Error("not started");
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const deviceHint = existingDeviceId?.trim() || this.deviceId;
    const creds = await registerRemoteDevice(
      this.opts.backendUrl,
      accountToken,
      {
        display_name: this.opts.displayName,
        platform: this.opts.platform,
        allow_remote: true,
        ...(deviceHint ? { device_id: deviceHint } : {}),
      },
      fetchImpl,
    );
    this.deviceId = creds.device_id;
    this.deviceToken = creds.device_token;
    await this.openSocket(creds.device_id, creds.device_token);
  }

  private openSocket(deviceId: string, deviceToken: string): Promise<void> {
    const WS = this.opts.webSocket ?? WebSocket;
    const url = new URL(this.opts.gatewayWsUrl);
    url.searchParams.set("device_id", deviceId);
    url.searchParams.set("device_token", deviceToken);
    const generation = ++this.connectGeneration;
    return new Promise((resolve, reject) => {
      let opened = false;
      let settled = false;
      const fail = (detail: string) => {
        if (settled) return;
        settled = true;
        this.setStatus({ state: "error", deviceId, detail });
        reject(new Error(`device gateway ${detail}`));
      };
      const ws = new WS(url.toString());
      this.ws = ws;
      ws.addEventListener("open", () => {
        if (generation !== this.connectGeneration || this.stopping) return;
        opened = true;
        settled = true;
        this.reconnectAttempt = 0;
        this.setStatus({ state: "online", deviceId });
        resolve();
      });
      ws.addEventListener("message", (ev) => {
        if (generation !== this.connectGeneration) return;
        try {
          const raw = socketDataToString(ev.data);
          if (!raw) return;
          const frame = JSON.parse(raw) as Record<string, unknown>;
          this.opts.onMessage?.(frame);
        } catch {
          /* 忽略非 JSON */
        }
      });
      ws.addEventListener("error", () => {
        if (generation !== this.connectGeneration) return;
        if (!opened) fail("websocket error");
      });
      ws.addEventListener("close", () => {
        if (generation !== this.connectGeneration) return;
        if (this.ws === ws) this.ws = null;
        if (this.stopping) {
          if (!opened) fail("websocket closed");
          return;
        }
        if (!opened) {
          fail("websocket closed");
          return;
        }
        // 曾经 online：非主动 stop → 退避重连
        this.setStatus({
          state: "connecting",
          deviceId,
          detail: "reconnecting",
        });
        this.scheduleReconnect();
      });
    });
  }

  private scheduleReconnect(): void {
    if (this.stopping || this.reconnectTimer != null) return;
    const minMs = this.opts.reconnectMinMs ?? DEFAULT_RECONNECT_MIN_MS;
    const maxMs = this.opts.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
    const delay = Math.min(maxMs, minMs * 2 ** this.reconnectAttempt);
    this.reconnectAttempt += 1;
    const schedule = this.opts.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.reconnectTimer = schedule(() => {
      this.reconnectTimer = null;
      void this.runReconnect();
    }, delay);
  }

  private async runReconnect(): Promise<void> {
    if (this.stopping || !this.accountToken) return;
    this.setStatus({
      state: "connecting",
      deviceId: this.deviceId,
      detail: "reconnecting",
    });
    try {
      // 重新 register：轮换 token，避免旧票失效后死循环
      await this.registerAndOpen(this.deviceId);
    } catch {
      if (this.stopping) return;
      this.setStatus({
        state: "connecting",
        deviceId: this.deviceId,
        detail: "reconnecting",
      });
      this.scheduleReconnect();
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer == null) return;
    const clear = this.opts.clearSchedule ?? ((h) => clearTimeout(h as NodeJS.Timeout));
    clear(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private setStatus(next: DevicePresenceStatus): void {
    this.status = next;
    this.opts.onStatus?.(next);
  }
}

/** Node / 浏览器 WebSocket 文本帧统一成 string */
function socketDataToString(data: unknown): string {
  if (typeof data === "string") return data;
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }
  if (data instanceof ArrayBuffer) {
    return new TextDecoder().decode(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new TextDecoder().decode(data);
  }
  return "";
}

/**
 * 默认 Gateway WS。
 * - 本机控制面 :8787 → ws://同 host:8791/ws/desktop
 * - 公网 https 控制面（无端口）→ wss://同 host/device-gateway/ws/desktop（经 Caddy，勿直连 8791）
 */
export function defaultGatewayWsUrl(backendUrl: string, override = ""): string {
  const trimmed = override.trim();
  if (trimmed) return trimmed.replace(/\/$/, "");
  try {
    const u = new URL(backendUrl);
    const proto = u.protocol === "https:" ? "wss:" : "ws:";
    u.protocol = proto;
    u.search = "";
    u.hash = "";
    // 公网：TLS 在 Caddy，路径前缀 /device-gateway；8791 只听 127.0.0.1
    if ((u.protocol === "wss:" || proto === "wss:") && (u.port === "" || u.port === "443")) {
      u.port = "";
      u.pathname = "/device-gateway/ws/desktop";
      return u.toString();
    }
    if (u.port === "8787" || u.port === "") {
      u.port = "8791";
    }
    u.pathname = "/ws/desktop";
    return u.toString();
  } catch {
    return "ws://127.0.0.1:8791/ws/desktop";
  }
}
