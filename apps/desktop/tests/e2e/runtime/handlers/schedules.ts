import type { Request, Route } from "@playwright/test";

import { json } from "../http";
import type { RuntimeDeps } from "../deps";

/** e2e runtime mock：desktop-pulse 与定时任务 */
export async function trySchedules(
  deps: RuntimeDeps,
  route: Route,
  request: Request,
  path: string,
  url: URL,
): Promise<boolean> {
      // 桌面合并脉冲：attention + fleets + 本机群；e2e 默认空快照即可。
      if (request.method() === "GET" && path === "/desktop-pulse") {
        // 消费轮是 wake 回合：桌面据此连 /turn-stream 直播（第一轮跑完且队列有货才开始）
        const drainTurn =
          deps.options?.prompt === "follow-up-drain" &&
          deps.firstDrainTurnServed &&
          (deps.drainWake || deps.followUpQueue.length > 0);
        if (drainTurn) deps.drainWake = true;
        const recruitedIds = deps.agents.filter((item) => item.recruited).map((item) => item.agent_id);
        // drain 场景整段标 busy：否则空闲 12s 一拍，消费轮要干等下一拍才启动（这两条曾各 ~22s）
        const drainScenarioBusy = deps.options?.prompt === "follow-up-drain";
        const wakeTurns = drainTurn
          ? recruitedIds.map((agentId) => ({
              agent_id: agentId,
              phase: "wake",
              sources: [],
            }))
          : drainScenarioBusy
            ? recruitedIds.map((agentId) => ({
                agent_id: agentId,
                phase: "prompt",
                sources: [],
              }))
            : [];
        await json(route, 200, {
          attention: {
            busy_agent_ids: drainScenarioBusy ? recruitedIds : [],
            busy_turns: wakeTurns,
            approvals: [],
            ask_users: [],
            shell_hangs: [],
          },
          delegations: { running: [], unseen: [] },
          background_jobs: { running: [], unseen: [] },
          schedules: {
            runningIds: [],
            recentFinished: deps.pendingScheduleNotices.splice(0, deps.pendingScheduleNotices.length),
          },
          // 侧栏群列表真正吃的是桌面 pulse（显式 GET /groups 的结果会被 pulse 覆盖）
          groups: deps.groupRooms,
        });
        return true;
      }
      if (path === "/schedules" && request.method() === "GET") {
        const agentFilter = url.searchParams.get("agent_id");
        const groupFilter = url.searchParams.get("group_id");
        const filtered = deps.scheduleRecords.filter((item) => {
          const sc = item.scope as { type?: string; agentId?: string; groupId?: string };
          if (agentFilter) return sc?.type === "agent" && sc.agentId === agentFilter;
          if (groupFilter) return sc?.type === "group" && sc.groupId === groupFilter;
          return true;
        });
        await json(route, 200, { schedules: filtered });
        return true;
      }
      if (path === "/schedules" && request.method() === "POST") {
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
          scope: body.scope ?? { type: "agent", agentId: "personal-assistant" },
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
        await json(route, 201, { schedule: created });
        return true;
      }
      const scheduleFilesMatch = /^\/schedules\/([^/]+)\/files$/.exec(path);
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
      const scheduleRunNowMatch = /^\/schedules\/([^/]+)\/run-now$/.exec(path);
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
      const scheduleRunsMatch = /^\/schedules\/([^/]+)\/runs$/.exec(path);
      if (scheduleRunsMatch && request.method() === "GET") {
        const sid = decodeURIComponent(scheduleRunsMatch[1]!);
        await json(route, 200, { runs: deps.scheduleRuns.get(sid) ?? [] });
        return true;
      }
      const scheduleItemMatch = /^\/schedules\/([^/]+)$/.exec(path);
      if (scheduleItemMatch) {
        const sid = decodeURIComponent(scheduleItemMatch[1]!);
        const idx = deps.scheduleRecords.findIndex((s) => s.id === sid);
        if (idx < 0) {
          await json(route, 404, { error: "找不到定时任务" });
          return true;
        }
        if (request.method() === "GET") {
          await json(route, 200, { schedule: deps.scheduleRecords[idx] });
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
            ...(body.scope !== undefined ? { scope: body.scope } : {}),
            ...(body.executionMode !== undefined ? { executionMode: body.executionMode } : {}),
            ...(body.command !== undefined ? { command: body.command } : {}),
            ...(body.prompt !== undefined ? { prompt: body.prompt } : {}),
            ...(body.trigger !== undefined ? { trigger: body.trigger } : {}),
            ...(body.model !== undefined ? { model: body.model } : {}),
            appliedProposalKeys: prevKeys,
            files: nextFiles,
          };
          deps.scheduleRecords[idx] = updated;
          await json(route, 200, { schedule: updated });
          return true;
        }
        if (request.method() === "DELETE") {
          deps.scheduleRecords.splice(idx, 1);
          deps.scheduleRuns.delete(sid);
          await json(route, 200, { ok: true });
          return true;
        }
      }
  return false;
}
