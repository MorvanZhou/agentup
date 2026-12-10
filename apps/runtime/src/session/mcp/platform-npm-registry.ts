/**
 * 平台 MCP（Computer / Playwright）npm 安装源：
 * 国内友好偏好 → npmmirror；失败（403 等）回落官方 npmjs。
 */
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";

import type { NpmRunner } from "../../config/npm-runner.js";
import { shouldWindowsHideChild } from "../windows-hide.js";

export const NPMJS_REGISTRY = "https://registry.npmjs.org";
export const NPMMIRROR_REGISTRY = "https://registry.npmmirror.com";

/** 中国常见 IANA 时区：作国内友好源软信号（不调 IP 地理）。 */
export const CHINA_FRIENDLY_TIME_ZONES = new Set([
  "Asia/Shanghai",
  "Asia/Urumqi",
  "Asia/Hong_Kong",
  "Asia/Macau",
  "Asia/Taipei",
  "Asia/Chongqing",
  "Asia/Harbin",
  "Asia/Kashgar",
]);

export type PlatformNpmRegistryOptions = {
  env?: NodeJS.ProcessEnv;
  /** 本机界面语言；缺省读 AGENTUP_UI_LOCALE */
  uiLocale?: string | null;
  /** IANA 时区；缺省读本机 */
  timeZone?: string | null;
};

/** 解析首选 registry（不含回落）。 */
export function resolvePreferredPlatformNpmRegistry(
  options: PlatformNpmRegistryOptions = {},
): string {
  const env = options.env ?? process.env;
  const override = env.AGENTUP_NPM_REGISTRY?.trim();
  if (override) return stripTrailingSlash(override);

  const locale = (options.uiLocale ?? env.AGENTUP_UI_LOCALE ?? "").trim().toLowerCase();
  const zone =
    (options.timeZone ?? readSystemTimeZone()).trim() || "UTC";

  if (locale === "zh" || locale.startsWith("zh-") || CHINA_FRIENDLY_TIME_ZONES.has(zone)) {
    return NPMMIRROR_REGISTRY;
  }
  return NPMJS_REGISTRY;
}

/** registry / 网络类失败：值得换官方源再试。 */
export function shouldFallbackPlatformNpmRegistry(
  error: unknown,
  preferred: string,
): boolean {
  if (stripTrailingSlash(preferred) === NPMJS_REGISTRY) return false;
  const text = errorText(error).toLowerCase();
  if (!text) return true;
  return (
    /\b403\b/.test(text) ||
    /\b404\b/.test(text) ||
    /\b401\b/.test(text) ||
    /\beconnrefused\b/.test(text) ||
    /\beconnreset\b/.test(text) ||
    /\benotfound\b/.test(text) ||
    /\betimedout\b/.test(text) ||
    /\besockettimedout\b/.test(text) ||
    /\bnetwork\b/.test(text) ||
    /\bfetch failed\b/.test(text) ||
    /\bunable to resolve\b/.test(text) ||
    /\bcertificate\b/.test(text) ||
    /\bssl\b/.test(text) ||
    /\bnpm error\b/.test(text) ||
    /\bregistry\b/.test(text)
  );
}

export type PlatformNpmInstallInput = {
  runner: NpmRunner;
  prefix: string;
  packageSpec: string;
  /** 覆盖 registry 解析；测例注入 */
  registryOptions?: PlatformNpmRegistryOptions;
  windowsHide?: boolean;
};

/**
 * 按地区偏好装钉版包；镜像失败则自动回落 registry.npmjs.org。
 * 返回实际使用的 registry（排障日志用）。
 */
export async function runPlatformNpmInstall(
  input: PlatformNpmInstallInput,
): Promise<{ preferred: string; used: string }> {
  const preferred = resolvePreferredPlatformNpmRegistry(input.registryOptions);
  try {
    await runNpmInstallOnce(input, preferred);
    return { preferred, used: preferred };
  } catch (first) {
    if (!shouldFallbackPlatformNpmRegistry(first, preferred)) throw first;
    console.error(
      `[runtime] 平台 npm 首选源失败（${preferred}）：${errorText(first)}；改用 ${NPMJS_REGISTRY}`,
    );
    await runNpmInstallOnce(input, NPMJS_REGISTRY);
    return { preferred, used: NPMJS_REGISTRY };
  }
}

function runNpmInstallOnce(
  input: PlatformNpmInstallInput,
  registry: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const execDir = path.dirname(input.runner.command);
    const env = {
      ...process.env,
      ...(input.registryOptions?.env ?? {}),
      PATH: `${execDir}${path.delimiter}${process.env.PATH ?? ""}`,
      npm_config_audit: "false",
      npm_config_fund: "false",
      npm_config_registry: registry,
      ...(process.env.HOME ? {} : { HOME: os.homedir() }),
    };
    const child = spawn(
      input.runner.command,
      [
        ...input.runner.args,
        "install",
        "--prefix",
        input.prefix,
        input.packageSpec,
        "--no-audit",
        "--no-fund",
        "--registry",
        registry,
      ],
      {
        env,
        cwd: input.prefix,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: input.windowsHide ?? shouldWindowsHideChild(),
      },
    );
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else {
        reject(
          new Error(
            stderr.trim() || `npm install ${input.packageSpec} failed (${code})`,
          ),
        );
      }
    });
  });
}

function readSystemTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return String(error);
}
