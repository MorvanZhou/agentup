import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** bridge 入口 + 相对 import 依赖；须与入口同目录落到 userData。 */
export const COMPUTER_THEATER_BRIDGE_MODULES = [
  "mcp-bridge.mjs",
  "ndjson.mjs",
  "upstream-hub.mjs",
  "singleton.mjs",
  "desktop-focus.mjs",
] as const;

export type ComputerTheaterAssets = {
  dir: string;
  bridge: string;
};

/** 把 Computer Theater bridge 落到 userData，供 stdio 用绝对路径加载。 */
export function ensureComputerTheaterAssets(userDataRoot: string): ComputerTheaterAssets {
  const dir = path.join(userDataRoot, "runtime", "computer-theater");
  fs.mkdirSync(dir, { recursive: true });
  const bridge = path.join(dir, "mcp-bridge.mjs");
  for (const name of COMPUTER_THEATER_BRIDGE_MODULES) {
    copyIfNeeded(path.join(HERE, name), path.join(dir, name));
  }
  return { dir, bridge };
}

/** 接管模式旗标：HITL 同意后写入，bridge 读此文件放行 Raise/global。 */
export function computerTakeoverFlagPath(userDataRoot: string): string {
  return path.join(userDataRoot, "runtime", "computer-use.takeover");
}

export function writeComputerTakeoverFlag(userDataRoot: string, enabled: boolean): void {
  const flag = computerTakeoverFlagPath(userDataRoot);
  fs.mkdirSync(path.dirname(flag), { recursive: true });
  if (enabled) {
    fs.writeFileSync(flag, "1\n", "utf8");
  } else if (fs.existsSync(flag)) {
    fs.unlinkSync(flag);
  }
}

function copyIfNeeded(from: string, to: string): void {
  if (!fs.existsSync(from)) {
    throw new Error(`computer theater asset missing: ${from}`);
  }
  const source = fs.readFileSync(from);
  if (fs.existsSync(to) && fs.readFileSync(to).equals(source)) return;
  fs.writeFileSync(to, source);
}
