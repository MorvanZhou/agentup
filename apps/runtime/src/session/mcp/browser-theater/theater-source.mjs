/**
 * Guest / 系统窗剧场 UI 的唯一设计源：userData 下的 theater-init.js。
 * 系统窗仅在启动时从该文件生成 bound（加 control origin），不得以 bound 再叠一层。
 */
import fs from "node:fs";
import path from "node:path";

export const THEATER_INIT_FILE = "theater-init.js";
export const THEATER_INIT_BOUND_FILE = "theater-init.bound.js";

/** @param {string} userDataRoot */
export function theaterInitPath(userDataRoot) {
  return path.join(userDataRoot, "runtime", "browser-theater", THEATER_INIT_FILE);
}

/** @param {string} userDataRoot */
export function theaterInitBoundPath(userDataRoot) {
  return path.join(userDataRoot, "runtime", "browser-theater", THEATER_INIT_BOUND_FILE);
}

/**
 * @param {string} source
 * @param {string | null | undefined} origin
 */
export function withTheaterControlOrigin(source, origin) {
  const o = typeof origin === "string" ? origin.trim() : "";
  if (!o || typeof source !== "string") return source;
  if (source.trimStart().startsWith("window.__agentupTheaterControlOrigin=")) {
    return source;
  }
  return `window.__agentupTheaterControlOrigin=${JSON.stringify(o)};\n` + source;
}

/** @param {string} userDataRoot */
export function readCanonicalTheaterInit(userDataRoot) {
  return fs.readFileSync(theaterInitPath(userDataRoot), "utf8");
}

/**
 * 始终读 theater-init.js 再写 bound；避免 args 已指向 bound 时读到旧副本。
 * @param {string} userDataRoot
 * @param {string} controlOrigin
 */
export function materializeBoundTheaterInit(userDataRoot, controlOrigin) {
  const body = withTheaterControlOrigin(readCanonicalTheaterInit(userDataRoot), controlOrigin);
  const out = theaterInitBoundPath(userDataRoot);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, body);
  return out;
}
