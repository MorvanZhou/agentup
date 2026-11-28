/**
 * 接管模式：把目标 App 激活成系统前台，让 OCU 默认键盘投递能到达。
 *
 * 实验结论（2026-11-28 直测 open-computer-use 1.1.3 + 个人微信 macOS）：
 * - OCU 的 sky_key / AX Raise **不把目标 App 变成系统 key window**，键盘事件落空或落进当前会话底栏。
 * - OCU 默认 press_key（不指定 key_method）在目标 App **已是前台**时能进搜索框。
 *   实测：cmd+f 出绿框后，列表仍是最近会话；UTF-8 剪贴板 cmd+a 再 cmd+v 写入关键词；Return 直接打开命中会话。
 * - type_text 在微信搜索框上会诚实失败（不在 AX 树里）；用剪贴板粘贴代替。pbcopy 必须 UTF-8，否则中文会变成乱码。
 * - `open -b <bundle>` / `open -a <name>` 激活前台不需要 Accessibility 权限。
 *
 * 所以接管 = `open` 激活前台 + OCU 默认按键；不需要 AppleScript System Events。
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const TIMEOUT_MS = 8000;

function isBundleId(app) {
  return /[.]/.test(String(app || "").trim());
}

/** 微信 bundle id / 名 → `open` 能识别的名字。 */
function appNameForActivate(app) {
  const a = String(app || "").trim();
  if (a.toLowerCase().includes("wechat") || a.toLowerCase().includes("weixin") || a.includes("微信")) {
    return "WeChat";
  }
  return a;
}

/** 把目标 App 激活成 frontmost（`open`，无需 Accessibility）。 */
export function activateApp(app) {
  const a = String(app || "").trim();
  if (!a) return Promise.reject(new Error("missing app"));
  // 测试用：跳过真实 open，直接成功（避免依赖本机是否装了目标 App）
  if (process.env.AGENTUP_COMPUTER_MOCK_ACTIVATE === "1") return Promise.resolve();
  return new Promise((resolve, reject) => {
    execFile(
      "/usr/bin/open",
      isBundleId(a) ? ["-b", a] : ["-a", appNameForActivate(a)],
      { timeout: TIMEOUT_MS },
      (error, _stdout, stderr) => {
        if (error) reject(new Error(`open failed: ${stderr || error.message}`));
        else resolve();
      },
    );
  });
}

/** 交还焦点（回落到 Cursor/AgentUp）。 */
export function restoreFrontmost(name) {
  const target = String(name || "").trim() || "Cursor";
  return new Promise((resolve) => {
    execFile("/usr/bin/open", ["-a", target], { timeout: 6000 }, () => resolve());
  });
}

/** 把文本写进剪贴板（用于微信搜索框粘贴，代替 type_text）。 */
export function setClipboard(text) {
  // 测试用：跳过真实 pbcopy
  if (process.env.AGENTUP_COMPUTER_MOCK_ACTIVATE === "1") return Promise.resolve();
  return new Promise((resolve, reject) => {
    // 宿主进程常是 C locale；不强制 UTF-8 时，中文会按 Latin-1 进剪贴板（实测「莫烦」变成乱码）。
    const child = execFile(
      "/usr/bin/pbcopy",
      [],
      {
        timeout: 5000,
        env: { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" },
      },
      (error) => {
        if (error) reject(new Error(`pbcopy failed: ${error.message}`));
        else resolve();
      },
    );
    child.stdin.write(Buffer.from(String(text ?? ""), "utf8"));
    child.stdin.end();
  });
}

/** 当前接管旗标是否开启。 */
export function takeoverFlagEnabled(userDataRoot) {
  const root = String(userDataRoot || process.env.AGENTUP_COMPUTER_USER_DATA_ROOT || "").trim();
  if (!root) return process.env.AGENTUP_COMPUTER_TAKEOVER === "1";
  const flag = path.join(root, "runtime", "computer-use.takeover");
  try {
    return fs.existsSync(flag) && fs.readFileSync(flag, "utf8").trim() === "1";
  } catch {
    return false;
  }
}
