/** 判断 run summary 是否像整段 JSON，便于详情页折叠「原始输出」。 */
export function looksLikeJsonSummary(summary: string | null | undefined): boolean {
  const text = (summary || "").trim();
  if (!text) return false;
  if (!(text.startsWith("{") || text.startsWith("["))) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** 从 JSON summary 抽出常见可读字段（report / message / summary）。 */
export function humanizeJsonSummary(summary: string): string | null {
  try {
    const parsed = JSON.parse(summary.trim()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    for (const key of ["report", "message", "summary", "text"]) {
      const v = rec[key];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return null;
  } catch {
    return null;
  }
}
