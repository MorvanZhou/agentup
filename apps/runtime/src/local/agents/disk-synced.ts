import fs from "node:fs";
import path from "node:path";

import { isLocalAgentId } from "./local-agent.js";

const AGENT_ID = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;

/** 本机已投影的市场 Agent（跳过 loc-*）。控制面不可达时侧栏 / 委托发现共用。 */
export type DiskSyncedAgent = {
  agentId: string;
  name: string;
  role: string;
  background: string;
  remark: string;
  packageVersion: number;
  packageDigest: string;
  systemText?: string;
  /** `.runtime/AGENTS.md`（缺则 `cwd/.pi/AGENTS.md`）；检索打分用。 */
  agentsText?: string;
};

/**
 * 扫 `users/<uid>/agents/<id>/`：有 instance.json 且非 local 的视为已招募投影。
 * 名片 name/role 只读 instance（sync / 拉列表写入），不从 SYSTEM.md 猜。
 */
export function listDiskSyncedAgents(userDataRoot: string, userId: string): DiskSyncedAgent[] {
  if (!userId || userId === "." || userId === ".." || /[/\\\u0000]/.test(userId)) return [];
  const root = path.join(userDataRoot, "users", userId, "agents");
  if (!fs.existsSync(root)) return [];
  const result: DiskSyncedAgent[] = [];
  for (const agentId of fs.readdirSync(root)) {
    if (!AGENT_ID.test(agentId) || isLocalAgentId(agentId)) continue;
    const agentRoot = path.join(root, agentId);
    const instancePath = path.join(agentRoot, "instance.json");
    if (!fs.existsSync(instancePath)) continue;
    let stored: Record<string, unknown> = {};
    try {
      stored = JSON.parse(fs.readFileSync(instancePath, "utf8")) as Record<string, unknown>;
    } catch {
      stored = {};
    }
    if (stored.kind === "local") continue;
    const systemPath = path.join(agentRoot, "cwd", ".pi", "SYSTEM.md");
    const systemText = fs.existsSync(systemPath)
      ? fs.readFileSync(systemPath, "utf8").trim()
      : "";
    const agentsText = readAgentsText(agentRoot);
    const name = typeof stored.name === "string" ? stored.name.trim() : "";
    const role = typeof stored.role === "string" ? stored.role.trim() : "";
    const background =
      typeof stored.background === "string"
        ? stored.background.trim()
        : typeof stored.summary === "string"
          ? stored.summary.trim()
          : "";
    const packageVersion =
      typeof stored.package_version === "number" &&
      Number.isInteger(stored.package_version) &&
      stored.package_version >= 1
        ? stored.package_version
        : 1;
    const packageDigest =
      typeof stored.package_digest === "string" && stored.package_digest.trim()
        ? stored.package_digest.trim()
        : `disk-${agentId}`;
    const remark =
      typeof stored.remark === "string" && stored.remark.trim() ? stored.remark.trim() : "";
    result.push({
      agentId,
      name,
      role,
      background,
      remark,
      packageVersion,
      packageDigest,
      ...(systemText ? { systemText } : {}),
      ...(agentsText ? { agentsText } : {}),
    });
  }
  return result;
}

export type ProjectedAgentCardPatch = {
  name?: string;
  role?: string;
  background?: string;
  remark?: string;
};

/**
 * 把控制面名片字段写回已投影的 instance.json（不改包版本）。
 * Desktop 拉 /agents、改备注时调用，供离线 / 远程 list_visits 读正名。
 */
export function patchProjectedAgentCard(
  userDataRoot: string,
  userId: string,
  agentId: string,
  patch: ProjectedAgentCardPatch,
): boolean {
  if (!userId || !agentId || isLocalAgentId(agentId)) return false;
  if (!AGENT_ID.test(agentId) || /[/\\\u0000]/.test(userId)) return false;
  const instancePath = path.join(userDataRoot, "users", userId, "agents", agentId, "instance.json");
  if (!fs.existsSync(instancePath)) return false;
  let stored: Record<string, unknown>;
  try {
    stored = JSON.parse(fs.readFileSync(instancePath, "utf8")) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (stored.kind === "local") return false;
  let changed = false;
  const next = { ...stored };
  for (const key of ["name", "role", "background", "remark"] as const) {
    if (patch[key] === undefined) continue;
    const value = patch[key]!.trim();
    const previous = typeof next[key] === "string" ? (next[key] as string).trim() : "";
    if (key === "remark") {
      if (!value) {
        if (key in next) {
          delete next[key];
          changed = true;
        }
        continue;
      }
    }
    if (value && value !== previous) {
      next[key] = value;
      changed = true;
    }
  }
  if (!changed) return false;
  const temporary = `${instancePath}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, instancePath);
  return true;
}

/** Pi 加载的是 agentDir；包投影也留在 cwd/.pi。两处都没有则空。 */
function readAgentsText(agentRoot: string): string {
  const runtimeFile = path.join(agentRoot, ".runtime", "AGENTS.md");
  const piFile = path.join(agentRoot, "cwd", ".pi", "AGENTS.md");
  const file = fs.existsSync(runtimeFile) ? runtimeFile : piFile;
  if (!fs.existsSync(file)) return "";
  return fs.readFileSync(file, "utf8").trim();
}
