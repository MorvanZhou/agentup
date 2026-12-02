/**
 * 把 apps/runtime/preset-agents 拷到 desktop build，供 extraResources。
 * 源已是捆绑布局：
 *   <key>/preset.json
 *   <key>/package/
 *   <key>/avatar.png
 */
const { cpSync, existsSync, mkdirSync, readFileSync, rmSync } = require("node:fs");
const path = require("node:path");

const PRESET_KEYS = ["browser-assistant", "computer-assistant", "wechat-assistant"];

function runtimePresetsRoot() {
  // pack/ → apps/runtime/preset-agents
  return path.resolve(__dirname, "../../../runtime/preset-agents");
}

function defaultOutRoot() {
  // pack/ → apps/desktop/build/preset-agents
  return path.resolve(__dirname, "../../build/preset-agents");
}

/**
 * @param {{ outRoot?: string, srcRoot?: string }} [options]
 * @returns {string} outRoot
 */
function preparePresetAgents(options = {}) {
  const outRoot = options.outRoot || defaultOutRoot();
  const srcRoot = options.srcRoot || runtimePresetsRoot();
  if (!existsSync(srcRoot)) {
    throw new Error(`预置模板根不存在：${srcRoot}`);
  }
  rmSync(outRoot, { recursive: true, force: true });
  mkdirSync(outRoot, { recursive: true });

  for (const key of PRESET_KEYS) {
    const src = path.join(srcRoot, key);
    const presetFile = path.join(src, "preset.json");
    const packageDir = path.join(src, "package");
    if (!existsSync(presetFile) || !existsSync(packageDir)) {
      throw new Error(`预置模板不完整：${key}（需要 preset.json 与 package/）`);
    }
    const preset = JSON.parse(readFileSync(presetFile, "utf8"));
    if (preset.preset_key !== key) {
      throw new Error(`preset_key 与目录名不一致：${key}`);
    }
    if (typeof preset.agent_id !== "string" || !/^loc-[A-Za-z0-9]{8,16}$/.test(preset.agent_id)) {
      throw new Error(`预置 agent_id 无效：${key}`);
    }
    cpSync(src, path.join(outRoot, key), { recursive: true });
  }
  return outRoot;
}

module.exports = { preparePresetAgents };

if (require.main === module) {
  const out = preparePresetAgents();
  console.log(`→ preset-agents 就绪：${out}`);
}
