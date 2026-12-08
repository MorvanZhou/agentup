import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

import { MODEL_CATALOG_UNAVAILABLE } from "../src/config/provider/model-list-policy.js";
import { setAgentSdkLastError, setAgentSdkState } from "../src/config/provider/index.js";
import { refreshAgentSdkModels } from "../src/config/providers/agent-sdk/models.js";
import {
  DeadlineError,
  withDeadline,
} from "../src/session/external/sdk/adapters/codebuddy/load.js";

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "agentup-codebuddy-models-"));
}

/** 与 agent-sdk-install 同形状的「已安装」现场，避免真下包。 */
function fakeInstalled(root: string): void {
  const pkgDir = path.join(
    root,
    "agent-sdks",
    "codebuddy-sdk",
    "node_modules",
    "@tencent-ai",
    "agent-sdk",
  );
  fs.mkdirSync(path.join(pkgDir, "cli", "bin"), { recursive: true });
  fs.mkdirSync(path.join(pkgDir, "lib"), { recursive: true });
  fs.writeFileSync(
    path.join(pkgDir, "package.json"),
    JSON.stringify({ name: "@tencent-ai/agent-sdk", version: "0.3.295", main: "lib/index.js" }),
  );
  fs.writeFileSync(path.join(pkgDir, "lib", "index.js"), "module.exports = {};");
  fs.writeFileSync(path.join(pkgDir, "cli", "bin", "codebuddy"), "#!/usr/bin/env node\n");
  setAgentSdkState(root, "codebuddy-sdk", "ready", { installedVersion: "0.3.295" });
}

function writeSessionModule(root: string, body: string): void {
  fakeInstalled(root);
  const entry = path.join(
    root,
    "agent-sdks",
    "codebuddy-sdk",
    "node_modules",
    "@tencent-ai",
    "agent-sdk",
    "lib",
    "index.js",
  );
  fs.writeFileSync(entry, body);
}

function sdkRecord(root: string) {
  const stored = JSON.parse(
    fs.readFileSync(path.join(root, "settings", "provider.json"), "utf8"),
  ) as { agentSdks?: Array<{ templateId: string; lastError?: string; models?: unknown[] }> };
  return stored.agentSdks?.find((item) => item.templateId === "codebuddy-sdk");
}

it("withDeadline：超时抛 DeadlineError，不吞成 null", async () => {
  await expect(withDeadline(new Promise(() => {}), 30, "拉取超时")).rejects.toBeInstanceOf(
    DeadlineError,
  );
  await expect(withDeadline(new Promise(() => {}), 30, "拉取超时")).rejects.toThrow("拉取超时");
});

it("withDeadline：上游 reject 原样抛出，不吞错", async () => {
  // 先挂上 catch 再交给 withDeadline，避免未实现时 Promise.reject 变 unhandled
  const failing = Promise.reject(new Error("ECONNRESET vpn"));
  void failing.catch(() => undefined);
  await expect(withDeadline(failing, 1_000, "拉取超时")).rejects.toThrow("ECONNRESET vpn");
});

it("刷新模型：SDK 网络错误要带进统一文案，并写入 lastError", async () => {
  const root = tempRoot();
  writeSessionModule(
    root,
    `exports.unstable_v2_createSession = () => ({
  getAvailableModelsRaw: async () => { throw new Error("connect ETIMEDOUT 1.2.3.4"); },
  getAvailableModels: async () => { throw new Error("connect ETIMEDOUT 1.2.3.4"); },
  close: () => {},
});
`,
  );

  await expect(refreshAgentSdkModels(root, "codebuddy-sdk")).rejects.toThrow(
    /暂时无法获取可用模型列表.*ETIMEDOUT/,
  );
  expect(sdkRecord(root)?.lastError).toMatch(/ETIMEDOUT/);
});

it("刷新模型：超时要提示检查网络或 VPN，并写入 lastError", async () => {
  const root = tempRoot();
  writeSessionModule(
    root,
    `exports.unstable_v2_createSession = () => ({
  getAvailableModelsRaw: () => new Promise(() => {}),
  getAvailableModels: () => new Promise(() => {}),
  close: () => {},
});
`,
  );

  await expect(
    refreshAgentSdkModels(root, "codebuddy-sdk", {
      primaryTimeoutMs: 40,
      fallbackTimeoutMs: 20,
    }),
  ).rejects.toThrow(/拉取超时.*VPN|VPN.*拉取超时|暂时无法获取可用模型列表.*超时/);
  expect(sdkRecord(root)?.lastError).toMatch(/超时/);
});

it("刷新模型：空目录仍走统一文案，并写入 lastError", async () => {
  const root = tempRoot();
  writeSessionModule(
    root,
    `exports.unstable_v2_createSession = () => ({
  getAvailableModelsRaw: async () => [],
  getAvailableModels: async () => [],
  close: () => {},
});
`,
  );

  await expect(refreshAgentSdkModels(root, "codebuddy-sdk")).rejects.toThrow(
    MODEL_CATALOG_UNAVAILABLE,
  );
  expect(sdkRecord(root)?.lastError).toBe(MODEL_CATALOG_UNAVAILABLE);
});

it("刷新模型：成功后清掉 lastError", async () => {
  // 另起 root：避免同路径 ESM 缓存仍拿到上一例空目录模块
  const root = tempRoot();
  writeSessionModule(
    root,
    `exports.unstable_v2_createSession = () => ({
  getAvailableModelsRaw: async () => [{ id: "claude-sonnet-5", name: "Claude-Sonnet-5" }],
  getAvailableModels: async () => [],
  close: () => {},
});
`,
  );
  // 先塞一条失败痕迹，断言成功刷新会清
  setAgentSdkLastError(root, "codebuddy-sdk", MODEL_CATALOG_UNAVAILABLE);
  expect(sdkRecord(root)?.lastError).toBe(MODEL_CATALOG_UNAVAILABLE);

  const models = await refreshAgentSdkModels(root, "codebuddy-sdk");
  expect(models.map((item) => item.id)).toEqual(["claude-sonnet-5"]);
  expect(sdkRecord(root)?.lastError).toBeUndefined();
});
