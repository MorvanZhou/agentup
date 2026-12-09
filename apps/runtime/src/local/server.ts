import type { Server } from "node:http";

import { createAdaptorServer } from "@hono/node-server";

import { type LocalConfig, type ModelConfig } from "../config/load.js";
import { bootstrapNetworkEnv } from "../config/network/index.js";
import { loadModelConfig } from "../config/provider/index.js";
import { Runtime, type Visit } from "../package/sync.js";
import { BackgroundJobs } from "../session/background/index.js";
import { PreviewService } from "../session/preview/service.js";
import {
  ScheduleService,
  type ScheduleRunExecutionInput,
  type ScheduleRunExecutionResult,
  type ScheduleThreadExecutionInput,
} from "../session/schedule/index.js";
import { ApprovalBroker } from "../session/hitl/approval/index.js";
import { ShellHangBroker } from "../session/hitl/shell-hang/index.js";
import { DelegationService, type DelegationTask } from "../session/delegation/index.js";
import { createHolderTurnDriver, GroupRooms, GroupTurns } from "../session/group/index.js";
import { resolveDelegationModelConfig } from "../session/model/assignment.js";
import { resolveVisitModelConfig } from "../session/model/session-model.js";
import { AskUserBroker } from "../session/tools/index.js";
import { VisitChats, openPromptSession, type PromptSession } from "../session/turn/index.js";
import { isLocalAgentId, localAgentVisit } from "./agents/local-agent.js";
import {
  PERSONAL_ASSISTANT_ID,
  personalAssistantVisit,
} from "./assistant/personal-assistant.js";
import { createLocalApp, LocalError } from "./app.js";
import type { LocalAppDeps } from "./http.js";

export interface LocalServer {
  url: string;
  close(): Promise<void>;
}

export interface LocalServerOptions {
  openPrompt?: (visit: Visit, model: ModelConfig) => Promise<PromptSession>;
  readModel?: () => ModelConfig;
  scheduleExecuteRun?: (input: ScheduleRunExecutionInput) => Promise<ScheduleRunExecutionResult>;
  /** 测试替身：手动 launch_target=thread 的投递实现。 */
  scheduleExecuteThreadRun?: (
    input: ScheduleThreadExecutionInput,
  ) => Promise<ScheduleRunExecutionResult>;
}

function resolveWakeVisit(
  userDataRoot: string,
  userId: string,
  agentId: string,
  kind: Visit["kind"],
): Visit | null {
  if (kind === "personal" || agentId === PERSONAL_ASSISTANT_ID) {
    return personalAssistantVisit(userDataRoot, userId);
  }
  if (kind === "local" || isLocalAgentId(agentId)) {
    try {
      return localAgentVisit(userDataRoot, userId, agentId);
    } catch {
      return null;
    }
  }
  return Runtime.openDiskVisit(userDataRoot, userId, agentId);
}

/** 只监听本机，供桌面界面调用。业务仍由 runtime 访问 backend。 */
export function startLocalServer(config: LocalConfig, options: LocalServerOptions = {}): Promise<LocalServer> {
  if (config.host !== "127.0.0.1") return Promise.reject(new LocalError("只能监听 127.0.0.1", 500));
  // 本机代理：拍 shell 快照后按 settings/network.json 写入 process.env
  bootstrapNetworkEnv(config.userDataRoot);
  const approvals = new ApprovalBroker(config.userDataRoot);
  const askUser = new AskUserBroker(config.userDataRoot);
  const shellHang = new ShellHangBroker();
  const readModel = options.readModel ?? (() => loadModelConfig(config.userDataRoot));
  const delegationModel = (task?: DelegationTask, visit?: Visit) => {
    if (task?.modelPin && visit) return resolveDelegationModelConfig(config.userDataRoot, task, visit);
    return readModel();
  };
  let chats!: VisitChats;
  const delegation = new DelegationService({
    userDataRoot: config.userDataRoot,
    backendUrl: config.backendUrl,
    getModel: delegationModel,
    approvals,
    askUser,
    shellHang,
    enqueueWake: (item) => chats.enqueueAsyncWake(item),
  });
  const groups = new GroupRooms(config.userDataRoot, delegation);
  const backgroundJobs = new BackgroundJobs({
    userDataRoot: config.userDataRoot,
    enqueueWake: (item) => chats.enqueueAsyncWake(item),
    deliverGroup: (job, body) => {
      if (!job.groupId) return;
      groups.acceptBackground(job.userId, job.groupId, body);
    },
  });
  const preview = new PreviewService(backgroundJobs);
  const groupTurns = new GroupTurns(
    groups,
    createHolderTurnDriver({
      // 优先走与委托相同的 sync（需路由 bindAuth）；失败再回落本机投影
      resolveVisit: async (userId, agentId) => {
        try {
          return await delegation.openSyncedVisit(userId, agentId);
        } catch {
          return (
            resolveWakeVisit(config.userDataRoot, userId, agentId, "recruited") ??
            resolveWakeVisit(config.userDataRoot, userId, agentId, "local")
          );
        }
      },
      resolveModel: (visit, scope) => groups.resolveHolderModel(scope.userId, scope.groupId, visit),
      approvals,
      askUser,
      shellHang,
      open: (visit, model, sessionDir, conversation) =>
        openPromptSession(
          visit,
          model,
          approvals,
          askUser,
          delegation,
          backgroundJobs,
          shellHang,
          { sessionDir, conversation },
        ),
    }),
    config.userDataRoot,
  );
  const open =
    options.openPrompt ??
    ((visit, model) =>
      openPromptSession(visit, model, approvals, askUser, delegation, backgroundJobs, shellHang));
  chats = new VisitChats(
    open,
    approvals,
    askUser,
    delegation,
    {
      resolveVisit: (userId, agentId, kind) =>
        resolveWakeVisit(config.userDataRoot, userId, agentId, kind),
      resolveModel: (visit) => resolveVisitModelConfig(config.userDataRoot, visit),
    },
    shellHang,
  );
  // 与 bindAuth 共用同一 tokens：thread 解析市场 Agent 时要带上用户票
  const scheduleTokens = new Map<string, string>();
  // 任务服务放在 chats/groupTurns 之后：thread 落点要投递所属会话
  const schedules = new ScheduleService({
    userDataRoot: config.userDataRoot,
    backendUrl: config.backendUrl,
    tokens: scheduleTokens,
    groupStore: groups.store,
    ...(options.scheduleExecuteRun ? { executeRun: options.scheduleExecuteRun } : {}),
    ...(options.scheduleExecuteThreadRun
      ? { executeThreadRun: options.scheduleExecuteThreadRun }
      : {
          threadRunDeps: {
            chats,
            groupTurns,
            resolverDeps: {
              userDataRoot: config.userDataRoot,
              backendUrl: config.backendUrl,
              tokens: scheduleTokens,
              groupStore: groups.store,
            },
          },
        }),
  });
  // 监听前收尾：上次退出留下的 running 没有执行体，避免编排条一直转；定时任务同步执行漏跑 skip。
  delegation.recoverInterrupted();
  backgroundJobs.recoverInterrupted();
  schedules.start();
  const localDeps: LocalAppDeps = {
    config,
    chats,
    approvals,
    askUser,
    shellHang,
    delegation,
    groups,
    groupTurns,
    backgroundJobs,
    preview,
    schedules,
    readModel,
  };
  const app = createLocalApp(localDeps);
  const server = createAdaptorServer({ fetch: app.fetch }) as Server;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : config.port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: async () => {
          await schedules.stop().catch(() => undefined);
          localDeps.devicePresence?.stop();
          // 退出前清掉保活 CLI/serve，避免孤儿进程占端口
          const { disposeAllAgentSdkRuntimes } = await import(
            "../session/external/sdk/host/runtime-pool.js"
          );
          await disposeAllAgentSdkRuntimes().catch(() => undefined);
          await new Promise<void>((done, fail) => {
            server.close((error) => (error ? fail(error) : done()));
          });
        },
      });
    });
  });
}
