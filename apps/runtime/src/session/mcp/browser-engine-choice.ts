/**
 * Browser Use 引擎偏好：审批 dock 人选 guest（内嵌）或 system（本机有窗）。
 * 落在 `<userDataRoot>/runtime/browser-engine.json`，theater / launch 读取。
 * `AGENTUP_BROWSER_LEGACY_SYSTEM=1` 整机覆盖为 system。
 */
import fs from "node:fs";
import path from "node:path";

export type BrowserEngineChoice = "guest" | "system";

export const BROWSER_ENGINE_CHOICE_FILE = "browser-engine.json";

export type BrowserEngineChoiceHost = {
  readFileSync: (filePath: string, encoding: "utf8") => string;
  writeFileSync: (filePath: string, data: string, encoding: "utf8") => void;
  mkdirSync: (dir: string, opts: { recursive: boolean }) => void;
  existsSync: (filePath: string) => boolean;
  env?: NodeJS.ProcessEnv;
};

const DEFAULT_HOST: BrowserEngineChoiceHost = {
  readFileSync: (filePath, encoding) => fs.readFileSync(filePath, encoding),
  writeFileSync: (filePath, data, encoding) => fs.writeFileSync(filePath, data, encoding),
  mkdirSync: (dir, opts) => {
    fs.mkdirSync(dir, opts);
  },
  existsSync: (filePath) => fs.existsSync(filePath),
  env: process.env,
};

export function browserEngineChoicePath(userDataRoot: string): string {
  return path.join(userDataRoot, "runtime", BROWSER_ENGINE_CHOICE_FILE);
}

export function isBrowserEngineChoice(value: unknown): value is BrowserEngineChoice {
  return value === "guest" || value === "system";
}

/** 写入审批结果选中的引擎（once / session / agent 都写，供当前 theater 立刻生效）。 */
export function writeBrowserEngineChoice(
  userDataRoot: string,
  engine: BrowserEngineChoice,
  host: BrowserEngineChoiceHost = DEFAULT_HOST,
): void {
  const filePath = browserEngineChoicePath(userDataRoot);
  host.mkdirSync(path.dirname(filePath), { recursive: true });
  host.writeFileSync(
    filePath,
    `${JSON.stringify({ engine, updatedAt: Date.now() }, null, 2)}\n`,
    "utf8",
  );
}

export function readBrowserEngineChoice(
  userDataRoot: string,
  host: BrowserEngineChoiceHost = DEFAULT_HOST,
): BrowserEngineChoice | null {
  const filePath = browserEngineChoicePath(userDataRoot);
  if (!host.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(host.readFileSync(filePath, "utf8")) as { engine?: unknown };
    return isBrowserEngineChoice(parsed.engine) ? parsed.engine : null;
  } catch {
    return null;
  }
}

/**
 * 解析实际启动引擎：整机 legacy 环境变量 > 落盘选择 > 默认 guest。
 */
export function resolveBrowserEngineChoice(
  userDataRoot: string,
  host: BrowserEngineChoiceHost = DEFAULT_HOST,
): BrowserEngineChoice {
  const env = host.env ?? process.env;
  if (env.AGENTUP_BROWSER_LEGACY_SYSTEM === "1") return "system";
  return readBrowserEngineChoice(userDataRoot, host) ?? "guest";
}
