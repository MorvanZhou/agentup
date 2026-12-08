import fs from "node:fs";
import path from "node:path";

import {
  createAgentSession,
  createCodemodeExtension,
  createMcpExtension,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type CreateAgentSessionOptions,
  type CreateAgentSessionResult,
  type ExtensionFactory,
  type Skill,
} from "@earendil-works/pi-coding-agent";
import {
  createPlatformPinState,
  createPlatformToolSearchExtension,
  installDeferredPlatformToolRescue,
} from "../mcp/platform-tool-search.js";

import type { ModelConfig } from "../../config/load.js";
import { listEnabledUserSkillPaths } from "../../local/assistant/user-resources.js";
import type { Visit } from "../../package/sync.js";
import { createCheckpointExtension } from "../checkpoint/extension.js";
import { formatEnvironmentPrompt } from "../environment.js";
import { createArtifactsExtension } from "../history/artifacts.js";
import { createPresentPreviewExtension } from "../tools/present-preview.js";
import { createProposeScheduleExtension } from "../tools/propose-schedule.js";
import { createDeliverablesExtension } from "../history/deliverables.js";
import { healInterruptedSessionTools } from "../history/history.js";
import { createReplyModelExtension } from "../history/reply-model.js";
import { createSummaryExtension } from "../history/summary.js";
import { ApprovalBroker, createApprovalExtension } from "../hitl/approval/index.js";
import { hitlScopeFields, type HitlExtensionContext } from "../hitl/origin.js";
import { createShellHangExtension, type ShellHangBroker } from "../hitl/shell-hang/index.js";
import { artifactDeliveryTools } from "../external/mcp/artifact-tools.js";
import type { McpTool } from "../external/mcp/server.js";
import { openModelRuntime } from "../model/runtime.js";
import { writeSessionModelRef } from "../model/session-model.js";
import { createOutputLengthExtension } from "../output-length.js";
import { buildSessionPlan } from "../plan.js";
import { createDefaultSamplingExtension } from "../sampling.js";
import { createStreamGuardExtension } from "../stream-guard.js";
import {
  createDeliverArtifactsExtension,
  type DeliverArtifactsState,
} from "../tools/deliver-artifacts.js";
import { createFsGuardExtension } from "../tools/fs-guard.js";
import { AskUserBroker, createAskUserExtension } from "../tools/ask-user.js";
import { createLocalTimeExtension } from "../tools/local-time.js";
import { createTodoExtension } from "../tools/todo.js";
import { createWebToolsExtension } from "../tools/web.js";
import { projectVisitAgentsMd } from "../workspace/agents-md.js";
import { snapshotArtifactDir } from "../workspace/artifact-diff.js";
import {
  allowedPathsForBinding,
  isBindingReadOnly,
  materializeWorkspaceBinding,
  resolveWorkspaceBinding,
  sessionProjectRootsForBinding,
  trustedMountPathsForBinding,
  type ScheduleRunPaths,
  type WorkspaceBinding,
} from "../workspace/binding.js";
import { browserScopeOf } from "../mcp/browser-scope.js";
import {
  mergeVisitMcp,
  projectVisitMcp,
  setPlatformBrowserScope,
  setPlatformMcpUserDataRoot,
} from "../workspace/mcp.js";
import { compileSystemPrompt } from "../context/prompt-policy.js";
import { executionModeOf } from "../context/mode.js";
import { resolveExecutionTools } from "../context/tool-policy.js";
import { userDataRootFromVisit } from "../context/user-data-root.js";
import { hitlContextFor, type ConversationRef } from "./conversation-ref.js";
import { profileForMode, type SessionProfileServices } from "./session-profile.js";
import { createCompleteGroupTaskExtension } from "../tools/complete-group-task.js";

export type ParentSessionExtensions = {
  /** 插在产物快照之后，例如委托附件收件箱。 */
  afterArtifacts?: ExtensionFactory[];
  /** 插在检查点之后、MCP 之前，例如再委托和后台任务。 */
  afterShell?: ExtensionFactory[];
  resolveDelegationLabel?: (toAgentId: string) => Promise<string | undefined>;
  /** 收口交付网格：列出尚未 presented 的委托产物。 */
  listDeliverablesPending?: () => {
    taskId: string;
    files: { path: string; size?: number }[];
  }[];
  markDeliverablesPresented?: (taskIds: readonly string[]) => void;
};

type SharedOpen = {
  visit: Visit;
  model: ModelConfig;
  approvals: ApprovalBroker;
  askUser: AskUserBroker;
  shellHang?: ShellHangBroker;
  /**
   * 一对一 / 群执掌才会用到。委托与定时配置会忽略这里，避免嵌套委托或收后台任务。
   * 由调用方提供，以免本模块去加载委托服务（那会和 run 互相引用）。
   */
  parentExtensions?: (scope: { cwd: string; groupId?: string }) => ParentSessionExtensions;
  /**
   * 交给外部 agent（本地 Agent App）的 MCP 工具，按 cwd / workspaceRoot 现算（§12.7 / §12.9）。
   * 子会话 / 定时不传 → 天然不再嵌套委托 / 不挂 present_preview。
   */
  externalMcp?: (scope: {
    cwd: string;
    groupId?: string;
    /** Recipe 写入根：群共享 workspace，否则 cwd。 */
    workspaceRoot?: string;
    getAllowedRoots?: () => string[];
  }) => McpTool[];
};

export type ProfiledSessionRequest = SharedOpen &
  (
    | {
        kind: "interactive" | "group-holder";
        conversation?: ConversationRef;
        sessionDir?: string;
        services?: SessionProfileServices;
        /** 群执掌：除自己外的成员名片。一对一不传。 */
        groupRosterPrompt?: string;
        /** 群执掌：群内全部成员 agentId（供 propose_schedule 校验指定执行方）。 */
        groupMemberIds?: readonly string[];
      }
    | {
        kind: "delegation";
        taskId: string;
        parentAgentId: string;
        /** 专员显示名：群共享 `from-<name>-<taskId>` 目录。 */
        toAgentName?: string;
        groupId?: string;
        sessionDir: string;
      }
    | {
        kind: "schedule";
        scheduleId: string;
        runId: string;
        groupId?: string;
        scheduleRun: ScheduleRunPaths;
        /** 无人值守审批策略（禁 projectMount、禁 takeover、不写 state.json）。 */
        approvalExtension?: ExtensionFactory;
        /** 无人值守 shell 硬超时扩展（替代人审 shell-hang）。 */
        shellExtension?: ExtensionFactory;
      }
  );

export type OpenedProfiledSession = {
  result: CreateAgentSessionResult;
  sessionManager: SessionManager;
  deliverState?: DeliverArtifactsState;
  binding: WorkspaceBinding;
};

export async function openProfiledSession(input: ProfiledSessionRequest): Promise<OpenedProfiledSession> {
  if (input.kind === "group-holder" && input.conversation?.kind !== "group") {
    throw new Error("群执掌会话需要群身份");
  }
  const groupId =
    input.kind === "delegation" || input.kind === "schedule"
      ? input.groupId
      : input.conversation?.kind === "group"
        ? input.conversation.groupId
        : undefined;
  const mode = executionModeOf({ kind: input.kind, groupId });
  const profile = profileForMode(
    mode,
    input.kind === "delegation" || input.kind === "schedule" ? {} : input.services,
  );
  const visit = input.visit;
  const binding = resolveWorkspaceBinding({
    mode,
    visit,
    groupId,
    sessionDir: input.kind !== "schedule" ? input.sessionDir : undefined,
    scheduleRun: input.kind === "schedule" ? input.scheduleRun : undefined,
  });

  if (profile.session === "fresh") fs.mkdirSync(binding.sessionDir, { recursive: true });
  materializeWorkspaceBinding(binding, {
    visit,
    templateId: input.model.templateId,
  });

  const plan = buildSessionPlan(visit, input.model, {
    cwd: binding.processCwd,
    sessionDir: binding.sessionDir,
    agentDir: binding.agentDir,
  });

  const personal = visit.kind === "personal";
  if (!personal) projectVisitAgentsMd(visit.root);

  const hitl: HitlExtensionContext =
    input.kind === "delegation"
      ? {
          origin: "delegation",
          taskId: input.taskId,
          parentAgentId: input.parentAgentId,
          ...(input.groupId ? { groupId: input.groupId } : {}),
        }
      : input.kind === "schedule"
        ? { origin: "visit" }
        : input.conversation
          ? hitlContextFor(input.conversation)
          : { origin: "visit" };

  const resourceRoot = profile.personalSkills && personal ? visit.root : undefined;
  const packageSkills = path.join(binding.processCwd, ".pi", "skills");
  const canonicalPackageSkills = path.join(binding.packageRoot, ".pi", "skills");
  const personalSkills = resourceRoot ? path.join(resourceRoot, "skills") : undefined;

  // 平台 Playwright MCP 注入依赖 userDataRoot；Browser Use scope 与 Desktop visitId 对齐
  setPlatformMcpUserDataRoot(userDataRootFromVisit(visit));
  setPlatformBrowserScope(browserScopeOf({ groupId, agentId: visit.agentId }));
  const mcpConfig =
    profile.personalMcp && personal && resourceRoot
      ? mergeVisitMcp(binding.processCwd, resourceRoot, visit.userId)
      : projectVisitMcp(binding.processCwd, visit.userId);
  // 始终有平台 playwright + browser + computer → MCP / tool_search 默认可用
  const mcpEnabled = mcpConfig.servers.length > 0;
  // 与 tool_search / snapshot 救援共享：钉住已用过的 browser 套件
  const platformPins = createPlatformPinState();
  const settingsManager = SettingsManager.create(binding.processCwd, binding.agentDir, { projectTrusted: true });
  // API/Pi：开内建 compact；阈值 = model.contextWindow - reserveTokens（窗长见 openModelRuntime）
  settingsManager.setCompactionEnabled(true);

  const deliverState: DeliverArtifactsState | undefined =
    profile.deliverArtifacts || profile.completeGroupTask ? { confirmed: false, staged: [] } : undefined;
  const artifactBefore = profile.deliverArtifacts ? snapshotArtifactDir(binding.deliveryRoot) : undefined;
  const wantsParent =
    profile.delegationInbox || profile.delegateTool || profile.backgroundTool || profile.delegationLabels;
  const parent =
    wantsParent && input.kind !== "schedule"
      ? input.parentExtensions?.({ cwd: binding.processCwd, groupId: hitl.groupId }) ?? {}
      : {};
  const groupRosterPrompt = input.kind === "group-holder" ? input.groupRosterPrompt : undefined;
  const sessionTools = resolveExecutionTools(mode, {
    shellTools: plan.environment.shellTools,
    mcp: mcpEnabled,
  });

  const trustedRoots = trustedMountPathsForBinding(binding);

  const resourceLoader = new DefaultResourceLoader({
    cwd: binding.processCwd,
    agentDir: binding.agentDir,
    settingsManager,
    // 不走 Pi 包管理器 / ~/.agents：第三方只加载运行包；私人助理只额外加载自己的 skills。
    noSkills: true,
    additionalSkillPaths: [
      ...(fs.existsSync(packageSkills) ? [packageSkills] : []),
      ...(personalSkills && fs.existsSync(personalSkills) ? [personalSkills] : []),
    ],
    extensionFactories: [
      createFsGuardExtension(
        binding.processCwd,
        () => allowedPathsForBinding(binding, visit),
        {
          isReadOnly: (absolutePath) => isBindingReadOnly(binding, absolutePath),
        },
      ),
      createWebToolsExtension(),
      createLocalTimeExtension(),
      ...(mode !== "schedule" ? [createAskUserExtension(input.askUser, visit.userId, visit.agentId, hitl)] : []),
      createTodoExtension(),
      // 每轮回复记下 provider/模型（与 summary 同形 custom entry），历史气泡可还原标形。
      createReplyModelExtension(input.model, userDataRootFromVisit(visit)),
      ...(profile.summary ? [createSummaryExtension()] : []),
      ...(profile.artifactPanel ? [createArtifactsExtension()] : []),
      ...(profile.delegationInbox ? parent.afterArtifacts ?? [] : []),
      // 一对一 / 执掌：交付网格（自动挂委托产物 + present_artifacts）
      ...(profile.mode === "single" || profile.mode === "group-holder"
        ? [
            createDeliverablesExtension({
              // 统一使用 binding.deliveryRoot（群聊=共享 workspace，一对一=visit cwd）
              cwd: binding.deliveryRoot,
              listPending: parent.listDeliverablesPending ?? (() => []),
              markPresented: parent.markDeliverablesPresented ?? (() => {}),
            }),
            createPresentPreviewExtension({
              workspaceRoot: binding.deliveryRoot,
            }),
            createProposeScheduleExtension({
              workspaceRoot: binding.deliveryRoot,
              getAllowedRoots: () => sessionProjectRootsForBinding(binding, visit),
              groupMemberIds: input.kind === "group-holder" ? input.groupMemberIds : undefined,
              userDataRoot: userDataRootFromVisit(visit),
              userId: visit.userId,
              conversationScope: groupId
                ? { type: "group", groupId }
                : { type: "agent", agentId: visit.agentId },
            }),
          ]
        : []),
      ...(profile.deliverArtifacts && deliverState && artifactBefore
        ? [createDeliverArtifactsExtension({ cwd: binding.deliveryRoot, before: artifactBefore, state: deliverState })]
        : []),
      ...(profile.completeGroupTask && deliverState && binding.groupWorkspace
        ? [createCompleteGroupTaskExtension({ workspaceRoot: binding.deliveryRoot, state: deliverState })]
        : []),
      createOutputLengthExtension(),
      createStreamGuardExtension(),
      ...(profile.checkpoint ? [createCheckpointExtension(visit.root)] : []),
      ...(input.kind === "schedule"
        ? input.shellExtension
          ? [input.shellExtension]
          : []
        : input.shellHang
          ? [
              createShellHangExtension(input.shellHang, visit.userId, visit.agentId, {
                cwd: binding.processCwd,
                shellTools: plan.environment.shellTools,
                hitl,
              }),
            ]
          : []),
      ...(profile.delegateTool || profile.backgroundTool ? parent.afterShell ?? [] : []),
      ...(mcpEnabled
        ? [
            // 平台 browser/playwright：展开整套 + 钉住；优先 browser，防关窗后误用 playwright
            createPlatformToolSearchExtension(platformPins),
            createCodemodeExtension(),
            createMcpExtension({ loadConfig: () => mcpConfig }),
          ]
        : []),
      ...(input.kind === "schedule"
        ? input.approvalExtension
          ? [input.approvalExtension]
          : []
        : [
            createApprovalExtension(input.approvals, visit.userId, visit.agentId, {
              hitl,
              projectMount: {
                cwd: binding.processCwd,
                visitRoot: binding.groupProjectDir ?? visit.root,
                kind: binding.groupProjectDir ? "group" : personal ? "personal" : "agent",
                userDataRoot: userDataRootFromVisit(visit),
                ...(trustedRoots.length > 0 ? { trustedRoots } : {}),
              },
              resolveDelegationLabel: profile.delegationLabels ? parent.resolveDelegationLabel : undefined,
            }),
          ]),
      createDefaultSamplingExtension(),
    ],
    disabledBuiltinExtensions: mcpEnabled ? [] : ["mcp"],
    skillsOverride: (loaded) => {
      const enabledPersonalSkills = resourceRoot ? listEnabledUserSkillPaths(resourceRoot) : [];
      return {
        skills: loaded.skills.filter(
          (skill) =>
            skillUnderRoot(skill, packageSkills) ||
            skillUnderRoot(skill, canonicalPackageSkills) ||
            enabledPersonalSkills.some((skillDir) => skillUnderRoot(skill, skillDir)),
        ),
        diagnostics: loaded.diagnostics,
      };
    },
    appendSystemPromptOverride: (base) => {
      return compileSystemPrompt(base, {
        mode,
        environment: formatEnvironmentPrompt(plan.environment, binding.processCwd),
        commandTool: plan.environment.commandTool,
        collaborationEnabled: profile.collaborationPrompt,
        projectRoots: sessionProjectRootsForBinding(binding, visit),
        ...(binding.groupWorkspace ? { groupWorkspace: binding.groupWorkspace } : {}),
        ...(groupRosterPrompt ? { groupRoster: groupRosterPrompt } : {}),
        ...(input.kind === "delegation"
          ? {
              taskId: input.taskId,
              ...(input.toAgentName ? { toAgentName: input.toAgentName } : {}),
            }
          : {}),
      });
    },
  });
  await resourceLoader.reload();

  // 本地 Agent App：信任模式（bypass）下工具不弹 HITL；无人值守 schedule 不挂 AskUser 或委托 MCP。
  const { runtime, model: registered, externalQuery } = await openModelRuntime(plan, {
    userDataRoot: userDataRootFromVisit(visit),
    approvals: {
      request: (request, signal) => input.approvals.request(request, signal),
      allowsTool: (toolName) => input.approvals.allowsTool(visit.userId, visit.agentId, toolName),
    },
    ...(mode !== "schedule"
      ? {
          askUser: {
            request: (request, signal) =>
              input.askUser.request({ ...request, ...hitlScopeFields(hitl) }, signal),
          },
        }
      : {}),
    userId: visit.userId,
    agentId: visit.agentId,
    visit,
    workspaceBinding: binding,
    ...(groupId ? { groupId } : {}),
    ...(binding.groupWorkspace ? { groupWorkspaceRoot: binding.groupWorkspace.root } : {}),
    ...(groupRosterPrompt ? { groupRosterPrompt } : {}),
    mcpTools:
      mode === "schedule"
        ? []
        : [
            ...artifactMcpToolsForProfile({
              profile,
              deliverState,
              cwd: binding.deliveryRoot,
              groupWorkspaceRoot: binding.groupWorkspace?.root,
            }),
            ...(input.externalMcp?.({
              cwd: binding.processCwd,
              workspaceRoot: binding.deliveryRoot,
              getAllowedRoots: () => sessionProjectRootsForBinding(binding, visit),
              ...(groupId ? { groupId } : {}),
            }) ?? []),
          ],
  });

  const tools = sessionTools.length > 0 ? sessionTools : undefined;
  const sessionManager =
    profile.session === "fresh"
      ? openFreshSession(binding.processCwd, binding.sessionDir)
      : SessionManager.continueRecent(binding.processCwd, binding.sessionDir);
  if (profile.healInterrupted) {
    const skipToolCallIds = new Set<string>([
      ...input.approvals.pendingToolCallIds(visit.userId, visit.agentId),
      ...input.askUser.pendingToolCallIds(visit.userId, visit.agentId),
    ]);
    healInterruptedSessionTools(sessionManager, { skipToolCallIds });
  }
  const sessionFile = sessionManager.getSessionFile();
  if (profile.persistModelRef && sessionFile) {
    writeSessionModelRef(sessionFile, { templateId: input.model.templateId, modelId: input.model.modelId });
  }
  const options: CreateAgentSessionOptions = {
    cwd: binding.processCwd,
    agentDir: binding.agentDir,
    modelRuntime: runtime,
    settingsManager,
    resourceLoader,
    sessionManager,
    model: registered,
    tools,
    thinkingLevel: "off",
    noTools: tools ? undefined : mcpEnabled ? "builtin" : "all",
  };
  const result = await createAgentSession(options);
  await result.session.bindExtensions({});
  if (mcpEnabled) {
    // deferred 平台浏览器：钉住套件 + snapshot 可执行 + sticky 声明
    installDeferredPlatformToolRescue(result.session, platformPins);
  }
  if (externalQuery) {
    // SDK 直连流挂在会话最小面上；VisitChats 据此切到 runExternalTurn。
    (result.session as typeof result.session & { externalQuery?: typeof externalQuery }).externalQuery =
      externalQuery;
  }
  return { result, sessionManager, deliverState, binding };
}

/** 按 profile 挂 SDK 产物确认 MCP；无 deliverState 或非委托确认场景返回空。 */
function artifactMcpToolsForProfile(input: {
  profile: ReturnType<typeof profileForMode>;
  deliverState?: DeliverArtifactsState;
  cwd: string;
  groupWorkspaceRoot?: string;
}): McpTool[] {
  const { profile, deliverState, cwd, groupWorkspaceRoot } = input;
  if (!deliverState) return [];
  if (profile.completeGroupTask && groupWorkspaceRoot) {
    return artifactDeliveryTools({
      kind: "complete_group_task",
      workspaceRoot: groupWorkspaceRoot,
      state: deliverState,
    });
  }
  if (profile.deliverArtifacts) {
    return artifactDeliveryTools({
      kind: "deliver_artifacts",
      cwd,
      state: deliverState,
    });
  }
  return [];
}

function openFreshSession(cwd: string, sessionDir: string): SessionManager {
  const created = SessionManager.create(cwd, sessionDir);
  const sessionFile = created.getSessionFile();
  if (!sessionFile) throw new Error("无法创建独立会话");
  fs.writeFileSync(sessionFile, "");
  return SessionManager.open(sessionFile, sessionDir, cwd);
}

function skillUnderRoot(skill: Skill, rootDir: string): boolean {
  if (!rootDir) return false;
  const file = path.resolve(skill.filePath);
  const root = path.resolve(rootDir);
  return file === root || file.startsWith(`${root}${path.sep}`);
}
