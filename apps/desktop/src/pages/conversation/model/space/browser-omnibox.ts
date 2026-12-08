/**
 * Chrome 式地址栏：像网址则直访，否则走 Bing 搜索。
 * 供新建 Tab picker 与 Guest 顶栏共用。
 */

const BING_SEARCH_PREFIX = "https://www.bing.com/search?q=";

/**
 * 真·显式 scheme。勿把 `localhost:5173` 当成 scheme（字母+冒号不够）。
 * 带 // 的通用协议，或 about/data 等无 authority 的特例。
 */
function hasExplicitScheme(trimmed: string): boolean {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return true;
  return /^(about|blob|data|javascript|mailto|tel):/i.test(trimmed);
}

/** 无空格且像 host / IP / localhost / 已有 scheme → 当网址。 */
export function looksLikeBrowserUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  if (hasExplicitScheme(trimmed)) return true;
  if (/^localhost(:\d+)?([/?#]|$)/i.test(trimmed)) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#]|$)/.test(trimmed)) return true;
  // host.tld 或带路径；单段词（nodejs）不当网址
  return /^[^\s.]+\.[^\s]+/.test(trimmed);
}

function withDefaultScheme(trimmed: string): string {
  if (hasExplicitScheme(trimmed)) return trimmed;
  // 本机优先 http，外站补 https（对齐 Chrome 空白页习惯）
  if (
    /^localhost(:\d+)?([/?#]|$)/i.test(trimmed) ||
    /^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#]|$)/.test(trimmed)
  ) {
    return `http://${trimmed}`;
  }
  return `https://${trimmed}`;
}

/** 空串返回 ""；调用方勿导航。 */
export function resolveBrowserOmniboxInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (looksLikeBrowserUrl(trimmed)) return withDefaultScheme(trimmed);
  return `${BING_SEARCH_PREFIX}${encodeURIComponent(trimmed)}`;
}
