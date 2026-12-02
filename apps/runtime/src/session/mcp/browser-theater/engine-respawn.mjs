/**
 * Browser MCP 引擎漂移：审批改 guest/system 后，已活着的上游是否必须杀掉重拉。
 * 纯函数，便于 L0 行为测（勿只靠 hub 源码字符串断言）。
 */

/**
 * @param {{ legacySystem?: boolean, choice?: "guest" | "system" | null }} input
 * @returns {"guest" | "system"}
 */
export function resolveDesiredBrowserEngine(input) {
  const legacy = Boolean(input?.legacySystem);
  const choice = input?.choice === "system" || input?.choice === "guest" ? input.choice : null;
  return legacy || choice === "system" ? "system" : "guest";
}

/**
 * 已拉起引擎与当前偏好不一致 → 必须重拉（否则选了系统有窗仍钉着 Guest CDP）。
 * @param {"guest" | "system" | null | undefined} spawnedEngine
 * @param {"guest" | "system"} desiredEngine
 */
export function shouldRespawnForEngineDrift(spawnedEngine, desiredEngine) {
  if (!spawnedEngine || (spawnedEngine !== "guest" && spawnedEngine !== "system")) {
    return false;
  }
  if (desiredEngine !== "guest" && desiredEngine !== "system") return false;
  return spawnedEngine !== desiredEngine;
}
