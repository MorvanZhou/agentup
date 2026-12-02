import type { UIMessageChunk } from "ai";

import type { ModelConfig } from "../../../config/load.js";
import type { Visit } from "../../../package/sync.js";
import { userDataRootFromVisit } from "../../context/user-data-root.js";
import { isVisitOwnHitl } from "../../hitl/origin.js";
import { expandSkillReferences } from "../../skills/expand.js";
import { slotModelKey, visitKey, visitKind } from "../helpers.js";
import { TurnStreamHub } from "../turn-stream-hub.js";
import { runObservedTurn } from "../turn-runner.js";
import { runExternalSessionTurn } from "./external-session-turn.js";
import type { VisitChatsHost } from "./host.js";
import { beginBusyTurn, releaseBusyTurn } from "./slot.js";

/**
 * 一次性消费 followUp 队列：按排队顺序用 `\n` 拼成**一条**消息，只开一轮
 * （用户改的语义：一串连贯意图不该被切成好几轮，见 .cursor/skills/agentup-sdk-adapter/references/follow-up.md）。
 * 这一轮没有 HTTP 消费者，输出走 turnStreams 旁路，桌面连 /turn-stream 就能看到。
 */
export async function drainFollowUps(
  host: VisitChatsHost,
  visit: Visit,
  model: ModelConfig,
): Promise<void> {
  const key = visitKey(visit.userId, visit.agentId, visit.kind);
  const slot = host.sessions.get(key);
  // 会话没了 / 还在跑 / 已被作废 / 换了模型：都不抢，交给下一次正常 prompt
  if (!slot || slot.busy || slot.stale) return;
  if (slot.modelKey !== slotModelKey(model)) return;
  const items = slot.followUps.drainAll();
  if (items.length === 0) return;
  // 顺序 = 排队顺序；拼成一条后整串一起发
  const text = items.map((item) => item.text).join("\n");
  beginBusyTurn(slot, "wake");
  const streamKey = TurnStreamHub.key(visit.userId, visit.agentId);
  host.turnStreams.begin(streamKey);
  host.emitTurnProgress(visit.userId, {
    type: "dirty",
    agentId: visit.agentId,
    phase: "wake",
  });
  const write = (chunks: UIMessageChunk[]) => host.turnStreams.write(streamKey, chunks);
  // 先把用户这条也发过去：桌面据此在助手气泡**之前**渲染用户气泡（顺序 = 用户 → 助手）
  write([
    {
      type: "data-agentup-follow-up-sent",
      data: { text, ids: items.map((item) => item.id) },
    } as UIMessageChunk,
  ]);
  let completed = false;
  try {
    const skills = slot.session.resourceLoader?.getSkills().skills ?? [];
    const expanded = expandSkillReferences(text, skills);
    const onDirty = () => {
      host.emitTurnProgress(visit.userId, {
        type: "dirty",
        agentId: visit.agentId,
        phase: "wake",
      });
    };
    const external = await runExternalSessionTurn(host, {
      slot,
      text: expanded,
      userText: text,
      write,
      errorPolicy: "wake",
      onDirty,
      accept: (request) =>
        request.userId === visit.userId && isVisitOwnHitl(request, visit.agentId),
    });
    if (!external) {
      await runObservedTurn({
        session: slot.session,
        write,
        errorPolicy: "wake",
        dirty: "wake",
        onDirty,
        model: slot.model,
        userDataRoot: userDataRootFromVisit(visit),
        hitl: {
          accept: (request) =>
            request.userId === visit.userId && isVisitOwnHitl(request, visit.agentId),
          approvals: host.approvals,
          askUser: host.askUser,
          shellHang: host.shellHang,
        },
        run: () =>
          slot.session.prompt(expanded, {
            expandPromptTemplates: false,
          }),
      });
    }
    completed = !slot.stopRequested;
  } catch {
    // wake 策略已经把失败写进流；这里只收口，别让异常冒到 promptStream 的 finally
  } finally {
    if (!completed) slot.followUps.restoreFront(items);
    host.turnStreams.finish(streamKey);
    releaseBusyTurn(slot);
    host.emitTurnProgress(visit.userId, { type: "done", agentId: visit.agentId });
    if (slot.stale) host.disposeKey(key);
    // 消费轮跑的时候用户又排了新话：与 promptStream 的 finally 同理，接着再开一轮消费，
    // 不能让这些话躺到下次 prompt 才被看见（§12.8.1）
    if (completed && host.sessions.get(key) && slot.followUps.size > 0 && !slot.stopRequested) {
      void host.drainFollowUps(visit, model).catch(() => undefined);
    } else if (!slot.stopRequested) {
      // 一次取空了：不递归，直接交还编排
      host.wake.onParentIdle(visit.userId, visit.agentId, visitKind(visit));
    }
  }
}
