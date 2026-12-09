import fs from "node:fs";
import path from "node:path";

import type { Visit } from "../../package/sync.js";
import type { ExecutionMode } from "../context/mode.js";
import { userDataRootFromVisit } from "../context/user-data-root.js";
import { linkSkillDir, syncSkillsProject } from "../external/skills-project.js";
import {
  ensureGroupWorkspace,
  groupDirPath,
  isGroupWorkspaceReadOnly,
  type GroupWorkspace,
} from "../group/workspace.js";
import { isSafeSkillName } from "../../package/validate.js";
import { AGENTUP_META_DIR, ATTACHMENTS_DIR, ARTIFACT_DIR, ensureCwdLayout, WORK_DIR } from "./cwd-layout.js";
import { isInside, readProjectRoots, resolveAllowedRoots } from "./project-roots.js";

const SAFE_ID = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;

/** 需要在物化表面拷贝进 `.pi/` 的包级单文件（修改不回写运行包）。 */
const PACKAGE_SURFACE_FILES = ["mcp.json", "SYSTEM.md", "AGENTS.md", "settings.json"] as const;

export type WorkspaceSurfaceMode =
  | "native"
  | "materialize-run"
  | "materialize-group-member"
  /** 任务模型跑：空白 run 目录，不物化 Agent .pi。 */
  | "task-runner";

export type WorkspaceRootAccess = "readwrite" | "readonly";

export type WorkspaceRootRole = "primary" | "shared" | "project" | "package";

export type ProjectRootsSource = "visit" | "group" | "none";

export type WorkspaceRootEntry = {
  path: string;
  access: WorkspaceRootAccess;
  role: WorkspaceRootRole;
};

export type WorkspaceRecipe = {
  surface: WorkspaceSurfaceMode;
  projectRootsFrom: ProjectRootsSource;
};

/** 顶层挂载配方表：新增执行场景只需在此声明角色关系。 */
export const WORKSPACE_RECIPES: Record<ExecutionMode, WorkspaceRecipe> = {
  single: {
    surface: "native",
    projectRootsFrom: "visit",
  },
  "single-delegation": {
    surface: "native",
    projectRootsFrom: "none",
  },
  "group-holder": {
    surface: "materialize-group-member",
    projectRootsFrom: "group",
  },
  "group-delegation": {
    surface: "materialize-group-member",
    projectRootsFrom: "group",
  },
  schedule: {
    surface: "task-runner",
    projectRootsFrom: "none",
  },
};

export type ScheduleRunPaths = {
  workspaceDir: string;
  sessionDir: string;
};

export type ResolveWorkspaceBindingInput = {
  mode: ExecutionMode;
  visit: Visit;
  groupId?: string;
  sessionDir?: string;
  scheduleRun?: ScheduleRunPaths;
};

export type WorkspaceBinding = {
  mode: ExecutionMode;
  /** 进程 / Pi / SDK 主工作目录（普通相对路径解析基准） */
  processCwd: string;
  /** 运行包权威根（含真实 .pi）：visit.root/cwd */
  packageRoot: string;
  /** 真实三分目录 ATTACHMENTS/WORK/ARTIFACT 所在根 */
  layoutRoot: string;
  /** 产物扫描 / present_preview / complete_group_task 语义根 */
  deliveryRoot: string;
  sessionDir: string;
  /** Pi agentDir：统一共用 visit.root/.runtime */
  agentDir: string;
  surface: WorkspaceSurfaceMode;
  projectRootsFrom: ProjectRootsSource;
  groupId?: string;
  groupWorkspace?: GroupWorkspace;
  groupProjectDir?: string;
  /** 静态根（不含运行时动态读取的用户 project_roots） */
  staticRoots: WorkspaceRootEntry[];
};

/** 群内单成员独立执行根：`users/<uid>/.runtime/groups/<gid>/members/<agentId>/cwd`。 */
export function groupMemberCwd(
  userDataRoot: string,
  userId: string,
  groupId: string,
  agentId: string,
): string {
  if (!SAFE_ID.test(agentId)) {
    throw new Error("非法的成员 ID");
  }
  const groupDir = groupDirPath(userDataRoot, userId, groupId);
  const memberCwd = path.resolve(groupDir, "members", agentId, "cwd");
  if (!isInside(groupDir, memberCwd)) {
    throw new Error("非法的成员目录");
  }
  return memberCwd;
}

export function resolveWorkspaceBinding(input: ResolveWorkspaceBindingInput): WorkspaceBinding {
  const { mode, visit } = input;
  const recipe = WORKSPACE_RECIPES[mode];
  const packageRoot = path.join(visit.root, "cwd");
  const agentDir = path.join(visit.root, ".runtime");
  const readonlyPackageRoots = collectReadonlyPackageRoots(visit, packageRoot);

  if (recipe.surface === "materialize-group-member") {
    const groupId = input.groupId?.trim();
    if (!groupId) {
      // 防御性回退：缺少 groupId 时不暴露成员私有挂载，仅给隔离空路径语义
      const fallbackCwd = packageRoot;
      return {
        mode,
        processCwd: fallbackCwd,
        packageRoot,
        layoutRoot: fallbackCwd,
        deliveryRoot: fallbackCwd,
        sessionDir: input.sessionDir?.trim() || path.join(visit.root, "sessions"),
        agentDir,
        surface: "native",
        projectRootsFrom: "none",
        staticRoots: [{ path: fallbackCwd, access: "readwrite", role: "primary" }],
      };
    }
    const userDataRoot = userDataRootFromVisit(visit);
    const groupWorkspace = ensureGroupWorkspace(userDataRoot, visit.userId, groupId);
    const groupProjectDir = groupDirPath(userDataRoot, visit.userId, groupId);
    const processCwd = groupMemberCwd(userDataRoot, visit.userId, groupId, visit.agentId);
    const sessionDir =
      input.sessionDir?.trim() || path.join(groupProjectDir, "holders", visit.agentId, "sessions");
    return {
      mode,
      processCwd,
      packageRoot,
      layoutRoot: groupWorkspace.root,
      deliveryRoot: groupWorkspace.root,
      sessionDir,
      agentDir,
      surface: recipe.surface,
      projectRootsFrom: recipe.projectRootsFrom,
      groupId,
      groupWorkspace,
      groupProjectDir,
      staticRoots: [
        { path: processCwd, access: "readwrite", role: "primary" },
        { path: groupWorkspace.root, access: "readwrite", role: "shared" },
        ...readonlyPackageRoots,
      ],
    };
  }

  if (recipe.surface === "materialize-run" || recipe.surface === "task-runner") {
    if (!input.scheduleRun?.workspaceDir || !input.scheduleRun?.sessionDir) {
      throw new Error("schedule 模式必须提供 scheduleRun 工作区与会话目录");
    }
    const processCwd = path.resolve(input.scheduleRun.workspaceDir);
    const sessionDir = path.resolve(input.scheduleRun.sessionDir);
    // task-runner 的包根与 agentDir 都在本次 run 内，不指向任何 Agent / 私人助理包
    const hostPackageRoot = recipe.surface === "task-runner" ? processCwd : packageRoot;
    const hostAgentDir =
      recipe.surface === "task-runner" ? path.join(sessionDir, ".agent") : agentDir;
    return {
      mode,
      processCwd,
      packageRoot: hostPackageRoot,
      layoutRoot: processCwd,
      deliveryRoot: processCwd,
      sessionDir,
      agentDir: hostAgentDir,
      surface: recipe.surface,
      projectRootsFrom: recipe.projectRootsFrom,
      ...(input.groupId ? { groupId: input.groupId } : {}),
      staticRoots:
        recipe.surface === "task-runner"
          ? [{ path: processCwd, access: "readwrite", role: "primary" }]
          : [
              { path: processCwd, access: "readwrite", role: "primary" },
              ...readonlyPackageRoots,
            ],
    };
  }

  const sessionDir = input.sessionDir?.trim() || path.join(visit.root, "sessions");
  return {
    mode,
    processCwd: packageRoot,
    packageRoot,
    layoutRoot: packageRoot,
    deliveryRoot: packageRoot,
    sessionDir,
    agentDir,
    surface: "native",
    projectRootsFrom: recipe.projectRootsFrom,
    staticRoots: [{ path: packageRoot, access: "readwrite", role: "primary" }],
  };
}

/** 按 binding 读取当前生效的用户挂载项目目录（每次工具调用现读盘，UI 挂载后即刻生效）。 */
export function sessionProjectRootsForBinding(binding: WorkspaceBinding, visit: Visit): string[] {
  if (binding.projectRootsFrom === "visit") {
    return readProjectRoots(visit.root, visit.kind === "personal" ? "personal" : "agent");
  }
  if (binding.projectRootsFrom === "group" && binding.groupProjectDir) {
    return readProjectRoots(binding.groupProjectDir, "group");
  }
  return [];
}

/** 返回完整根列表（静态根 + 动态项目挂载）。 */
export function resolveBindingRootEntries(
  binding: WorkspaceBinding,
  visit: Visit,
  projectRootsOverride?: string[],
): WorkspaceRootEntry[] {
  const dynamicRoots = projectRootsOverride ?? sessionProjectRootsForBinding(binding, visit);
  return [
    ...binding.staticRoots,
    ...dynamicRoots.map((dir) => ({
      path: dir,
      access: "readwrite" as const,
      role: "project" as const,
    })),
  ];
}

/** 供 fs-guard 使用的全部允许访问绝对路径（含只读包技能根，写入由 isBindingReadOnly 拦截）。 */
export function allowedPathsForBinding(
  binding: WorkspaceBinding,
  visit: Visit,
  projectRootsOverride?: string[],
): string[] {
  const entries = resolveBindingRootEntries(binding, visit, projectRootsOverride);
  const [first, ...rest] = entries.map((entry) => entry.path);
  if (!first) return [];
  return resolveAllowedRoots(first, rest);
}

/** 供 SDK 外部上下文使用的可读写目录（不含只读包内部 `.pi` 根）。 */
export function writablePathsForBinding(
  binding: WorkspaceBinding,
  visit: Visit,
  projectRootsOverride?: string[],
): string[] {
  const entries = resolveBindingRootEntries(binding, visit, projectRootsOverride).filter(
    (entry) => entry.access === "readwrite",
  );
  const [first, ...rest] = entries.map((entry) => entry.path);
  if (!first) return [];
  return resolveAllowedRoots(first, rest);
}

/** 供 handleProjectMountGate 使用的额外受信根（避免读技能链或群共享目录误触发挂载提议）。 */
export function trustedMountPathsForBinding(binding: WorkspaceBinding): string[] {
  return binding.staticRoots
    .filter((entry) => entry.role !== "primary")
    .map((entry) => entry.path);
}

/** 判断目标路径在当前 binding 下是否只读（含群 ATTACHMENTS 与经 symlink 解析进包目录的路径）。 */
export function isBindingReadOnly(binding: WorkspaceBinding, candidatePath: string): boolean {
  const absolute = path.resolve(binding.processCwd, candidatePath);
  const resolvedReal = resolveRealWithMissingTail(absolute);

  if (binding.groupWorkspace) {
    const attachmentsReal =
      safeRealpath(binding.groupWorkspace.attachments) ?? path.resolve(binding.groupWorkspace.attachments);
    if (
      isGroupWorkspaceReadOnly(binding.groupWorkspace, absolute) ||
      isInside(attachmentsReal, resolvedReal)
    ) {
      return true;
    }
  }

  for (const entry of binding.staticRoots) {
    if (entry.access !== "readonly") continue;
    const rootReal = safeRealpath(entry.path) ?? path.resolve(entry.path);
    if (isInside(rootReal, resolvedReal)) {
      return true;
    }
  }
  return false;
}

/**
 * 物化工作区表面：
 * - native：确保三分目录 + syncSkillsProject
 * - materialize-group-member：成员沙箱物化 .pi + 链接群共享三分目录 + syncSkillsProject
 * - materialize-run：run 空白三分目录 + 物化 .pi + syncSkillsProject
 * - task-runner：只建 run 三分目录，不物化 Agent .pi、不同步运行包技能
 */
export function materializeWorkspaceBinding(
  binding: WorkspaceBinding,
  options: { visit: Visit; templateId: string },
): { skillsProjectRel?: string } {
  fs.mkdirSync(binding.layoutRoot, { recursive: true });
  ensureCwdLayout(binding.layoutRoot);
  fs.mkdirSync(binding.processCwd, { recursive: true });

  if (binding.surface === "materialize-group-member" && binding.groupWorkspace) {
    ensureDirectoryLink(binding.groupWorkspace.attachments, path.join(binding.processCwd, ATTACHMENTS_DIR));
    ensureDirectoryLink(binding.groupWorkspace.work, path.join(binding.processCwd, WORK_DIR));
    ensureDirectoryLink(binding.groupWorkspace.artifact, path.join(binding.processCwd, ARTIFACT_DIR));
    const sharedMeta = path.join(binding.groupWorkspace.root, AGENTUP_META_DIR);
    const localMeta = path.join(binding.processCwd, AGENTUP_META_DIR);
    if (process.platform !== "win32" || fs.existsSync(sharedMeta)) {
      ensureDirectoryLink(sharedMeta, localMeta);
    }
    materializePackageSurface(binding.processCwd, binding.packageRoot);
  } else if (binding.surface === "materialize-run") {
    materializePackageSurface(binding.processCwd, binding.packageRoot);
  }

  // 模型任务跑不挂 Agent 包，也不把 visit 上的技能投影进 run
  if (binding.surface === "task-runner") {
    return {};
  }

  const projected = syncSkillsProject({
    cwd: binding.processCwd,
    templateId: options.templateId,
    visit: options.visit,
    userDataRoot: userDataRootFromVisit(options.visit),
  });
  return projected.rel ? { skillsProjectRel: projected.rel } : {};
}

/**
 * 在目标 cwd 下建真实 `.pi/` 目录（绝不把整个 `.pi` 软链回包），
 * 拷贝小型元数据文件，并将技能按目录级 junction/symlink 挂到权威包。
 */
export function materializePackageSurface(targetCwd: string, packageRoot: string): void {
  const sourcePi = path.join(packageRoot, ".pi");
  const targetPi = path.join(targetCwd, ".pi");

  // 防御：若目标 .pi 曾被软链，先拆链再建真实目录，防止写穿回运行包
  try {
    if (fs.lstatSync(targetPi).isSymbolicLink()) {
      fs.unlinkSync(targetPi);
    }
  } catch {
    // 尚不存在
  }
  fs.mkdirSync(targetPi, { recursive: true });

  for (const fileName of PACKAGE_SURFACE_FILES) {
    const src = path.join(sourcePi, fileName);
    const dst = path.join(targetPi, fileName);
    try {
      if (fs.lstatSync(dst).isSymbolicLink()) {
        fs.unlinkSync(dst);
      }
    } catch {
      // ignore
    }
    if (fs.existsSync(src) && fs.statSync(src).isFile()) {
      fs.copyFileSync(src, dst);
    } else if (fs.existsSync(dst)) {
      fs.rmSync(dst, { force: true });
    }
  }

  const sourceSkills = path.join(sourcePi, "skills");
  const targetSkills = path.join(targetPi, "skills");
  try {
    if (fs.lstatSync(targetSkills).isSymbolicLink()) {
      fs.unlinkSync(targetSkills);
    }
  } catch {
    // ignore
  }
  fs.mkdirSync(targetSkills, { recursive: true });

  const wantedSkills = new Map<string, string>();
  if (fs.existsSync(sourceSkills) && fs.statSync(sourceSkills).isDirectory()) {
    for (const name of fs.readdirSync(sourceSkills)) {
      if (!isSafeSkillName(name)) continue;
      const skillDir = path.join(sourceSkills, name);
      if (!fs.existsSync(path.join(skillDir, "SKILL.md"))) continue;
      if (!fs.statSync(skillDir).isDirectory()) continue;
      wantedSkills.set(name, safeRealpath(skillDir) ?? path.resolve(skillDir));
    }
  }

  for (const existingName of fs.readdirSync(targetSkills)) {
    if (wantedSkills.has(existingName)) continue;
    const entry = path.join(targetSkills, existingName);
    try {
      if (fs.lstatSync(entry).isSymbolicLink()) {
        fs.unlinkSync(entry);
      }
    } catch {
      // ignore
    }
  }

  for (const [name, realSkillDir] of wantedSkills) {
    ensureDirectoryLink(realSkillDir, path.join(targetSkills, name));
  }
}

function collectReadonlyPackageRoots(visit: Visit, packageRoot: string): WorkspaceRootEntry[] {
  const out: WorkspaceRootEntry[] = [
    { path: path.join(packageRoot, ".pi"), access: "readonly", role: "package" },
  ];
  if (visit.kind === "personal") {
    out.push({ path: path.join(visit.root, "skills"), access: "readonly", role: "package" });
  }
  return out;
}

function ensureDirectoryLink(targetDir: string, linkPath: string): void {
  const resolvedTarget = safeRealpath(targetDir) ?? path.resolve(targetDir);
  try {
    const stat = fs.lstatSync(linkPath);
    if (stat.isSymbolicLink()) {
      const currentTarget = safeRealpath(linkPath);
      if (currentTarget && currentTarget === resolvedTarget) return;
      fs.unlinkSync(linkPath);
    } else if (stat.isDirectory()) {
      // 若曾有空占位目录则替换成链接；非空用户目录保留不动
      if (fs.readdirSync(linkPath).length === 0) {
        fs.rmdirSync(linkPath);
      } else {
        return;
      }
    } else {
      return;
    }
  } catch {
    // linkPath 不存在，直接创建
  }
  linkSkillDir(resolvedTarget, linkPath);
}

function resolveRealWithMissingTail(absolutePath: string): string {
  const direct = safeRealpath(absolutePath);
  if (direct) return direct;
  const tail: string[] = [];
  let cursor = absolutePath;
  for (let i = 0; i < 64; i += 1) {
    const parent = path.dirname(cursor);
    tail.unshift(path.basename(cursor));
    if (parent === cursor) break;
    const parentReal = safeRealpath(parent);
    if (parentReal) {
      return path.join(parentReal, ...tail);
    }
    cursor = parent;
  }
  return absolutePath;
}

function safeRealpath(target: string): string | undefined {
  try {
    return fs.realpathSync(target);
  } catch {
    return undefined;
  }
}
