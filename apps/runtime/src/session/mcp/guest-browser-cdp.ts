/**
 * 读取 Desktop guest-browser 控制面状态，并在需要时 POST /ensure。
 * 状态文件由 Electron guest-browser/host 写入 `<userDataRoot>/runtime/agentup-browser-guest.json`。
 */
import fs from "node:fs";
import path from "node:path";

export const GUEST_BROWSER_STATE_FILE = "agentup-browser-guest.json";

export type GuestBrowserState = {
  controlPort?: number;
  cdpEndpoint?: string;
  agentTabId?: string;
  updatedAt?: number;
};

export type GuestBrowserCdpHost = {
  readFileSync: (filePath: string, encoding: "utf8") => string;
  existsSync: (filePath: string) => boolean;
  fetch?: typeof fetch;
};

const DEFAULT_HOST: GuestBrowserCdpHost = {
  readFileSync: (filePath, encoding) => fs.readFileSync(filePath, encoding),
  existsSync: (filePath) => fs.existsSync(filePath),
  fetch: globalThis.fetch,
};

export function guestBrowserStatePath(userDataRoot: string): string {
  return path.join(userDataRoot, "runtime", GUEST_BROWSER_STATE_FILE);
}

export function readGuestBrowserState(
  userDataRoot: string,
  host: GuestBrowserCdpHost = DEFAULT_HOST,
): GuestBrowserState | null {
  const filePath = guestBrowserStatePath(userDataRoot);
  if (!host.existsSync(filePath)) return null;
  try {
    const raw = host.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as GuestBrowserState;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** 探活 CDP HTTP；Desktop 崩溃后状态文件常残留死端口，不能直接信。 */
export async function probeGuestCdpEndpoint(
  endpoint: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<boolean> {
  if (!endpoint.startsWith("http://127.0.0.1")) return false;
  if (typeof fetchImpl !== "function") return false;
  try {
    const response = await fetchImpl(`${endpoint.replace(/\/$/, "")}/json/version`, {
      signal: AbortSignal.timeout(800),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * 确保 Desktop Agent Tab + CDP：优先 POST /ensure；回落文件也必须探活成功。
 * 返回可用的 http://127.0.0.1:PORT CDP 入口，失败则 null。
 */
export async function ensureGuestBrowserCdpEndpoint(
  userDataRoot: string,
  host: GuestBrowserCdpHost = DEFAULT_HOST,
): Promise<string | null> {
  const state = readGuestBrowserState(userDataRoot, host);
  const port = typeof state?.controlPort === "number" ? state.controlPort : 0;
  const fetchImpl = host.fetch ?? globalThis.fetch;
  if (port > 0 && typeof fetchImpl === "function") {
    try {
      const response = await fetchImpl(`http://127.0.0.1:${port}/ensure`, {
        method: "POST",
      });
      if (response.ok) {
        const body = (await response.json()) as { cdpEndpoint?: string };
        if (
          typeof body.cdpEndpoint === "string" &&
          body.cdpEndpoint.startsWith("http://127.0.0.1") &&
          (await probeGuestCdpEndpoint(body.cdpEndpoint, fetchImpl))
        ) {
          return body.cdpEndpoint;
        }
      }
    } catch {
      // Desktop 未起控制面时回落读文件（仍须探活）
    }
  }
  const endpoint = state?.cdpEndpoint;
  if (
    typeof endpoint === "string" &&
    endpoint.startsWith("http://127.0.0.1") &&
    (await probeGuestCdpEndpoint(endpoint, fetchImpl))
  ) {
    return endpoint;
  }
  return null;
}

/**
 * 宿主导航：POST /ensure 后再 POST /navigate，避开 Playwright page.goto 的 Frame detached。
 */
export async function navigateGuestBrowser(
  userDataRoot: string,
  targetUrl: string,
  host: GuestBrowserCdpHost = DEFAULT_HOST,
): Promise<{ ok: true; url: string; cdpEndpoint: string } | { ok: false; error: string }> {
  const state = readGuestBrowserState(userDataRoot, host);
  const port = typeof state?.controlPort === "number" ? state.controlPort : 0;
  const fetchImpl = host.fetch ?? globalThis.fetch;
  if (!(port > 0) || typeof fetchImpl !== "function") {
    return { ok: false, error: "Desktop guest browser control unavailable" };
  }
  try {
    const ensure = await fetchImpl(`http://127.0.0.1:${port}/ensure`, { method: "POST" });
    if (!ensure.ok) {
      return { ok: false, error: `guest /ensure failed: HTTP ${ensure.status}` };
    }
    const ensureBody = (await ensure.json()) as { cdpEndpoint?: string };
    const response = await fetchImpl(`http://127.0.0.1:${port}/navigate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: targetUrl }),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      return { ok: false, error: `guest /navigate failed: HTTP ${response.status} ${text}` };
    }
    const body = (await response.json()) as { url?: string; cdpEndpoint?: string };
    const cdpEndpoint =
      (typeof body.cdpEndpoint === "string" && body.cdpEndpoint) ||
      (typeof ensureBody.cdpEndpoint === "string" && ensureBody.cdpEndpoint) ||
      "";
    return {
      ok: true,
      url: typeof body.url === "string" ? body.url : targetUrl,
      cdpEndpoint,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
