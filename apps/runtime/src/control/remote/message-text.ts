/**
 * 远程 pull_history 正文：Web 只收「总结」，不对齐 Desktop 过程 tab。
 * 与 Desktop `resolveSummaryRef` / `resolveSummaryPartIndex` 同语义。
 */

import type { UIMessage } from "ai";

type PartLike = {
  type?: string;
  id?: string;
  text?: string;
};

type SummaryRef = {
  textPartIndex: number;
  textPartId?: string;
};

function partsOf(message: UIMessage): PartLike[] {
  const parts = (message as { parts?: PartLike[] }).parts;
  return Array.isArray(parts) ? parts : [];
}

function metadataOf(message: UIMessage): unknown {
  return (message as { metadata?: unknown }).metadata;
}

/** 从 UIMessage.metadata 读出主产物引用（custom 或顶层）。 */
export function readAgentUpSummary(metadata: unknown): SummaryRef | null {
  if (!metadata || typeof metadata !== "object") return null;
  const custom = (metadata as { custom?: unknown }).custom;
  const raw =
    custom && typeof custom === "object"
      ? (custom as { agentUpSummary?: unknown }).agentUpSummary
      : (metadata as { agentUpSummary?: unknown }).agentUpSummary;
  if (!raw || typeof raw !== "object") return null;
  const index = (raw as { textPartIndex?: unknown }).textPartIndex;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) return null;
  const textPartId = (raw as { textPartId?: unknown }).textPartId;
  return {
    textPartIndex: index,
    ...(typeof textPartId === "string" && textPartId ? { textPartId } : {}),
  };
}

/** 非空 text part 的绝对下标（与 Desktop / 历史投影序数对齐）。 */
export function nonEmptyTextPartIndices(parts: readonly PartLike[]): number[] {
  const indices: number[] = [];
  parts.forEach((part, index) => {
    if (part.type === "text" && typeof part.text === "string" && part.text) {
      indices.push(index);
    }
  });
  return indices;
}

export function resolveSummaryPartIndex(
  parts: readonly PartLike[],
  summary: SummaryRef | null,
): number | undefined {
  if (!summary) return undefined;
  if (summary.textPartId) {
    const byId = parts.findIndex(
      (part) => part.type === "text" && part.id === summary.textPartId,
    );
    if (byId >= 0) return byId;
  }
  const texts = nonEmptyTextPartIndices(parts);
  return texts[summary.textPartIndex];
}

/** 无 metadata 时回落最后一段非空 text。 */
export function resolveSummaryRef(
  parts: readonly PartLike[],
  metadata: unknown,
): SummaryRef | null {
  const fromMeta = readAgentUpSummary(metadata);
  if (fromMeta) return fromMeta;
  const texts = nonEmptyTextPartIndices(parts);
  if (texts.length === 0) return null;
  return { textPartIndex: texts.length - 1 };
}

function joinAllText(parts: readonly PartLike[]): string {
  return parts
    .filter((p) => p?.type === "text" && typeof p.text === "string")
    .map((p) => p.text as string)
    .join("\n")
    .trim();
}

/**
 * 远程气泡正文：user 拼全部 text；assistant 只取总结段（不拼过程 text）。
 */
export function remoteMessageText(message: UIMessage): string {
  const parts = partsOf(message);
  const role = String((message as { role?: string }).role ?? "");
  if (role !== "assistant") {
    return joinAllText(parts);
  }
  const summary = resolveSummaryRef(parts, metadataOf(message));
  const index = resolveSummaryPartIndex(parts, summary);
  if (index === undefined) return "";
  const part = parts[index];
  return typeof part?.text === "string" ? part.text.trim() : "";
}
