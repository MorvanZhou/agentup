import path from "node:path";

import { createUIMessageStream, type UIMessageChunk } from "ai";

import type { ModelConfig } from "../../../config/load.js";
import type { UiLocale } from "../../../i18n/locale.js";
import { PERSONAL_ASSISTANT_ID } from "../../../local/assistant/personal-assistant.js";
import type { Visit } from "../../../package/sync.js";
import type { PromptAttachment } from "../../workspace/attachments.js";
import { materializePromptImages } from "../../workspace/attachments.js";
import {
  discoverRecruitedAgents,
  formatAgentSearchRequired,
  formatDiscoveredAgentsContext,
  RELEVANT_AGENTS_CUSTOM_TYPE,
} from "../../delegation/index.js";
import { expandSkillReferences } from "../../skills/expand.js";
import { maybeCompactApiSession } from "../../model/agent-sdk.js";
import { userDataRootFromVisit } from "../../context/user-data-root.js";
import { customMessageDelivery } from "../custom-message-delivery.js";
import { rewindSession, visitKind } from "../helpers.js";
import { TurnStreamHub } from "../turn-stream-hub.js";
import { runObservedTurn } from "../turn-runner.js";
import type { PromptRewind } from "../types.js";
import { runExternalSessionTurn } from "./external-session-turn.js";
import { buildAcceptsHitl, buildDelegationLabel, delegationStartedFor } from "./hitl-bridge.js";
import type { VisitChatsHost } from "./host.js";
import {
  injectActiveDelegations,
  injectAttachmentPaths,
  injectPendingAsyncWake,
} from "./inject-context.js";
import { acquireOrOpenSlot, beginBusyTurn, releaseBusyTurn } from "./slot.js";

export async function runPromptStream(
  host: VisitChatsHost,
  visit: Visit,
  model: ModelConfig,
  text: string,
  signal?: AbortSignal,
  rewind?: PromptRewind,
  attachments: readonly PromptAttachment[] = [],
  locale?: UiLocale | string | null,
) {
  const { key, slot } = await acquireOrOpenSlot(host, visit, model);
  beginBusyTurn(slot, "prompt");
  const streamKey = TurnStreamHub.key(visit.userId, visit.agentId);
  // 与 wake 对齐：先开 Hub，供 /turn-stream 与 HTTP 消费者晚订阅；回合寿命不绑单一 SSE。
  host.turnStreams.begin(streamKey);
  host.emitTurnProgress(visit.userId, {
    type: "dirty",
    agentId: visit.agentId,
    phase: "prompt",
  });
  return createUIMessageStream({
    execute: async ({ writer }) => {
      const write = (chunks: UIMessageChunk[]) => {
        host.turnStreams.write(streamKey, chunks);
        for (const chunk of chunks) writer.write(chunk);
      };
      const acceptsHitl = buildAcceptsHitl(visit.userId, visit.agentId, host.delegation);
      const delegationLabel = buildDelegationLabel(host.delegation);
      try {
        await rewindSession(slot.session, rewind);
        const cwd = path.join(visit.root, "cwd");
        // 非图片已在 Composer 插入时落盘，正文含 @ATTACHMENTS/...；此处只处理图片 vision。
        const images = materializePromptImages(cwd, attachments);
        const promptText = text.trim();
        if (!promptText && images.length === 0) throw new Error("消息为空");
        // 任意位置的 `/name`|/skill:name` 由 harness 展开，避免依赖 Pi 仅识别行首 `/skill:`。
        const skills = slot.session.resourceLoader?.getSkills().skills ?? [];
        const expanded = expandSkillReferences(promptText || "(图片附件)", skills);
        // 正文里的 @ATTACHMENTS/... 芯片 → 绝对路径注记（display:false，不改用户原文）。
        await injectAttachmentPaths(slot.session, cwd, promptText);
        // 若异步结果已在排队且用户先发言：并进本轮，避免 turn 结束后再抢一次 wake。
        await injectPendingAsyncWake(slot.session, visit, host.wake);
        // 进行中委托摘要 → custom message（Pi=nextTurn；SDK=立即 append）。
        await injectActiveDelegations(slot.session, visit, host.delegation);
        // 每轮按用户话术检索已招募专家；有命中才注入（不污染用户落盘原文）。
        if (host.delegation && slot.session.sendCustomMessage && promptText) {
          try {
            const roster = await host.delegation.listRecruited(visit.userId);
            const others = roster.filter((agent) => agent.agentId !== visit.agentId);
            const discovered = discoverRecruitedAgents(others, promptText);
            // SDK 面写 MCP 工具名，避免模型去调不存在的裸 agent_search。
            const toolSurface = slot.session.externalQuery ? "external" : "pi";
            const block =
              formatDiscoveredAgentsContext(discovered, { toolSurface }) ||
              (visit.agentId === PERSONAL_ASSISTANT_ID && others.length > 0
                ? formatAgentSearchRequired({ toolSurface })
                : "");
            if (block) {
              await slot.session.sendCustomMessage(
                {
                  customType: RELEVANT_AGENTS_CUSTOM_TYPE,
                  content: block,
                  display: false,
                },
                customMessageDelivery(slot.session),
              );
            }
          } catch {
            // 发现失败不阻断对话；模型仍可主动搜花名册。
          }
        }
        host.delegation?.armDelegationDisposition(visit.userId, visit.agentId);
        const onDirty = () => {
          host.emitTurnProgress(visit.userId, {
            type: "dirty",
            agentId: visit.agentId,
            phase: "prompt",
          });
        };
        const delegationStarted = delegationStartedFor(
          host.delegation,
          visit.userId,
          visit.agentId,
        );
        const external = await runExternalSessionTurn(host, {
          slot,
          text: expanded,
          userText: promptText || "(图片附件)",
          signal,
          write,
          locale,
          errorPolicy: "prompt",
          onDirty,
          accept: acceptsHitl,
          label: delegationLabel,
          ...(delegationStarted ? { delegationStarted } : {}),
        });
        if (!external) {
          // API/Pi：同会话模型按窗触发 Host 边界；Pi 内建 compact 另依 model.contextWindow
          await maybeCompactApiSession({
            session: slot.session,
            userText: expanded,
            userDataRoot: userDataRootFromVisit(visit),
            model: slot.model,
            ...(signal ? { signal } : {}),
          });
          await runObservedTurn({
            session: slot.session,
            signal,
            write,
            locale,
            errorPolicy: "prompt",
            dirty: "prompt",
            onDirty,
            model: slot.model,
            userDataRoot: userDataRootFromVisit(visit),
            hitl: {
              accept: acceptsHitl,
              label: delegationLabel,
              approvals: host.approvals,
              askUser: host.askUser,
              shellHang: host.shellHang,
            },
            ...(delegationStarted ? { delegationStarted } : {}),
            run: () =>
              slot.session.prompt(expanded, {
                expandPromptTemplates: false,
                ...(images.length > 0 ? { images } : {}),
              }),
          });
        }
      } finally {
        host.delegation?.clearDelegationDisposition(visit.userId, visit.agentId);
        // 用户排队的话优先于异步结果：先记下来，等 busy 解开后拼成一条再开一轮（§12.8.1）
        const pendingFollowUps = slot.followUps.size;
        // busy 跟 Pi prompt 对齐，不跟 HTTP 消费者断开对齐；
        // 停止时由 VisitChats.abort（turnAbort / session.abort）清 busy。
        host.turnStreams.finish(streamKey);
        releaseBusyTurn(slot);
        host.emitTurnProgress(visit.userId, { type: "done", agentId: visit.agentId });
        if (slot.stale) host.disposeKey(key);
        if (pendingFollowUps > 0 && !signal?.aborted && !slot.stopRequested) {
          void host.drainFollowUps(visit, model).catch(() => undefined);
        } else {
          // abort 时保留队列；桌面确认继续后显式 resume，避免收尾先把队列抢跑。
          host.wake.onParentIdle(visit.userId, visit.agentId, visitKind(visit));
        }
      }
    },
  });
}
