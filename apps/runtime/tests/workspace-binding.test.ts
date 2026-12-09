import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import type { Visit } from "../src/package/sync.js";
import { createFsGuardExtension } from "../src/session/tools/fs-guard.js";
import {
  allowedPathsForBinding,
  isBindingReadOnly,
  materializeWorkspaceBinding,
  resolveWorkspaceBinding,
} from "../src/session/workspace/binding.js";

let dataRoot = "";

beforeEach(() => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-ws-binding-"));
});

afterEach(() => {
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

function makeAgentVisit(
  agentId: string,
  opts: { persona?: string; skillName?: string; mcpServerName?: string; projectRoots?: string[] } = {},
): Visit {
  const root = path.join(dataRoot, "users", "u1", "agents", agentId);
  const cwd = path.join(root, "cwd");
  fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
  fs.mkdirSync(path.join(root, ".runtime"), { recursive: true });
  if (opts.persona) {
    fs.writeFileSync(path.join(cwd, ".pi", "SYSTEM.md"), opts.persona, "utf8");
  }
  if (opts.skillName) {
    const skillDir = path.join(cwd, ".pi", "skills", opts.skillName);
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      `---\nname: ${opts.skillName}\ndescription: skill of ${agentId}\n---\nBody for ${agentId}\n`,
      "utf8",
    );
  }
  if (opts.mcpServerName) {
    fs.writeFileSync(
      path.join(cwd, ".pi", "mcp.json"),
      JSON.stringify({ mcpServers: { [opts.mcpServerName]: { url: `http://127.0.0.1/${opts.mcpServerName}` } } }),
      "utf8",
    );
  }
  fs.writeFileSync(
    path.join(root, "instance.json"),
    JSON.stringify({
      user_id: "u1",
      agent_id: agentId,
      ...(opts.projectRoots ? { project_roots: opts.projectRoots } : {}),
    }),
    "utf8",
  );
  return {
    userId: "u1",
    agentId,
    kind: "agent",
    root,
    packageVersion: 1,
    packageDigest: `digest-${agentId}`,
    tools: [],
    modelCapabilities: [],
    projectTrust: "granted",
  };
}

function bindFsTools(cwd: string, getAllowed: () => string[], isReadOnly: (p: string) => boolean) {
  const tools = new Map<string, { execute: (id: string, params: Record<string, unknown>) => Promise<unknown> }>();
  const ext = createFsGuardExtension(cwd, getAllowed, { isReadOnly });
  void ext({
    registerTool: (def: { name: string; execute: (id: string, params: Record<string, unknown>) => Promise<unknown> }) => {
      tools.set(def.name, def);
    },
  } as never);
  return tools;
}

it("single keeps native cwd, layout, delivery, and dynamic visit project_roots", () => {
  const mounted = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-single-proj-"));
  try {
    const visit = makeAgentVisit("tax", { persona: "Tax", skillName: "calc-tax", projectRoots: [mounted] });
    const binding = resolveWorkspaceBinding({ mode: "single", visit });
    materializeWorkspaceBinding(binding, { visit, templateId: "codebuddy-sdk" });

    const expectedCwd = path.join(visit.root, "cwd");
    expect(binding.surface).toBe("native");
    expect(binding.processCwd).toBe(expectedCwd);
    expect(binding.packageRoot).toBe(expectedCwd);
    expect(binding.layoutRoot).toBe(expectedCwd);
    expect(binding.deliveryRoot).toBe(expectedCwd);
    expect(binding.agentDir).toBe(path.join(visit.root, ".runtime"));
    expect(binding.sessionDir).toBe(path.join(visit.root, "sessions"));

    const allowed = allowedPathsForBinding(binding, visit);
    expect(allowed).toContain(fs.realpathSync(expectedCwd));
    expect(allowed).toContain(fs.realpathSync(mounted));

    // single-delegation 不带入父/自身挂载项目根
    const childBinding = resolveWorkspaceBinding({
      mode: "single-delegation",
      visit,
      sessionDir: path.join(visit.root, ".runtime", "delegations", "t1", "sessions"),
    });
    expect(allowedPathsForBinding(childBinding, visit)).not.toContain(fs.realpathSync(mounted));
  } finally {
    fs.rmSync(mounted, { recursive: true, force: true });
  }
});

it("group-holder and group-delegation isolate member .pi surfaces while sharing WORK/ARTIFACT and blocking one-to-one cwd", async () => {
  const privateMount = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-grp-priv-mount-"));
  const groupMount = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-grp-shared-mount-"));
  try {
    const memberA = makeAgentVisit("pm", {
      persona: "我是产品经理 A",
      skillName: "write-prd",
      mcpServerName: "prd-mcp",
      projectRoots: [privateMount],
    });
    const memberB = makeAgentVisit("dev", {
      persona: "我是开发工程师 B",
      skillName: "write-code",
      mcpServerName: "code-mcp",
    });
    // 在成员一对一目录放一个敏感文件，验证群会话无法读写
    fs.mkdirSync(path.join(memberA.root, "cwd", "ARTIFACT"), { recursive: true });
    fs.writeFileSync(path.join(memberA.root, "cwd", "ARTIFACT", "private.txt"), "一对一私有内容", "utf8");

    const groupDir = path.join(dataRoot, "users", "u1", ".runtime", "groups", "g-team");
    fs.mkdirSync(groupDir, { recursive: true });
    fs.writeFileSync(path.join(groupDir, "settings.json"), JSON.stringify({ project_roots: [groupMount] }), "utf8");

    const bindingA = resolveWorkspaceBinding({
      mode: "group-holder",
      visit: memberA,
      groupId: "g-team",
      sessionDir: path.join(groupDir, "holders", "pm", "sessions"),
    });
    const bindingB = resolveWorkspaceBinding({
      mode: "group-delegation",
      visit: memberB,
      groupId: "g-team",
      sessionDir: path.join(memberB.root, ".runtime", "delegations", "t1", "sessions"),
    });

    // 多成员并发物化：互不覆盖 .pi / .codebuddy / .opencode
    await Promise.all([
      Promise.resolve().then(() => materializeWorkspaceBinding(bindingA, { visit: memberA, templateId: "codebuddy-sdk" })),
      Promise.resolve().then(() => materializeWorkspaceBinding(bindingB, { visit: memberB, templateId: "opencode-sdk" })),
    ]);

    expect(bindingA.processCwd).toBe(path.join(groupDir, "members", "pm", "cwd"));
    expect(bindingB.processCwd).toBe(path.join(groupDir, "members", "dev", "cwd"));
    expect(bindingA.deliveryRoot).toBe(path.join(groupDir, "workspace"));
    expect(bindingB.deliveryRoot).toBe(path.join(groupDir, "workspace"));

    expect(fs.readFileSync(path.join(bindingA.processCwd, ".pi", "SYSTEM.md"), "utf8")).toBe("我是产品经理 A");
    expect(fs.readFileSync(path.join(bindingB.processCwd, ".pi", "SYSTEM.md"), "utf8")).toBe("我是开发工程师 B");
    expect(fs.existsSync(path.join(bindingA.processCwd, ".codebuddy", "skills", "write-prd", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(bindingA.processCwd, ".codebuddy", "skills", "write-code"))).toBe(false);
    expect(fs.existsSync(path.join(bindingB.processCwd, ".opencode", "skills", "write-code", "SKILL.md"))).toBe(true);

    const toolsA = bindFsTools(
      bindingA.processCwd,
      () => allowedPathsForBinding(bindingA, memberA),
      (p) => isBindingReadOnly(bindingA, p),
    );
    const writeA = toolsA.get("write")!;
    const readA = toolsA.get("read")!;

    // 相对路径写入 ARTIFACT 落在群共享 workspace，且成员 B 立即可见，不污染一对一目录
    await writeA.execute("c1", { path: "ARTIFACT/spec.md", content: "# PRD v1" });
    expect(fs.readFileSync(path.join(groupDir, "workspace", "ARTIFACT", "spec.md"), "utf8")).toBe("# PRD v1");
    expect(fs.readFileSync(path.join(bindingB.processCwd, "ARTIFACT", "spec.md"), "utf8")).toBe("# PRD v1");
    expect(fs.existsSync(path.join(memberA.root, "cwd", "ARTIFACT", "spec.md"))).toBe(false);

    // 可读技能正文，但不可写回运行包技能文件
    const skillRes = await readA.execute("c2", { path: ".pi/skills/write-prd/SKILL.md" });
    expect(JSON.stringify(skillRes)).toContain("Body for pm");
    await expect(
      writeA.execute("c3", { path: ".pi/skills/write-prd/SKILL.md", content: "hacked" }),
    ).rejects.toThrow("该目录只读");

    // 群共享 ATTACHMENTS 只读
    fs.writeFileSync(path.join(groupDir, "workspace", "ATTACHMENTS", "input.txt"), "raw", "utf8");
    await expect(
      writeA.execute("c4", { path: "ATTACHMENTS/input.txt", content: "overwrite" }),
    ).rejects.toThrow("该目录只读");

    // 禁止访问成员一对一私有 cwd 与私人挂载
    await expect(
      readA.execute("c5", { path: path.join(memberA.root, "cwd", "ARTIFACT", "private.txt") }),
    ).rejects.toThrow("路径超出允许范围");
    await expect(
      writeA.execute("c6", { path: path.join(memberA.root, "cwd", "ARTIFACT", "leak.txt"), content: "no" }),
    ).rejects.toThrow("路径超出允许范围");

    const allowedA = allowedPathsForBinding(bindingA, memberA);
    expect(allowedA).toContain(fs.realpathSync(groupMount));
    expect(allowedA).not.toContain(fs.realpathSync(privateMount));
  } finally {
    fs.rmSync(privateMount, { recursive: true, force: true });
    fs.rmSync(groupMount, { recursive: true, force: true });
  }
});

it("schedule run workspace does not materialize the agent .pi package", async () => {
  const privateMount = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-sched-priv-mount-"));
  try {
    const visit = makeAgentVisit("weather", {
      persona: "你是天气播报员",
      skillName: "check-rain",
      mcpServerName: "weather-api",
      projectRoots: [privateMount],
    });
    const runRoot = path.join(dataRoot, "users", "u1", ".runtime", "schedules", "sch01", "runs", "run01");
    const runWorkspace = path.join(runRoot, "workspace");
    const runSessions = path.join(runRoot, "sessions");

    const binding = resolveWorkspaceBinding({
      mode: "schedule",
      visit,
      scheduleRun: { workspaceDir: runWorkspace, sessionDir: runSessions },
    });
    materializeWorkspaceBinding(binding, { visit, templateId: "codebuddy-sdk" });

    expect(binding.surface).toBe("task-runner");
    expect(binding.processCwd).toBe(runWorkspace);
    expect(binding.packageRoot).toBe(runWorkspace);
    expect(binding.layoutRoot).toBe(runWorkspace);
    expect(binding.deliveryRoot).toBe(runWorkspace);
    expect(binding.sessionDir).toBe(runSessions);
    expect(binding.agentDir).toBe(path.join(runSessions, ".agent"));

    // 不把 Agent 包的 .pi 拷进 run，包内技能与 mcp 保持原样
    expect(fs.existsSync(path.join(runWorkspace, ".pi"))).toBe(false);
    expect(fs.readFileSync(path.join(visit.root, "cwd", ".pi", "mcp.json"), "utf8")).toContain("weather-api");
    expect(fs.existsSync(path.join(visit.root, "cwd", ".pi", "skills", "check-rain", "SKILL.md"))).toBe(true);

    const tools = bindFsTools(
      binding.processCwd,
      () => allowedPathsForBinding(binding, visit),
      (p) => isBindingReadOnly(binding, p),
    );
    const write = tools.get("write")!;

    await write.execute("s1", { path: "ARTIFACT/daily.md", content: "今日晴" });
    expect(fs.readFileSync(path.join(runWorkspace, "ARTIFACT", "daily.md"), "utf8")).toBe("今日晴");
    expect(fs.existsSync(path.join(visit.root, "cwd", "ARTIFACT", "daily.md"))).toBe(false);

    // 不可写一对一目录、不可写包内技能、不继承一对一挂载根
    await expect(
      write.execute("s2", { path: path.join(visit.root, "cwd", "ARTIFACT", "leak.md"), content: "x" }),
    ).rejects.toThrow("路径超出允许范围");
    await expect(
      write.execute("s3", { path: path.join(visit.root, "cwd", ".pi", "skills", "check-rain", "SKILL.md"), content: "tamper" }),
    ).rejects.toThrow("路径超出允许范围");
    expect(allowedPathsForBinding(binding, visit)).not.toContain(fs.realpathSync(privateMount));
  } finally {
    fs.rmSync(privateMount, { recursive: true, force: true });
  }
});
