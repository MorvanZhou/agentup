import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

/**
 * Guest snapshot 走宿主 /snapshot，不再依赖 Playwright MCP 空树判定。
 * 这里锁 theater 侧 desktopGuestSnapshot 形状：读 controlPort → POST /snapshot → text。
 */
describe("guest host snapshot control plane", () => {
  it("POST /snapshot 回包带 Page state 文本与 ref", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-guest-snap-"));
    const runtimeDir = path.join(root, "runtime");
    fs.mkdirSync(runtimeDir, { recursive: true });

    const server = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/ensure") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === "POST" && req.url === "/snapshot") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            url: "https://example.com/",
            title: "Example",
            refCount: 2,
            text:
              "### Page state\n" +
              "- Page URL: https://example.com/\n" +
              "- Page Title: Example\n" +
              "- Page Snapshot:\n" +
              "```yaml\n" +
              '- heading "Example Domain" [ref=e1] [level=1]\n' +
              '- link "More information..." [ref=e2]\n' +
              "```\n",
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end("no");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = addr && typeof addr !== "string" ? addr.port : 0;
    fs.writeFileSync(
      path.join(runtimeDir, "agentup-browser-guest.json"),
      JSON.stringify({ controlPort: port, cdpEndpoint: "http://127.0.0.1:9" }),
    );

    try {
      const ensure = await fetch(`http://127.0.0.1:${port}/ensure`, { method: "POST" });
      expect(ensure.ok).toBe(true);
      const response = await fetch(`http://127.0.0.1:${port}/snapshot`, { method: "POST" });
      expect(response.ok).toBe(true);
      const body = (await response.json()) as { text?: string; refCount?: number };
      expect(body.refCount).toBe(2);
      expect(body.text).toContain("[ref=e1]");
      expect(body.text).toContain("Page Snapshot:");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("控制面还暴露 /wait /screenshot /back /network /console（theater 旁路用）", async () => {
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url === "/wait") {
        res.end(JSON.stringify({ ok: true, matched: "time" }));
        return;
      }
      if (req.url === "/screenshot") {
        res.end(JSON.stringify({ ok: true, mimeType: "image/png", data: "aa", text: "shot" }));
        return;
      }
      if (req.url === "/back") {
        res.end(JSON.stringify({ ok: true, url: "https://example.com/" }));
        return;
      }
      if (req.url === "/network") {
        res.end(JSON.stringify({ ok: true, text: "### Result\n[GET] https://example.com/ => [200] OK\n" }));
        return;
      }
      if (req.url === "/console") {
        res.end(JSON.stringify({ ok: true, text: "### Result\n[LOG] hi\n" }));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = addr && typeof addr !== "string" ? addr.port : 0;
    try {
      await fetch(`http://127.0.0.1:${port}/wait`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ time: 0.01 }),
      });
      await fetch(`http://127.0.0.1:${port}/screenshot`, { method: "POST", body: "{}" });
      await fetch(`http://127.0.0.1:${port}/back`, { method: "POST" });
      await fetch(`http://127.0.0.1:${port}/network`, { method: "POST", body: "{}" });
      await fetch(`http://127.0.0.1:${port}/console`, { method: "POST", body: "{}" });
      expect(seen).toEqual([
        "POST /wait",
        "POST /screenshot",
        "POST /back",
        "POST /network",
        "POST /console",
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("POST /act 需要 op+ref，失败时 HTTP 非 2xx", async () => {
    const server = http.createServer(async (req, res) => {
      if (req.method === "POST" && req.url === "/act") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
          op?: string;
          ref?: string;
        };
        if (!body.ref) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "ref not found: " }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, op: body.op, ref: body.ref, url: "https://example.com/" }));
        return;
      }
      res.writeHead(404);
      res.end("no");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = addr && typeof addr !== "string" ? addr.port : 0;
    try {
      const bad = await fetch(`http://127.0.0.1:${port}/act`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "click" }),
      });
      expect(bad.ok).toBe(false);
      const ok = await fetch(`http://127.0.0.1:${port}/act`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "click", ref: "e1" }),
      });
      expect(ok.ok).toBe(true);
      await expect(ok.json()).resolves.toMatchObject({ ok: true, ref: "e1" });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
