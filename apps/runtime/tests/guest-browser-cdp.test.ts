import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  ensureGuestBrowserCdpEndpoint,
  guestBrowserStatePath,
  navigateGuestBrowser,
  probeGuestCdpEndpoint,
  readGuestBrowserState,
} from "../src/session/mcp/guest-browser-cdp.js";

function mockFetch(handlers: Record<string, () => Response>): typeof fetch {
  return async (input) => {
    const url = String(input);
    for (const [needle, handler] of Object.entries(handlers)) {
      if (url.includes(needle)) return handler();
    }
    return new Response("missing", { status: 404 });
  };
}

describe("guest-browser-cdp", () => {
  it("reads state file but rejects dead cdp endpoint without probe pass", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-guest-cdp-"));
    fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
    fs.writeFileSync(
      guestBrowserStatePath(root),
      JSON.stringify({ cdpEndpoint: "http://127.0.0.1:9123", controlPort: 0 }),
      "utf8",
    );
    expect(readGuestBrowserState(root)?.cdpEndpoint).toBe("http://127.0.0.1:9123");
    await expect(
      ensureGuestBrowserCdpEndpoint(root, {
        readFileSync: (p, enc) => fs.readFileSync(p, enc),
        existsSync: (p) => fs.existsSync(p),
        fetch: mockFetch({
          "/json/version": () => new Response("no", { status: 500 }),
        }),
      }),
    ).resolves.toBeNull();
  });

  it("POSTs /ensure when controlPort is set and probes CDP", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-guest-cdp-"));
    fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
    fs.writeFileSync(
      guestBrowserStatePath(root),
      JSON.stringify({ cdpEndpoint: "http://127.0.0.1:1", controlPort: 55555 }),
      "utf8",
    );
    const endpoint = await ensureGuestBrowserCdpEndpoint(root, {
      readFileSync: (p, enc) => fs.readFileSync(p, enc),
      existsSync: (p) => fs.existsSync(p),
      fetch: mockFetch({
        "/ensure": () =>
          new Response(JSON.stringify({ cdpEndpoint: "http://127.0.0.1:9999" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        "/json/version": () => new Response("{}", { status: 200 }),
      }),
    });
    expect(endpoint).toBe("http://127.0.0.1:9999");
  });

  it("probeGuestCdpEndpoint requires 127.0.0.1 and ok response", async () => {
    await expect(probeGuestCdpEndpoint("http://example.com:9")).resolves.toBe(false);
    await expect(
      probeGuestCdpEndpoint(
        "http://127.0.0.1:9",
        mockFetch({ "/json/version": () => new Response("{}", { status: 200 }) }),
      ),
    ).resolves.toBe(true);
  });

  it("navigateGuestBrowser posts /ensure then /navigate", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-guest-nav-"));
    fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
    fs.writeFileSync(
      guestBrowserStatePath(root),
      JSON.stringify({ controlPort: 55555, cdpEndpoint: "http://127.0.0.1:9999" }),
      "utf8",
    );
    const calls: string[] = [];
    const result = await navigateGuestBrowser(root, "https://example.com", {
      readFileSync: (p, enc) => fs.readFileSync(p, enc),
      existsSync: (p) => fs.existsSync(p),
      fetch: async (input, init) => {
        const url = String(input);
        calls.push(`${init?.method || "GET"} ${url}`);
        if (url.includes("/ensure")) {
          return new Response(JSON.stringify({ cdpEndpoint: "http://127.0.0.1:9999" }), {
            status: 200,
          });
        }
        if (url.includes("/navigate")) {
          return new Response(
            JSON.stringify({ ok: true, url: "https://example.com/", cdpEndpoint: "http://127.0.0.1:9999" }),
            { status: 200 },
          );
        }
        return new Response("no", { status: 404 });
      },
    });
    expect(result).toEqual({
      ok: true,
      url: "https://example.com/",
      cdpEndpoint: "http://127.0.0.1:9999",
    });
    expect(calls[0]).toContain("/ensure");
    expect(calls[1]).toContain("/navigate");
  });
});
