import type { Hono } from "hono";

import {
  applyNetworkSettingsToProcessEnv,
  NetworkConfigError,
  networkSettingsBody,
  readNetworkSettings,
  validateNetworkSettings,
  writeNetworkSettings,
  type NetworkSettings,
} from "../../config/network/index.js";
import {
  bearer,
  json,
  LocalError,
  readJson,
  type LocalAppDeps,
  type LocalAppEnv,
} from "../http.js";

/** 本机网络 / 代理：机级 settings/network.json；游客可用。 */
export function registerNetworkRoutes(app: Hono<LocalAppEnv>, deps: LocalAppDeps): void {
  const { config } = deps;

  app.get("/settings/network", (c) => {
    bearer(c);
    return json(c, 200, networkSettingsBody(readNetworkSettings(config.userDataRoot)));
  });

  app.put("/settings/network", async (c) => {
    bearer(c);
    const body = await readJson(c);
    try {
      const next = validateNetworkSettings(body);
      const saved = writeNetworkSettings(config.userDataRoot, next);
      applyNetworkSettingsToProcessEnv(saved);
      return json(c, 200, networkSettingsBody(saved));
    } catch (error) {
      if (error instanceof NetworkConfigError) throw new LocalError(error.message, 400);
      throw error;
    }
  });
}

/** 测试辅助：从 PUT body 解析（与路由同形）。 */
export function networkSettingsFromBody(body: unknown): NetworkSettings {
  return validateNetworkSettings(body);
}
