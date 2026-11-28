import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fromDir = path.join(root, "src/session/mcp/computer-theater");
const toDir = path.join(root, "dist/session/mcp/computer-theater");
fs.mkdirSync(toDir, { recursive: true });

const names = [
  "mcp-bridge.mjs",
  "ndjson.mjs",
  "upstream-hub.mjs",
  "singleton.mjs",
  "desktop-focus.mjs",
];
for (const name of names) {
  fs.copyFileSync(path.join(fromDir, name), path.join(toDir, name));
}
console.log("copied computer-theater assets → dist");
