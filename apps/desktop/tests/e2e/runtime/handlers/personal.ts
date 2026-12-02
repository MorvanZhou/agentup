import type { Request, Route } from "@playwright/test";

import { json } from "../http";
import type { RuntimeDeps } from "../deps";

/** e2e runtime mock：私人助理资料 */
export async function tryPersonal(
  deps: RuntimeDeps,
  route: Route,
  request: Request,
  path: string,
  url: URL,
): Promise<boolean> {
      if (request.method() === "GET" && path === "/personal-assistant/profile") {
        await json(route, 200, deps.personalProfile);
        return true;
      }
      if (request.method() === "PUT" && path === "/personal-assistant/profile") {
        const body = request.postDataJSON() as {
          name?: string;
          role?: string;
          background?: string;
          avatar_data_url?: string | null;
        };
        if (!body.name?.trim() || !body.role?.trim() || !body.background?.trim()) {
          await json(route, 400, { error: "请求无效" });
          return true;
        }
        if (body.avatar_data_url === null) {
          await json(route, 400, { error: "不支持移除头像" });
          return true;
        }
        deps.personalProfile = {
          name: body.name.trim(),
          role: body.role.trim(),
          background: body.background.trim(),
          avatar_url:
            typeof body.avatar_data_url === "string"
              ? body.avatar_data_url
              : deps.personalProfile.avatar_url,
        };
        await json(route, 200, deps.personalProfile);
        return true;
      }
  return false;
}
