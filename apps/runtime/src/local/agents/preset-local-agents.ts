/**
 * 出厂预置 local Agent（浏览器 / 电脑 / 微信助手）。
 * 与 Market 脱钩：游客即可用；固定 loc-* id，同 id 已存在则不加。
 * 模板源：apps/runtime/preset-agents（不依赖 agent_examples）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { t, type UiLocale } from "../../i18n/index.js";
import { readPackageSurface } from "../../package/surface.js";
import {
  applyLocalAgentPackageFiles,
  createLocalAgent,
  deleteLocalAgent,
  isLocalAgentId,
  localAgentRoot,
  replaceLocalAgentAvatarFile,
  type LocalAgentCard,
} from "./local-agent.js";

export const PRESET_LOCAL_KEYS = [
  "browser-assistant",
  "computer-assistant",
  "wechat-assistant",
] as const;

export type PresetLocalKey = (typeof PRESET_LOCAL_KEYS)[number];

/** 预置 Agent 固定本机 id；登录合并时同名目录不会再叠出第二份。 */
export const PRESET_LOCAL_AGENT_IDS: Record<PresetLocalKey, string> = {
  "browser-assistant": "loc-browserassist",
  "computer-assistant": "loc-computerassist",
  "wechat-assistant": "loc-wechatassist",
};

type PresetLedgerEntry = {
  /** 固定 id；历史随机 id 会在 dedupe 时收敛到固定 id */
  agentId?: string;
  templateVersion: number;
  dismissed?: boolean;
};

type PresetLedger = {
  presets: Partial<Record<PresetLocalKey, PresetLedgerEntry>>;
};

export type PresetTemplate = {
  key: PresetLocalKey;
  agentId: string;
  templateVersion: number;
  /** package/ 根目录 */
  packageRoot: string;
  avatarPath?: string;
};

/**
 * 确保当前用户具备三个预置 local Agent（或已 dismiss）。
 * 同固定 loc-* 已存在 → 不加；仅 template_version 升高时刷 .pi。
 */
export async function ensurePresetLocalAgents(
  userDataRoot: string,
  userId: string,
  locale: UiLocale = "zh",
  options: { presetsRoot?: string } = {},
): Promise<void> {
  if (!userId || userId === "." || userId === ".." || /[/\\\u0000]/.test(userId)) return;

  // 自愈：历史随机 id / 重复盘 → 收敛到固定 loc-*
  dedupePresetLocalAgents(userDataRoot, userId);
  // 账本已 dismiss 但目录还在 → 清掉，避免与招募同名 Agent 双开（空会话幽灵）
  reapDismissedPresetLocals(userDataRoot, userId);

  const ledger = readLedger(userDataRoot, userId);
  let dirty = false;

  for (const key of PRESET_LOCAL_KEYS) {
    const entry = ledger.presets[key];
    if (entry?.dismissed) continue;

    const template = loadPresetTemplate(key, options.presetsRoot);
    if (!template) continue;

    const agentId = template.agentId;
    if (localAgentExists(userDataRoot, userId, agentId)) {
      if ((entry?.templateVersion ?? 0) < template.templateVersion) {
        refreshPresetAgent(userDataRoot, userId, agentId, template, locale);
        ledger.presets[key] = {
          agentId,
          templateVersion: template.templateVersion,
        };
        dirty = true;
      } else if (!entry || entry.agentId !== agentId) {
        ledger.presets[key] = {
          agentId,
          templateVersion: entry?.templateVersion ?? template.templateVersion,
        };
        dirty = true;
      }
      continue;
    }

    // 盘上没有固定 id：未 dismiss 则种子（含用户误删后重建）
    const created = await seedPresetAgent(userDataRoot, userId, template, locale);
    ledger.presets[key] = {
      agentId: created.agentId,
      templateVersion: template.templateVersion,
    };
    dirty = true;
  }

  if (dirty) writeLedger(userDataRoot, userId, ledger);
}

/** 账本标记 dismissed 的预置：列表与侧栏不得再出现。 */
export function isPresetLocalDismissed(
  userDataRoot: string,
  userId: string,
  presetKey: string,
): boolean {
  if (!isPresetLocalKey(presetKey)) return false;
  return readLedger(userDataRoot, userId).presets[presetKey]?.dismissed === true;
}

/** 过滤已 dismiss 的出厂预置（目录残留时仍会进 listLocalAgents）。 */
export function withoutDismissedPresetLocals(
  userDataRoot: string,
  userId: string,
  cards: readonly LocalAgentCard[],
): LocalAgentCard[] {
  const ledger = readLedger(userDataRoot, userId);
  return cards.filter((card) => {
    const key = card.presetKey;
    if (!key || !isPresetLocalKey(key)) return true;
    return ledger.presets[key]?.dismissed !== true;
  });
}

/** 删除账本已 dismiss 但仍占盘的预置目录（登录后与招募卡片重名的空壳）。 */
export function reapDismissedPresetLocals(userDataRoot: string, userId: string): void {
  if (!userId || userId === "." || userId === ".." || /[/\\\u0000]/.test(userId)) return;
  const ledger = readLedger(userDataRoot, userId);
  for (const key of PRESET_LOCAL_KEYS) {
    if (!ledger.presets[key]?.dismissed) continue;
    const fixedId = PRESET_LOCAL_AGENT_IDS[key];
    const ledgerId = ledger.presets[key]?.agentId?.trim() || fixedId;
    for (const agentId of new Set([fixedId, ledgerId])) {
      if (!localAgentExists(userDataRoot, userId, agentId)) continue;
      try {
        deleteLocalAgent(userDataRoot, userId, agentId);
      } catch {
        /* 损坏目录跳过 */
      }
    }
  }
}

/** 用户删除预置 Agent 时调用，之后不再自动重建。 */
export function dismissPresetLocalAgent(
  userDataRoot: string,
  userId: string,
  presetKey: string,
): void {
  if (!isPresetLocalKey(presetKey)) return;
  const ledger = readLedger(userDataRoot, userId);
  const previous = ledger.presets[presetKey];
  ledger.presets[presetKey] = {
    agentId: PRESET_LOCAL_AGENT_IDS[presetKey],
    templateVersion: previous?.templateVersion ?? 1,
    dismissed: true,
  };
  writeLedger(userDataRoot, userId, ledger);
}

/** 按 agentId 反查 preset_key 并 dismiss（DELETE 路由用）。 */
export function dismissPresetByAgentId(
  userDataRoot: string,
  userId: string,
  agentId: string,
): void {
  const key = presetKeyForAgentId(agentId);
  if (key) {
    dismissPresetLocalAgent(userDataRoot, userId, key);
    return;
  }
  const ledger = readLedger(userDataRoot, userId);
  let dirty = false;
  for (const presetKey of PRESET_LOCAL_KEYS) {
    const entry = ledger.presets[presetKey];
    if (!entry || entry.dismissed) continue;
    if (entry.agentId !== agentId) continue;
    ledger.presets[presetKey] = {
      agentId: PRESET_LOCAL_AGENT_IDS[presetKey],
      templateVersion: entry.templateVersion,
      dismissed: true,
    };
    dirty = true;
  }
  if (dirty) writeLedger(userDataRoot, userId, ledger);
}

/**
 * 登录合并前：账号已有同固定 loc-* 时，丢掉 guest 上同 id 目录。
 * （同 id 合并本就不会多出卡片，但避免把 guest 空会话/包 merge 进账号。）
 */
export function dropGuestPresetsOwnedByTarget(
  userDataRoot: string,
  guestUserId: string,
  targetUserId: string,
): void {
  if (guestUserId !== "guest") return;

  const guestAgents = path.join(userDataRoot, "users", guestUserId, "agents");
  if (!fs.existsSync(guestAgents) || !fs.statSync(guestAgents).isDirectory()) return;

  for (const key of PRESET_LOCAL_KEYS) {
    const agentId = PRESET_LOCAL_AGENT_IDS[key];
    const targetRoot = path.join(userDataRoot, "users", targetUserId, "agents", agentId);
    if (!fs.existsSync(path.join(targetRoot, "instance.json"))) continue;
    const guestRoot = path.join(guestAgents, agentId);
    if (fs.existsSync(guestRoot)) fs.rmSync(guestRoot, { recursive: true, force: true });
  }

  // 历史随机 id：账号已占用该 preset_key 时也丢掉 guest 侧同 key
  const owned = collectOwnedPresetKeys(userDataRoot, targetUserId);
  for (const name of fs.readdirSync(guestAgents)) {
    if (!isLocalAgentId(name)) continue;
    if ((Object.values(PRESET_LOCAL_AGENT_IDS) as string[]).includes(name)) continue;
    const key = readPresetKeyFromInstance(path.join(guestAgents, name));
    if (!key || !owned.has(key)) continue;
    fs.rmSync(path.join(guestAgents, name), { recursive: true, force: true });
  }
}

/**
 * 按 preset_key 去重并尽量收敛到固定 loc-*。
 * 固定 id 已在盘上 → 删其它；否则把保留者 rename 成固定 id。
 */
export function dedupePresetLocalAgents(userDataRoot: string, userId: string): void {
  if (!userId || userId === "." || userId === ".." || /[/\\\u0000]/.test(userId)) return;

  const byKey = new Map<PresetLocalKey, Array<{ agentId: string; createdAt: string }>>();
  for (const row of listPresetAgentsOnDisk(userDataRoot, userId)) {
    const list = byKey.get(row.key) ?? [];
    list.push({ agentId: row.agentId, createdAt: row.createdAt });
    byKey.set(row.key, list);
  }

  const ledger = readLedger(userDataRoot, userId);
  let dirty = false;

  for (const key of PRESET_LOCAL_KEYS) {
    const fixedId = PRESET_LOCAL_AGENT_IDS[key];
    const rows = byKey.get(key) ?? [];
    if (rows.length === 0) continue;

    const fixedPresent = rows.some((row) => row.agentId === fixedId);
    let keepId = fixedPresent
      ? fixedId
      : [...rows].sort(
          (a, b) => a.createdAt.localeCompare(b.createdAt) || a.agentId.localeCompare(b.agentId),
        )[0]!.agentId;

    // 没有固定 id 目录时，把保留者 rename 过去
    if (keepId !== fixedId && !localAgentExists(userDataRoot, userId, fixedId)) {
      try {
        const from = localAgentRoot(userDataRoot, userId, keepId);
        const to = localAgentRoot(userDataRoot, userId, fixedId);
        fs.renameSync(from, to);
        rewriteInstanceAgentId(to, userId, fixedId);
        keepId = fixedId;
      } catch {
        // rename 失败则继续用原 id
      }
    }

    for (const row of rows) {
      if (row.agentId === keepId) continue;
      try {
        fs.rmSync(localAgentRoot(userDataRoot, userId, row.agentId), {
          recursive: true,
          force: true,
        });
      } catch {
        // skip
      }
    }

    const entry = ledger.presets[key];
    if (!entry?.dismissed) {
      const next = {
        agentId: keepId,
        templateVersion: entry?.templateVersion ?? 1,
      };
      if (entry?.agentId !== next.agentId || entry?.templateVersion !== next.templateVersion) {
        ledger.presets[key] = next;
        dirty = true;
      }
    }
  }

  if (dirty) writeLedger(userDataRoot, userId, ledger);
}

/** 账号已占用的 preset_key：ledger 有条目（含 dismiss）或盘上已有带该 key 的 local Agent。 */
export function collectOwnedPresetKeys(userDataRoot: string, userId: string): Set<PresetLocalKey> {
  const owned = new Set<PresetLocalKey>();
  const ledger = readLedger(userDataRoot, userId);
  for (const key of PRESET_LOCAL_KEYS) {
    if (ledger.presets[key]) owned.add(key);
  }
  for (const row of listPresetAgentsOnDisk(userDataRoot, userId)) {
    owned.add(row.key);
  }
  return owned;
}

export function isPresetLocalKey(value: string): value is PresetLocalKey {
  return (PRESET_LOCAL_KEYS as readonly string[]).includes(value);
}

export function presetKeyForAgentId(agentId: string): PresetLocalKey | null {
  for (const key of PRESET_LOCAL_KEYS) {
    if (PRESET_LOCAL_AGENT_IDS[key] === agentId) return key;
  }
  return null;
}

export function resolvePresetsRoot(override?: string): string | null {
  if (override?.trim()) {
    const resolved = path.resolve(override.trim());
    return fs.existsSync(resolved) ? resolved : null;
  }
  const fromEnv = process.env.AGENTUP_PRESET_AGENTS_ROOT?.trim();
  if (fromEnv) {
    const resolved = path.resolve(fromEnv);
    if (fs.existsSync(resolved)) return resolved;
  }
  // 开发 / 单测：仓库内 apps/runtime/preset-agents
  const runtimeRoot = findRuntimePresetsRoot();
  if (runtimeRoot) return runtimeRoot;
  return null;
}

export function loadPresetTemplate(
  key: PresetLocalKey,
  presetsRoot?: string,
): PresetTemplate | null {
  const root = resolvePresetsRoot(presetsRoot);
  if (!root) return null;

  const bundledDir = path.join(root, key);
  const bundledPreset = path.join(bundledDir, "preset.json");
  const bundledPackage = path.join(bundledDir, "package");
  if (!fs.existsSync(bundledPreset) || !fs.existsSync(bundledPackage)) return null;
  return templateFromDir(key, bundledDir, bundledPackage, path.join(bundledDir, "avatar.png"));
}

function templateFromDir(
  key: PresetLocalKey,
  metaDir: string,
  packageRoot: string,
  avatarPath: string,
): PresetTemplate | null {
  const fallbackId = PRESET_LOCAL_AGENT_IDS[key];
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(metaDir, "preset.json"), "utf8")) as {
      preset_key?: string;
      agent_id?: string;
      template_version?: number;
    };
    if (raw.preset_key && raw.preset_key !== key) return null;
    const agentId =
      typeof raw.agent_id === "string" && isLocalAgentId(raw.agent_id.trim())
        ? raw.agent_id.trim()
        : fallbackId;
    let templateVersion = 1;
    if (
      typeof raw.template_version === "number" &&
      Number.isInteger(raw.template_version) &&
      raw.template_version >= 1
    ) {
      templateVersion = raw.template_version;
    }
    return {
      key,
      agentId,
      templateVersion,
      packageRoot,
      ...(fs.existsSync(avatarPath) ? { avatarPath } : {}),
    };
  } catch {
    return null;
  }
}

async function seedPresetAgent(
  userDataRoot: string,
  userId: string,
  template: PresetTemplate,
  locale: UiLocale,
): Promise<{ agentId: string }> {
  // 同固定 id 已在盘上：调用方应已跳过；此处再防一次
  if (localAgentExists(userDataRoot, userId, template.agentId)) {
    return { agentId: template.agentId };
  }

  const name = t(`preset.${template.key}.name`, locale);
  const role = t(`preset.${template.key}.role`, locale);
  const background = t(`preset.${template.key}.background`, locale);
  const rules = readAgentsMdFromPackage(template.packageRoot);
  const skillPaths = listSkillDirs(template.packageRoot);
  const avatarDataUrl = template.avatarPath ? avatarFileToDataUrl(template.avatarPath) : undefined;

  const card = await createLocalAgent(
    userDataRoot,
    userId,
    {
      agentId: template.agentId,
      name,
      role,
      background,
      rules,
      ...(skillPaths.length ? { skillPaths } : {}),
      ...(avatarDataUrl ? { avatarDataUrl } : {}),
      presetKey: template.key,
    },
    locale,
  );

  const files = readPackageSurface(template.packageRoot, { onSymlink: "skip" });
  applyLocalAgentPackageFiles(userDataRoot, userId, card.agentId, files, locale);
  return { agentId: card.agentId };
}

function refreshPresetAgent(
  userDataRoot: string,
  userId: string,
  agentId: string,
  template: PresetTemplate,
  locale: UiLocale,
): void {
  const files = readPackageSurface(template.packageRoot, { onSymlink: "skip" });
  applyLocalAgentPackageFiles(userDataRoot, userId, agentId, files, locale);
  if (template.avatarPath) {
    try {
      replaceLocalAgentAvatarFile(userDataRoot, userId, agentId, template.avatarPath, locale);
    } catch {
      // 头像替换失败不阻断升版
    }
  }
}

function localAgentExists(userDataRoot: string, userId: string, agentId: string): boolean {
  try {
    const root = localAgentRoot(userDataRoot, userId, agentId);
    return fs.existsSync(path.join(root, "instance.json"));
  } catch {
    return false;
  }
}

function rewriteInstanceAgentId(agentRoot: string, userId: string, agentId: string): void {
  const file = path.join(agentRoot, "instance.json");
  if (!fs.existsSync(file)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    parsed.user_id = userId;
    parsed.agent_id = agentId;
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(parsed, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch {
    // ignore
  }
}

function listPresetAgentsOnDisk(
  userDataRoot: string,
  userId: string,
): Array<{ key: PresetLocalKey; agentId: string; createdAt: string }> {
  const parent = path.join(userDataRoot, "users", userId, "agents");
  if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) return [];
  const result: Array<{ key: PresetLocalKey; agentId: string; createdAt: string }> = [];
  for (const name of fs.readdirSync(parent)) {
    if (!isLocalAgentId(name)) continue;
    const agentRoot = path.join(parent, name);
    const meta = readPresetMetaFromInstance(agentRoot);
    if (!meta) continue;
    result.push({ key: meta.key, agentId: name, createdAt: meta.createdAt });
  }
  return result;
}

function readPresetKeyFromInstance(agentRoot: string): PresetLocalKey | null {
  return readPresetMetaFromInstance(agentRoot)?.key ?? null;
}

function readPresetMetaFromInstance(
  agentRoot: string,
): { key: PresetLocalKey; createdAt: string } | null {
  const file = path.join(agentRoot, "instance.json");
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const value = parsed as Record<string, unknown>;
    if (value.kind !== "local") return null;
    const key = typeof value.preset_key === "string" ? value.preset_key.trim() : "";
    if (!isPresetLocalKey(key)) return null;
    const createdAt =
      typeof value.created_at === "string" && value.created_at.trim()
        ? value.created_at.trim()
        : "9999-12-31T00:00:00.000Z";
    return { key, createdAt };
  } catch {
    return null;
  }
}

function readAgentsMdFromPackage(packageRoot: string): string {
  const file = path.join(packageRoot, "AGENTS.md");
  if (!fs.existsSync(file)) return "";
  return fs.readFileSync(file, "utf8").trim();
}

function listSkillDirs(packageRoot: string): string[] {
  const skillsRoot = path.join(packageRoot, "skills");
  if (!fs.existsSync(skillsRoot) || !fs.statSync(skillsRoot).isDirectory()) return [];
  return fs
    .readdirSync(skillsRoot)
    .map((name) => path.join(skillsRoot, name))
    .filter((dir) => fs.existsSync(path.join(dir, "SKILL.md")));
}

function avatarFileToDataUrl(filePath: string): string | undefined {
  try {
    const bytes = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const mime =
      ext === ".png"
        ? "image/png"
        : ext === ".jpg" || ext === ".jpeg"
          ? "image/jpeg"
          : ext === ".webp"
            ? "image/webp"
            : null;
    if (!mime) return undefined;
    return `data:${mime};base64,${bytes.toString("base64")}`;
  } catch {
    return undefined;
  }
}

function ledgerPath(userDataRoot: string, userId: string): string {
  return path.join(userDataRoot, "users", userId, "presets.json");
}

function readLedger(userDataRoot: string, userId: string): PresetLedger {
  const file = ledgerPath(userDataRoot, userId);
  if (!fs.existsSync(file)) return { presets: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { presets: {} };
    const presetsRaw = (parsed as { presets?: unknown }).presets;
    if (!presetsRaw || typeof presetsRaw !== "object" || Array.isArray(presetsRaw)) {
      return { presets: {} };
    }
    const presets: PresetLedger["presets"] = {};
    for (const key of PRESET_LOCAL_KEYS) {
      const row = (presetsRaw as Record<string, unknown>)[key];
      if (!row || typeof row !== "object" || Array.isArray(row)) continue;
      const record = row as Record<string, unknown>;
      const templateVersion =
        typeof record.templateVersion === "number" &&
        Number.isInteger(record.templateVersion) &&
        record.templateVersion >= 1
          ? record.templateVersion
          : 1;
      const agentId =
        typeof record.agentId === "string" && record.agentId.trim()
          ? record.agentId.trim()
          : undefined;
      const dismissed = record.dismissed === true;
      presets[key] = {
        templateVersion,
        ...(agentId ? { agentId } : {}),
        ...(dismissed ? { dismissed: true } : {}),
      };
    }
    return { presets };
  } catch {
    return { presets: {} };
  }
}

function writeLedger(userDataRoot: string, userId: string, ledger: PresetLedger): void {
  const file = ledgerPath(userDataRoot, userId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
}

/** 从本文件位置向上找 apps/runtime/preset-agents。 */
function findRuntimePresetsRoot(): string | null {
  try {
    let dir = path.dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 10; i += 1) {
      const candidate = path.join(dir, "preset-agents");
      if (fs.existsSync(path.join(candidate, "browser-assistant", "preset.json"))) {
        return candidate;
      }
      const nested = path.join(dir, "apps", "runtime", "preset-agents");
      if (fs.existsSync(path.join(nested, "browser-assistant", "preset.json"))) {
        return nested;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // ignore
  }
  return null;
}
