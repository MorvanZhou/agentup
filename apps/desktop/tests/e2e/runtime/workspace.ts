import type { Route } from "@playwright/test";

import { json } from "./http";

export type WorkspaceNode =
  | { kind: "dir"; children: Record<string, WorkspaceNode> }
  | { kind: "file"; text: string };

export function matchWorkspace(pathname: string): { personal: boolean; agentId: string; action?: string } | undefined {
  const personal = pathname.match(/^\/personal-assistant\/workspace(?:\/(file|rename|absolute))?$/);
  if (personal) return { personal: true, agentId: "", action: personal[1] };
  const agent = pathname.match(/^\/agents\/([^/]+)\/workspace(?:\/(file|rename|absolute))?$/);
  if (!agent) return undefined;
  return { personal: false, agentId: decodeURIComponent(agent[1] ?? ""), action: agent[2] };
}

export function seedWorkspace(): WorkspaceNode {
  return {
    kind: "dir",
    children: {
      ".pi": { kind: "dir", children: { "SYSTEM.md": { kind: "file", text: "hidden" } } },
      WORK: { kind: "dir", children: { "scratch.ts": { kind: "file", text: "temp" } } },
      ATTACHMENTS: { kind: "dir", children: {} },
      ARTIFACT: {
        kind: "dir",
        children: {
          "note.txt": { kind: "file", text: "门诊记录" },
          reports: { kind: "dir", children: {} },
        },
      },
    },
  };
}

export function workspaceTree(trees: Map<string, WorkspaceNode>, key: string): WorkspaceNode {
  const existing = trees.get(key);
  if (existing) return existing;
  const created = seedWorkspace();
  trees.set(key, created);
  return created;
}

export function splitWorkspacePath(relative: string): string[] | null {
  if (relative.includes("\\") || relative.startsWith("/") || relative.includes("\0")) return null;
  const parts = relative.split("/").filter((part) => part.length > 0);
  if (parts.some((part) => part === "." || part === "..")) return null;
  if (parts[0] === ".pi" || parts[0] === "WORK") return null;
  return parts;
}

export function workspaceNode(root: WorkspaceNode, parts: string[]): WorkspaceNode | undefined {
  let current = root;
  for (const part of parts) {
    if (current.kind !== "dir") return undefined;
    const next = current.children[part];
    if (!next) return undefined;
    current = next;
  }
  return current;
}

export function handleWorkspace(
  route: Route,
  method: string,
  action: string | undefined,
  trees: Map<string, WorkspaceNode>,
  key: string,
  url: URL,
  body: unknown,
): Promise<void> {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const relative =
    method === "GET" || method === "DELETE"
      ? (url.searchParams.get("path") ?? "")
      : typeof record.path === "string"
        ? record.path
        : null;
  if (relative === null) return json(route, 400, { error: "路径无效" });
  const parts = splitWorkspacePath(relative);
  if (!parts) return json(route, 400, { error: "路径无效" });
  const root = workspaceTree(trees, key);
  if (!action && method === "GET") {
    const node = workspaceNode(root, parts);
    if (!node || node.kind !== "dir") return json(route, 404, { error: "找不到文件" });
    const entries = Object.entries(node.children)
      .filter(([name]) => !(parts.length === 0 && (name === ".pi" || name === "WORK")))
      .map(([name, child]) => ({
        name,
        kind: child.kind === "dir" ? "dir" : "file",
        size: child.kind === "file" ? Buffer.byteLength(child.text) : 0,
      }))
      .sort((left, right) => {
        if (left.kind !== right.kind) return left.kind === "dir" ? -1 : 1;
        return left.name.localeCompare(right.name, "zh");
      });
    return json(route, 200, { path: parts.join("/"), entries });
  }
  if (!action && method === "POST") {
    if (record.kind !== "file" && record.kind !== "dir") return json(route, 400, { error: "请求无效" });
    if (parts.length === 0) return json(route, 400, { error: "名称无效" });
    const parent = workspaceNode(root, parts.slice(0, -1));
    const name = parts[parts.length - 1] ?? "";
    if (!parent || parent.kind !== "dir") return json(route, 404, { error: "找不到文件" });
    if (parent.children[name]) return json(route, 409, { error: "已经存在" });
    parent.children[name] =
      record.kind === "dir" ? { kind: "dir", children: {} } : { kind: "file", text: "" };
    return json(route, 200, { path: parts.join("/") });
  }
  if (!action && method === "DELETE") {
    if (parts.length === 0) return json(route, 400, { error: "不能删除工作目录" });
    const parent = workspaceNode(root, parts.slice(0, -1));
    const name = parts[parts.length - 1] ?? "";
    if (!parent || parent.kind !== "dir" || !parent.children[name]) return json(route, 404, { error: "找不到文件" });
    delete parent.children[name];
    return json(route, 200, { deleted: true });
  }
  if (action === "file" && method === "GET") {
    const node = workspaceNode(root, parts);
    if (!node || node.kind !== "file") return json(route, 404, { error: "找不到文件" });
    return json(route, 200, {
      path: parts.join("/"),
      kind: "text",
      size: Buffer.byteLength(node.text),
      text: node.text,
    });
  }
  if (action === "file" && method === "PUT") {
    if (typeof record.text !== "string") return json(route, 400, { error: "请求无效" });
    const node = workspaceNode(root, parts);
    if (!node || node.kind !== "file") return json(route, 404, { error: "找不到文件" });
    node.text = record.text;
    return json(route, 200, { path: parts.join("/"), size: Buffer.byteLength(record.text) });
  }
  if (action === "rename" && method === "POST") {
    if (typeof record.name !== "string" || !record.name.trim()) return json(route, 400, { error: "名称无效" });
    if (parts.length === 0) return json(route, 404, { error: "找不到文件" });
    const parent = workspaceNode(root, parts.slice(0, -1));
    const name = parts[parts.length - 1] ?? "";
    const nextName = record.name.trim();
    if (!parent || parent.kind !== "dir" || !parent.children[name]) return json(route, 404, { error: "找不到文件" });
    if (parts.length === 1 && nextName === ".pi") return json(route, 400, { error: "名称无效" });
    if (parent.children[nextName] && nextName !== name) return json(route, 409, { error: "已经存在" });
    const node = parent.children[name];
    if (!node) return json(route, 404, { error: "找不到文件" });
    delete parent.children[name];
    parent.children[nextName] = node;
    const nextParts = [...parts.slice(0, -1), nextName];
    return json(route, 200, { path: nextParts.join("/") });
  }
  if (action === "absolute" && method === "GET") {
    const node = workspaceNode(root, parts);
    if (!node) return json(route, 404, { error: "找不到文件" });
    const prefix =
      key === "personal"
        ? "/tmp/agentup/users/patient-a/personal-assistant/cwd"
        : `/tmp/agentup/users/patient-a/agents/${key}/cwd`;
    return json(route, 200, { path: parts.length ? `${prefix}/${parts.join("/")}` : prefix });
  }
  return json(route, 404, { error: "没有这个接口" });
}
