import type { Request, Route } from "@playwright/test";

import { json } from "../http";
import type { RuntimeDeps } from "../deps";

/** 旧 mock 记录可能只有 scope；筛选和回包都按展示挂靠。 */
function mockSurfaces(item: Record<string, unknown>): Array<Record<string, unknown>> {
  if (Array.isArray(item.linkedSurfaces)) return item.linkedSurfaces as Array<Record<string, unknown>>;
  const sc = item.scope as { type?: string; agentId?: string; groupId?: string } | undefined;
  if (sc?.type === "group" && sc.groupId) return [{ type: "group", groupId: sc.groupId }];
  if (sc?.agentId) return [{ type: "agent", agentId: sc.agentId }];
  return [];
}

function surfacesFromBody(body: Record<string, unknown>): Array<Record<string, unknown>> {
  if (Array.isArray(body.linkedSurfaces)) return body.linkedSurfaces as Array<Record<string, unknown>>;
  return mockSurfaces({ scope: body.scope });
}

/** e2e runtime mock：desktop-pulse 与定时任务 */
export async function trySchedules(
  deps: RuntimeDeps,
  route: Route,
  request: Request,
  path: string,
  url: URL,
): Promise<boolean> {
  // Desktop 已切 /tasks；兼容旧 /schedules mock 路径
  const isTasksApi = path === "/tasks" || path.startsWith("/tasks/");
  const apiPath = isTasksApi ? `/schedules${path.slice("/tasks".length)}` : path;
  const listKey = isTasksApi ? "tasks" : "schedules";
  const itemKey = isTasksApi ? "task" : "schedule";

      // 桌面合并脉冲：attention + fleets + 本机群；busy/HITL 必须跟 mock 回合态对齐。
      if (request.method() === "GET" && path === "/desktop-pulse") {
        // 消费轮：第一轮落盘并打标后整段 wake（勿在首轮 SSE 前 wake，否则旁路 reload 冲掉旧回复）。
        const drainScenarioBusy = deps.options?.prompt === "follow-up-drain";
        const drainTurn = drainScenarioBusy && (deps.firstDrainTurnServed || deps.drainWake);
        if (drainTurn) deps.drainWake = true;
        const recruitedIds = deps.agents.filter((item) => item.recruited).map((item) => item.agent_id);
        const liveBusy = [...deps.busyAgentIds];
        // drain 场景整段标 busy；wakeTurns 回落 liveBusy，避免 recruited 空时编排条消失
        const drainBusyIds = Array.from(new Set([...recruitedIds, ...liveBusy]));
        const busyAgentIds = drainScenarioBusy
          ? drainBusyIds.length > 0
            ? drainBusyIds
            : ["weather"]
          : liveBusy;
        const turnIds = drainScenarioBusy
          ? busyAgentIds
          : liveBusy;
        const wakeTurns = turnIds.map((agentId) => ({
          agent_id: agentId,
          // 首轮落盘后升 wake（orchAria=编排进行中）；Win 上 pulse 偶发仍停在 prompt
          phase: drainTurn || deps.drainWake ? "wake" : "prompt",
          sources: [],
        }));
        await json(route, 200, {
          attention: {
            busy_agent_ids: busyAgentIds,
            busy_turns: wakeTurns,
            approvals: [...deps.pendingApprovals.values()],
            ask_users: [...deps.pendingAskUsers.values()],
            shell_hangs: [],
          },
          delegations: { running: [], unseen: [] },
          background_jobs: { running: [], unseen: [] },
          ...(() => {
            const pulse = {
              runningIds: [] as string[],
              recentFinished: deps.pendingScheduleNotices.splice(
                0,
                deps.pendingScheduleNotices.length,
              ),
            };
            return { tasks: pulse, schedules: pulse };
          })(),
          // 侧栏群列表真正吃的是桌面 pulse（显式 GET /groups 的结果会被 pulse 覆盖）
          groups: deps.groupRooms,
        });
        return true;
      }
      if (apiPath === "/schedules" && request.method() === "GET") {
        const agentFilter = url.searchParams.get("agent_id");
        const groupFilter = url.searchParams.get("group_id");
        const filtered = deps.scheduleRecords.filter((item) => {
          const surfaces = mockSurfaces(item);
          if (agentFilter) {
            return surfaces.some((surface) => surface.type === "agent" && surface.agentId === agentFilter);
          }
          if (groupFilter) {
            return surfaces.some((surface) => surface.type === "group" && surface.groupId === groupFilter);
          }
          return true;
        });
        await json(route, 200, { [listKey]: filtered });
        return true;
      }
      if (apiPath === "/schedules" && request.method() === "POST") {
        const body = request.postDataJSON() as Record<string, unknown>;
        if (body.unattendedAck !== true && body.unattended_ack !== true) {
          await json(route, 400, { error: "必须确认无人值守规则" });
          return true;
        }
        const id = `sch-${deps.scheduleRecords.length + 1}`;
        const files: Array<{ path: string; fullPath: string; size: number }> = [];
        if (Array.isArray(body.workspaceFiles)) {
          for (const item of body.workspaceFiles) {
            const target =
              typeof item === "string"
                ? item.split("/").pop() || item
                : typeof (item as { targetPath?: unknown })?.targetPath === "string"
                  ? String((item as { targetPath: string }).targetPath)
                  : String((item as { sourcePath?: unknown })?.sourcePath ?? "file").split("/").pop() || "file";
            files.push({
              path: target,
              fullPath: `/tmp/schedules/${id}/files/${target}`,
              size: 128,
            });
          }
        }
        if (Array.isArray(body.uploadFiles)) {
          for (const item of body.uploadFiles) {
            if (!item || typeof item !== "object") continue;
            const name = String((item as { name?: unknown }).name ?? "file");
            const b64 = String((item as { contentBase64?: unknown }).contentBase64 ?? "");
            files.push({
              path: name,
              fullPath: `/tmp/schedules/${id}/files/${name}`,
              size: b64 ? Math.max(1, Math.floor((b64.length * 3) / 4)) : 64,
            });
          }
        }
        const proposalKey =
          typeof body.proposalKey === "string" && body.proposalKey.trim()
            ? body.proposalKey.trim()
            : "";
        const created: Record<string, unknown> = {
          id,
          userId: String(body.user_id ?? "patient-a"),
          title: String(body.title ?? ""),
          enabled: body.enabled !== false,
          running: false,
          runCount: 0,
          files,
          linkedSurfaces: surfacesFromBody(body),
          executionMode: body.executionMode === "script" ? "script" : "agent",
          command: typeof body.command === "string" ? body.command : "",
          prompt: String(body.prompt ?? ""),
          trigger: body.trigger ?? { kind: "cron", expr: "0 9 * * *", timezone: "UTC" },
          model: body.model ?? { mode: "inherit" },
          unattendedAckAt: "2026-11-30T08:00:00.000Z",
          appliedProposalKeys: proposalKey ? [proposalKey] : [],
          nextRunAt: "2026-12-01T09:00:00.000Z",
          lastRunAt: null,
          lastRunStatus: null,
          createdAt: "2026-11-30T08:00:00.000Z",
          updatedAt: "2026-11-30T08:00:00.000Z",
        };
        deps.scheduleRecords.unshift(created);
        await json(route, 201, { [itemKey]: created });
        return true;
      }
      const exportTemplateMatch = /^\/schedules\/([^/]+)\/export-template$/.exec(apiPath);
      if (exportTemplateMatch && request.method() === "GET") {
        const sid = decodeURIComponent(exportTemplateMatch[1]!);
        const sched = deps.scheduleRecords.find((item) => item.id === sid);
        if (!sched) {
          await json(route, 404, { error: "找不到定时任务" });
          return true;
        }
        const files = Array.isArray(sched.files)
          ? (sched.files as Array<{ path: string }>).map((file) => ({
              path: file.path,
              contentBase64: Buffer.from(`mock:${file.path}`).toString("base64"),
            }))
          : [];
        await json(route, 200, {
          template: {
            schemaVersion: 1,
            title: String(sched.title ?? ""),
            triggers: [sched.trigger ?? { type: "manual" }],
            executor:
              sched.executionMode === "script"
                ? { kind: "code", command: String(sched.command ?? "") }
                : {
                    kind: "model",
                    prompt: String(sched.prompt ?? ""),
                    modelBinding: { provider: { templateId: "openai", modelId: "gpt-4.1-mini" } },
                  },
            files,
          },
        });
        return true;
      }
      if (apiPath === "/schedules/import-template" && request.method() === "POST") {
        const body = request.postDataJSON() as Record<string, unknown>;
        const template = body.template as Record<string, unknown> | undefined;
        if (!template || body.unattendedAck !== true) {
          await json(route, 400, { error: "自动任务格式不正确" });
          return true;
        }
        const executor = template.executor as Record<string, unknown> | undefined;
        const id = `sch-${deps.scheduleRecords.length + 1}`;
        const files = Array.isArray(template.files)
          ? template.files.flatMap((file) => {
              if (!file || typeof file !== "object") return [];
              const path = String((file as { path?: unknown }).path ?? "");
              return path
                ? [{ path, fullPath: `/tmp/schedules/${id}/home/${path}`, size: 64 }]
                : [];
            })
          : [];
        const created: Record<string, unknown> = {
          id,
          userId: String(body.user_id ?? "patient-a"),
          title: String(template.title ?? ""),
          enabled: true,
          running: false,
          runCount: 0,
          files,
          linkedSurfaces: surfacesFromBody(body).length
            ? surfacesFromBody(body)
            : [{ type: "agent", agentId: "personal-assistant" }],
          executionMode: executor?.kind === "code" ? "script" : "agent",
          command: executor?.kind === "code" ? String(executor.command ?? "") : "",
          prompt: executor?.kind === "model" ? String(executor.prompt ?? "") : "",
          trigger: Array.isArray(template.triggers) ? template.triggers[0] : { kind: "manual" },
          model:
            executor?.kind === "model"
              ? {
                  mode: "fixed",
                  ref: {
                    templateId: String(
                      ((executor.modelBinding as { provider?: { templateId?: unknown } })?.provider
                        ?.templateId ?? ""),
                    ),
                    modelId: String(
                      ((executor.modelBinding as { provider?: { modelId?: unknown } })?.provider
                        ?.modelId ?? ""),
                    ),
                  },
                }
              : { mode: "inherit" },
          unattendedAckAt: "2026-11-30T08:00:00.000Z",
          nextRunAt: null,
          lastRunAt: null,
          lastRunStatus: null,
          createdAt: "2026-11-30T08:00:00.000Z",
          updatedAt: "2026-11-30T08:00:00.000Z",
        };
        deps.scheduleRecords.unshift(created);
        await json(route, 201, { [itemKey]: created });
        return true;
      }
      const scheduleFilesMatch = /^\/schedules\/([^/]+)\/files$/.exec(apiPath);
      if (scheduleFilesMatch) {
        const sid = decodeURIComponent(scheduleFilesMatch[1]!);
        const sched = deps.scheduleRecords.find((s) => s.id === sid);
        if (!sched) {
          await json(route, 404, { error: "找不到定时任务" });
          return true;
        }
        const existing = Array.isArray(sched.files)
          ? [...(sched.files as Array<{ path: string; fullPath: string; size: number }>)]
          : [];
        if (request.method() === "POST") {
          const body = request.postDataJSON() as Record<string, unknown>;
          if (Array.isArray(body.uploadFiles)) {
            for (const item of body.uploadFiles) {
              if (!item || typeof item !== "object") continue;
              const name = String((item as { name?: unknown }).name ?? "file");
              const filtered = existing.filter((f) => f.path !== name);
              filtered.push({
                path: name,
                fullPath: `/tmp/schedules/${sid}/files/${name}`,
                size: 96,
              });
              existing.splice(0, existing.length, ...filtered);
            }
          }
          sched.files = existing;
          await json(route, 200, { files: existing });
          return true;
        }
        if (request.method() === "DELETE") {
          const target = url.searchParams.get("path") ?? "";
          const nextFiles = existing.filter((f) => f.path !== target);
          sched.files = nextFiles;
          await json(route, 200, { files: nextFiles });
          return true;
        }
      }
      const scheduleRunNowMatch = /^\/schedules\/([^/]+)\/run-now$/.exec(apiPath);
      if (scheduleRunNowMatch && request.method() === "POST") {
        const sid = decodeURIComponent(scheduleRunNowMatch[1]!);
        const sched = deps.scheduleRecords.find((s) => s.id === sid);
        if (!sched) {
          await json(route, 404, { error: "找不到定时任务" });
          return true;
        }
        const list = deps.scheduleRuns.get(sid) ?? [];
        const isScript = sched.executionMode === "script";
        const run: Record<string, unknown> = {
          id: `run-${list.length + 1}`,
          scheduleId: sid,
          userId: sched.userId,
          status: "completed",
          triggerSource: "manual",
          summary: isScript
            ? `### 脚本标准输出\n\n\`${String(sched.command || "")}\` -> OK (0 LLM tokens)`
            : `### 执行完成\n\n已完成任务「${String(sched.title)}」`,
          error: null,
          modelRef: isScript ? null : { templateId: "openai", modelId: "gpt-4.1-mini" },
          artifacts: [
            {
              path: "summary.md",
              fullPath: `/tmp/schedules/${sid}/ARTIFACT/summary.md`,
              size: 512,
            },
          ],
          startedAt: "2026-11-30T08:05:00.000Z",
          finishedAt: "2026-11-30T08:05:04.000Z",
        };
        list.unshift(run);
        deps.scheduleRuns.set(sid, list);
        sched.lastRunStatus = "completed";
        sched.lastRunAt = run.startedAt;
        sched.runCount = list.length;
        deps.pendingScheduleNotices.push({
          scheduleId: sid,
          scheduleTitle: String(sched.title ?? ""),
          runId: run.id,
          status: "completed",
          summary: run.summary,
          error: null,
          finishedAt: run.finishedAt,
        });
        await json(route, 202, { run });
        return true;
      }
      const scheduleRunsMatch = /^\/schedules\/([^/]+)\/runs$/.exec(apiPath);
      if (scheduleRunsMatch && request.method() === "GET") {
        const sid = decodeURIComponent(scheduleRunsMatch[1]!);
        await json(route, 200, { runs: deps.scheduleRuns.get(sid) ?? [] });
        return true;
      }
      // 条件探针日志（与 runs 分离）
      const scheduleProbesMatch = /^\/schedules\/([^/]+)\/probes$/.exec(apiPath);
      if (scheduleProbesMatch && request.method() === "GET") {
        const sid = decodeURIComponent(scheduleProbesMatch[1]!);
        await json(route, 200, { probes: deps.scheduleProbes.get(sid) ?? [] });
        return true;
      }
      const scheduleItemMatch = /^\/schedules\/([^/]+)$/.exec(apiPath);
      if (scheduleItemMatch) {
        const sid = decodeURIComponent(scheduleItemMatch[1]!);
        const idx = deps.scheduleRecords.findIndex((s) => s.id === sid);
        if (idx < 0) {
          await json(route, 404, { error: "找不到定时任务" });
          return true;
        }
        if (request.method() === "GET") {
          await json(route, 200, { [itemKey]: deps.scheduleRecords[idx] });
          return true;
        }
        if (request.method() === "PATCH") {
          const body = request.postDataJSON() as Record<string, unknown>;
          const cur = deps.scheduleRecords[idx]!;
          const prevKeys = Array.isArray(cur.appliedProposalKeys)
            ? [...(cur.appliedProposalKeys as string[])]
            : [];
          const pKey =
            typeof body.proposalKey === "string" && body.proposalKey.trim()
              ? body.proposalKey.trim()
              : "";
          if (pKey && !prevKeys.includes(pKey)) prevKeys.push(pKey);

          let nextFiles = Array.isArray(cur.files)
            ? [...(cur.files as Array<{ path: string; fullPath: string; size: number }>)]
            : [];
          if (Array.isArray(body.removeFiles)) {
            const rmSet = new Set(body.removeFiles.map(String));
            nextFiles = nextFiles.filter((f) => !rmSet.has(f.path));
          }
          if (Array.isArray(body.workspaceFiles)) {
            for (const item of body.workspaceFiles) {
              const target =
                typeof item === "string"
                  ? item.split("/").pop() || item
                  : typeof (item as { targetPath?: unknown })?.targetPath === "string"
                    ? String((item as { targetPath: string }).targetPath)
                    : String((item as { sourcePath?: unknown })?.sourcePath ?? "file").split("/").pop() || "file";
              nextFiles = nextFiles.filter((f) => f.path !== target);
              nextFiles.push({
                path: target,
                fullPath: `/tmp/schedules/${sid}/files/${target}`,
                size: 160,
              });
            }
          }

          const updated = {
            ...cur,
            ...(body.title !== undefined ? { title: body.title } : {}),
            ...(body.enabled !== undefined
              ? {
                  enabled: Boolean(body.enabled),
                  nextRunAt: body.enabled ? "2026-12-01T09:00:00.000Z" : null,
                }
              : {}),
            ...(body.linkedSurfaces !== undefined || body.scope !== undefined
              ? { linkedSurfaces: surfacesFromBody(body), scope: undefined }
              : {}),
            ...(body.executionMode !== undefined ? { executionMode: body.executionMode } : {}),
            ...(body.command !== undefined ? { command: body.command } : {}),
            ...(body.prompt !== undefined ? { prompt: body.prompt } : {}),
            ...(body.trigger !== undefined ? { trigger: body.trigger } : {}),
            ...(body.model !== undefined ? { model: body.model } : {}),
            appliedProposalKeys: prevKeys,
            files: nextFiles,
          };
          deps.scheduleRecords[idx] = updated;
          await json(route, 200, { [itemKey]: updated });
          return true;
        }
        if (request.method() === "DELETE") {
          deps.scheduleRecords.splice(idx, 1);
          deps.scheduleRuns.delete(sid);
          deps.scheduleProbes.delete(sid);
          await json(route, 200, { ok: true });
          return true;
        }
      }
  return false;
}
