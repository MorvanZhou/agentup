import type { UiLocale } from "../../../shared/model/runtime/runtime";

/** 拼 /app 深链：en 无前缀，zh 为 /zh/app。 */
export function buildRemoteAppUrl(
  webBase: string,
  locale: UiLocale,
  params: { deviceId: string; claim: string },
): string {
  const base = webBase.replace(/\/$/, "");
  const path = locale === "zh" ? "/zh/app" : "/app";
  const url = new URL(`${base}${path}`);
  url.searchParams.set("device", params.deviceId);
  url.searchParams.set("claim", params.claim);
  return url.toString();
}
