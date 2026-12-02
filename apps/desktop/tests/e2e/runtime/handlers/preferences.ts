import type { Request, Route } from "@playwright/test";

import { json } from "../http";
import type { RuntimeDeps } from "../deps";

/** e2e runtime mock：偏好与桌面 state */
export async function tryPreferences(
  deps: RuntimeDeps,
  route: Route,
  request: Request,
  path: string,
  url: URL,
): Promise<boolean> {
      if (request.method() === "GET" && path === "/preferences") {
        await json(route, 200, {
          theme_mode: deps.themeMode,
          skip_edit_resend_confirm: deps.skipEditResendConfirm,
          ui_locale: deps.uiLocale,
          chat_font_size: deps.chatFontSize,
        });
        return true;
      }
      if (request.method() === "PUT" && path === "/preferences") {
        const body = request.postDataJSON() as {
          theme_mode?: string;
          skip_edit_resend_confirm?: boolean;
          ui_locale?: string;
          chat_font_size?: string;
        };
        if (body.theme_mode !== undefined) {
          if (body.theme_mode !== "system" && body.theme_mode !== "light" && body.theme_mode !== "dark") {
            await json(route, 400, { error: "theme_mode 无效" });
            return true;
          }
          deps.themeMode = body.theme_mode;
        }
        if (body.skip_edit_resend_confirm !== undefined) {
          if (typeof body.skip_edit_resend_confirm !== "boolean") {
            await json(route, 400, { error: "skip_edit_resend_confirm 无效" });
            return true;
          }
          deps.skipEditResendConfirm = body.skip_edit_resend_confirm;
        }
        if (body.ui_locale !== undefined) {
          if (body.ui_locale !== "zh" && body.ui_locale !== "en") {
            await json(route, 400, { error: "ui_locale 无效" });
            return true;
          }
          deps.uiLocale = body.ui_locale;
        }
        if (body.chat_font_size !== undefined) {
          if (body.chat_font_size !== "sm" && body.chat_font_size !== "md" && body.chat_font_size !== "lg") {
            await json(route, 400, { error: "chat_font_size 无效" });
            return true;
          }
          deps.chatFontSize = body.chat_font_size;
        }
        if (
          body.theme_mode === undefined &&
          body.skip_edit_resend_confirm === undefined &&
          body.ui_locale === undefined &&
          body.chat_font_size === undefined
        ) {
          await json(route, 400, { error: "至少提供一项偏好" });
          return true;
        }
        await json(route, 200, {
          theme_mode: deps.themeMode,
          skip_edit_resend_confirm: deps.skipEditResendConfirm,
          ui_locale: deps.uiLocale,
          chat_font_size: deps.chatFontSize,
        });
        return true;
      }
      if (request.method() === "GET" && path === "/state") {
        await json(route, 200, {
          unread: deps.uiUnread,
          previews: deps.uiPreviews,
          last_active_at: deps.uiLastActiveAt,
          open_surface: deps.uiOpenSurface,
          command_allow: {},
        });
        return true;
      }
      if (request.method() === "POST" && path === "/state") {
        const body = request.postDataJSON() as {
          unread: Record<string, number>;
          previews: Record<string, string>;
          last_active_at: Record<string, number>;
          open_surface?: { kind: "agent" | "group"; id: string } | null;
        };
        deps.uiUnread = {};
        for (const [agentId, count] of Object.entries(body.unread)) {
          if (typeof count === "number" && count > 0) deps.uiUnread[agentId] = count;
        }
        deps.uiPreviews = {};
        for (const [agentId, text] of Object.entries(body.previews)) {
          if (typeof text === "string" && text.trim()) deps.uiPreviews[agentId] = text.trim();
        }
        deps.uiLastActiveAt = {};
        for (const [agentId, at] of Object.entries(body.last_active_at ?? {})) {
          if (typeof at === "number" && Number.isInteger(at) && at > 0) deps.uiLastActiveAt[agentId] = at;
        }
        if ("open_surface" in body) {
          const surface = body.open_surface;
          if (
            surface &&
            typeof surface === "object" &&
            (surface.kind === "agent" || surface.kind === "group") &&
            typeof surface.id === "string" &&
            surface.id.trim()
          ) {
            deps.uiOpenSurface = { kind: surface.kind, id: surface.id };
          } else {
            deps.uiOpenSurface = null;
          }
        }
        await json(route, 200, {
          unread: deps.uiUnread,
          previews: deps.uiPreviews,
          last_active_at: deps.uiLastActiveAt,
          open_surface: deps.uiOpenSurface,
          command_allow: {},
        });
        return true;
      }
  return false;
}
