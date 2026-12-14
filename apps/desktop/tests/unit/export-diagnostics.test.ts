import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

const {
  defaultExportZipName,
  exportDiagnosticsBundle,
  readFileTail,
  redactProviderJson,
} = createRequire(import.meta.url)("../../electron/runtime/export-diagnostics.cjs") as {
  defaultExportZipName(nowMs?: number): string;
  readFileTail(
    filePath: string,
    maxBytes: number,
  ): { data: Buffer; truncated: boolean; totalBytes: number } | null;
  redactProviderJson(value: unknown): unknown;
  exportDiagnosticsBundle(input: {
    agentDataRoot: string;
    logsPath: string;
    zipPath: string;
    meta?: {
      appVersion?: string;
      electronVersion?: string;
      locale?: string;
      packaged?: boolean;
      platform?: string;
      arch?: string;
      nowMs?: number;
    };
    sessionBudgetBytes?: number;
    zipMaxBytes?: number;
  }): Promise<{
    zipPath: string;
    includedCount: number;
    included: string[];
    notes: string[];
  }>;
};

const scratchRoots: string[] = [];

afterEach(() => {
  for (const root of scratchRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function scratchDir(prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  scratchRoots.push(root);
  return root;
}

it("默认 zip 文件名带时间戳", () => {
  expect(defaultExportZipName(Date.UTC(2026, 2, 10, 5, 7))).toMatch(/^AgentUp-logs-\d{8}-\d{4}\.zip$/);
});

it("读文件尾部并标记截断", () => {
  const root = scratchDir("agentup-export-tail-");
  const file = path.join(root, "big.log");
  fs.writeFileSync(file, "abcdefghij");
  const full = readFileTail(file, 100);
  expect(full).toEqual({ data: Buffer.from("abcdefghij"), truncated: false, totalBytes: 10 });
  const tail = readFileTail(file, 4);
  expect(tail?.truncated).toBe(true);
  expect(tail?.data.toString("utf8")).toBe("ghij");
  expect(readFileTail(path.join(root, "missing.log"), 10)).toBeNull();
});

it("脱敏 provider.json 去掉 apiKeyCipher", () => {
  expect(
    redactProviderJson({
      version: 3,
      connections: [{ connectionId: "c1", templateId: "openai", apiKeyCipher: "cipher-blob" }],
    }),
  ).toEqual({
    version: 3,
    connections: [{ connectionId: "c1", templateId: "openai", hasApiKey: true }],
  });
});

it("导出近 1 天会话与脱敏配置，跳过过旧会话与 cwd", async () => {
  const root = scratchDir("agentup-export-bundle-");
  const agentRoot = path.join(root, "data");
  const logsPath = path.join(root, "logs");
  const nowMs = Date.UTC(2026, 2, 10, 12, 0, 0);
  const recent = nowMs - 60 * 60 * 1000;
  const old = nowMs - 48 * 60 * 60 * 1000;

  fs.mkdirSync(logsPath, { recursive: true });
  fs.writeFileSync(path.join(logsPath, "main.log"), "main-line\n");
  // 开发态常无 runtime.log → MANIFEST notes 记 missing

  const settings = path.join(agentRoot, "settings");
  fs.mkdirSync(settings, { recursive: true });
  fs.writeFileSync(
    path.join(settings, "provider.json"),
    JSON.stringify({
      version: 3,
      connections: [{ connectionId: "c1", templateId: "openai", apiKeyCipher: "secret" }],
    }),
  );
  fs.writeFileSync(path.join(settings, "network.json"), JSON.stringify({ mode: "system" }));
  fs.writeFileSync(path.join(settings, "model-catalog.json"), JSON.stringify({ models: [] }));

  fs.mkdirSync(path.join(agentRoot, "runtime"), { recursive: true });
  fs.writeFileSync(path.join(agentRoot, "runtime", "browser-engine.json"), JSON.stringify({ engine: "guest" }));
  fs.mkdirSync(path.join(agentRoot, "runtime", "playwright-mcp"), { recursive: true });
  fs.writeFileSync(path.join(agentRoot, "runtime", "playwright-mcp", ".agentup-ready"), "1.0.0\n");
  // 安装树里的大文件不应进包
  fs.writeFileSync(path.join(agentRoot, "runtime", "playwright-mcp", "huge.bin"), "x".repeat(1000));

  const sessions = path.join(agentRoot, "users", "guest", "personal-assistant", "sessions");
  fs.mkdirSync(sessions, { recursive: true });
  const recentSession = path.join(sessions, "recent.jsonl");
  const oldSession = path.join(sessions, "old.jsonl");
  fs.writeFileSync(recentSession, '{"type":"message"}\n');
  fs.writeFileSync(oldSession, '{"type":"message"}\n');
  fs.utimesSync(recentSession, new Date(recent), new Date(recent));
  fs.utimesSync(oldSession, new Date(old), new Date(old));
  fs.writeFileSync(path.join(sessions, "recent.model.json"), JSON.stringify({ templateId: "openai", modelId: "m" }));
  fs.utimesSync(path.join(sessions, "recent.model.json"), new Date(recent), new Date(recent));

  const cwd = path.join(agentRoot, "users", "guest", "personal-assistant", "cwd", "WORK");
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(path.join(cwd, "secret-work.txt"), "do-not-export");

  fs.writeFileSync(
    path.join(agentRoot, "users", "guest", "state.json"),
    JSON.stringify({ unread: {}, previews: {}, lastActiveAt: {}, openSurface: null }),
  );
  fs.mkdirSync(path.join(agentRoot, "users", "guest", "agents", "loc-demo"), { recursive: true });
  fs.writeFileSync(
    path.join(agentRoot, "users", "guest", "agents", "loc-demo", "instance.json"),
    JSON.stringify({ id: "loc-demo", name: "Demo" }),
  );

  const zipPath = path.join(root, "out.zip");
  const result = await exportDiagnosticsBundle({
    agentDataRoot: agentRoot,
    logsPath,
    zipPath,
    meta: {
      appVersion: "0.1.40",
      locale: "zh",
      packaged: false,
      nowMs,
    },
  });

  expect(fs.existsSync(zipPath)).toBe(true);
  expect(result.included).toContain("logs/main.log");
  expect(result.included).toContain("settings/provider.redacted.json");
  expect(result.included).toContain("settings/network.json");
  expect(result.included).toContain("settings/model-catalog.json");
  expect(result.included).toContain("runtime/browser-engine.json");
  expect(result.included).toContain("users/guest/state.json");
  expect(result.included).toContain("users/guest/agents/loc-demo/instance.json");
  expect(result.included).toContain("users/guest/personal-assistant/sessions/recent.jsonl");
  expect(result.included).toContain("users/guest/personal-assistant/sessions/recent.model.json");
  expect(result.included).toContain("MANIFEST.json");

  expect(result.included).not.toContain("users/guest/personal-assistant/sessions/old.jsonl");
  expect(result.included.some((item) => item.includes("cwd"))).toBe(false);
  expect(result.included.some((item) => item.includes("huge.bin"))).toBe(false);
  expect(result.included.some((item) => item.includes("session.enc"))).toBe(false);
  expect(result.notes.some((note) => note.includes("missing:logs/runtime.log"))).toBe(true);

  // 再读 staging 等价物：zip 内 provider 已脱敏（通过重新导出前的 included 与直接读 redacted 文件逻辑）
  const redacted = redactProviderJson(
    JSON.parse(fs.readFileSync(path.join(settings, "provider.json"), "utf8")),
  ) as { connections: Array<{ apiKeyCipher?: string; hasApiKey?: boolean }> };
  expect(redacted.connections[0]?.apiKeyCipher).toBeUndefined();
  expect(redacted.connections[0]?.hasApiKey).toBe(true);
});

it("会话预算耗尽时跳过更旧会话并记 notes", async () => {
  const root = scratchDir("agentup-export-budget-");
  const agentRoot = path.join(root, "data");
  const logsPath = path.join(root, "logs");
  fs.mkdirSync(logsPath, { recursive: true });
  fs.writeFileSync(path.join(logsPath, "main.log"), "ok\n");

  const nowMs = Date.now();
  const sessions = path.join(agentRoot, "users", "guest", "personal-assistant", "sessions");
  fs.mkdirSync(sessions, { recursive: true });
  const newer = path.join(sessions, "a.jsonl");
  const older = path.join(sessions, "b.jsonl");
  fs.writeFileSync(newer, "n".repeat(40));
  fs.writeFileSync(older, "o".repeat(40));
  fs.utimesSync(newer, new Date(nowMs - 1000), new Date(nowMs - 1000));
  fs.utimesSync(older, new Date(nowMs - 2000), new Date(nowMs - 2000));

  const result = await exportDiagnosticsBundle({
    agentDataRoot: agentRoot,
    logsPath,
    zipPath: path.join(root, "out.zip"),
    meta: { nowMs },
    sessionBudgetBytes: 50,
  });

  expect(result.included).toContain("users/guest/personal-assistant/sessions/a.jsonl");
  expect(result.included).not.toContain("users/guest/personal-assistant/sessions/b.jsonl");
  expect(result.notes.some((note) => note.startsWith("session_budget_skip:"))).toBe(true);
  expect(result.notes.some((note) => note.startsWith("sessions_truncated:"))).toBe(true);
});
