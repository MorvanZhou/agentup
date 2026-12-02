import type { Request, Route } from "@playwright/test";

import { json } from "../http";
import type { RuntimeDeps } from "../deps";

/** e2e runtime mock：模型 / Agent SDK 供应商 */
export async function tryProvider(
  deps: RuntimeDeps,
  route: Route,
  request: Request,
  path: string,
  url: URL,
): Promise<boolean> {
      if (request.method() === "GET" && path === "/settings/provider") {
        await json(route, 200, deps.providerSettings);
        return true;
      }
      // ── 本地 Agent App：安装 / 登录 / 登出 / 模型 / 卸载（.cursor/skills/agentup-sdk-adapter） ──
      const sdkAgent = path.match(/^\/settings\/provider\/agents\/([^/]+)(.*)$/);
      if (sdkAgent) {
        const templateId = decodeURIComponent(sdkAgent[1]!);
        const rest = sdkAgent[2] ?? "";
        if (templateId !== "codebuddy-sdk") {
          await json(route, 400, { error: "未知的本地接入" });
          return true;
        }
        if (request.method() === "POST" && rest === "/install") {
          deps.sdkInstallJobId = `sdk-install-${Date.now()}`;
          deps.sdkInstallPolls = 0;
          deps.sdkRow().state = "installing";
          deps.sdkRow().last_error = null;
          await json(route, 200, { job_id: deps.sdkInstallJobId });
          return true;
        }
        // 取消接入：杀进行中 job，状态打回待接入（与 runtime cancel 对齐）
        const installCancel = rest.match(/^\/install\/([^/]+)\/cancel$/);
        if (request.method() === "POST" && installCancel) {
          const jobId = decodeURIComponent(installCancel[1]!);
          if (jobId !== deps.sdkInstallJobId) {
            await json(route, 400, { error: "安装任务不存在" });
            return true;
          }
          deps.sdkInstallJobId = null;
          deps.sdkInstallPolls = 0;
          deps.sdkRow().state = "not_installed";
          deps.sdkRow().installed_version = null;
          deps.sdkRow().last_error = null;
          await json(route, 200, deps.providerSettings);
          return true;
        }
        const installJob = rest.match(/^\/install\/([^/]+)$/);
        if (request.method() === "GET" && installJob) {
          const jobId = decodeURIComponent(installJob[1]!);
          if (jobId !== deps.sdkInstallJobId) {
            await json(route, 404, { error: "安装任务不存在" });
            return true;
          }
          deps.sdkInstallPolls += 1;
          // 前几轮保持 downloading，便于「取消接入」测例点到按钮；第 8 轮起完成
          if (deps.sdkInstallPolls < 8) {
            await json(route, 200, {
              job_id: jobId,
              template_id: templateId,
              phase: "downloading",
              detail: "正在下载接入组件…",
            });
            return true;
          }
          deps.sdkRow().state = "not_logged_in";
          deps.sdkRow().installed_version = "0.3.295";
          deps.sdkRow().models = [];
          deps.sdkRow().account_label = null;
          deps.rebuildAvailableModels();
          await json(route, 200, {
            job_id: jobId,
            template_id: templateId,
            phase: "done",
          });
          return true;
        }
        if (request.method() === "POST" && rest === "/login") {
          if (deps.sdkRow().state === "not_installed") {
            await json(route, 400, { error: "尚未接入，请先开始接入" });
            return true;
          }
          // 记住站点偏好：中国站 internal / 国际站 external
          const body = (request.postDataJSON() ?? {}) as { environment?: string };
          if (body.environment === "internal" || body.environment === "external") {
            deps.sdkRow().auth_environment = body.environment;
          }
          deps.sdkRow().state = "logging_in";
          await json(route, 200, {
            auth_url: "https://example.com/codebuddy-login",
            state: "logging_in",
          });
          return true;
        }
        if (request.method() === "POST" && rest === "/login-check") {
          deps.sdkRow().state = "ready";
          deps.sdkRow().account_label = "mock-sdk-user";
          deps.sdkRow().models = [...deps.defaultSdkModels];
          deps.sdkRow().last_error = null;
          deps.rebuildAvailableModels();
          await json(route, 200, {
            auth_url: null,
            state: "ready",
            account_label: "mock-sdk-user",
          });
          return true;
        }
        if (request.method() === "POST" && rest === "/logout") {
          deps.sdkRow().state = "not_logged_in";
          deps.sdkRow().account_label = null;
          deps.sdkRow().models = [];
          deps.clearSdkModelsFromSelection();
          deps.rebuildAvailableModels();
          await json(route, 200, deps.providerSettings);
          return true;
        }
        if (request.method() === "POST" && rest === "/models") {
          if (deps.sdkRow().state !== "ready") {
            await json(route, 400, { error: "请先登录本地 Agent App" });
            return true;
          }
          deps.sdkRow().models = [
            ...deps.defaultSdkModels,
            { id: "claude-opus-4", name: "Claude-Opus-4", credits: 5 },
          ];
          deps.rebuildAvailableModels();
          await json(route, 200, deps.providerSettings);
          return true;
        }
        if (request.method() === "DELETE" && rest === "") {
          deps.sdkRow().state = "not_installed";
          deps.sdkRow().installed_version = null;
          deps.sdkRow().account_label = null;
          deps.sdkRow().models = [];
          deps.sdkRow().last_error = null;
          deps.sdkInstallJobId = null;
          deps.clearSdkModelsFromSelection();
          deps.rebuildAvailableModels();
          await json(route, 200, deps.providerSettings);
          return true;
        }
      }
      if (request.method() === "PUT" && path === "/settings/provider/runtime-secrets") {
        await json(route, 200, { ok: true });
        return true;
      }
      if (request.method() === "POST" && path === "/settings/provider/connections") {
        const body = request.postDataJSON() as {
          template_id: string;
          base_url?: string;
          api_key_cipher?: string;
          clear_api_key?: boolean;
          custom_model_id?: string;
        };
        const template =
          deps.providerSettings.templates.find((item) => item.id === body.template_id) ?? deps.ollamaTemplate;
        const existing = deps.providerSettings.connections.find((item) => item.template_id === body.template_id);
        const customModelIds = [...(existing?.custom_model_ids ?? [])];
        if (body.custom_model_id && !customModelIds.includes(body.custom_model_id)) {
          customModelIds.push(body.custom_model_id);
        }
        const connection = {
          template_id: body.template_id,
          base_url: (body.base_url ?? existing?.base_url ?? "").replace(/\/+$/, ""),
          api_key_cipher: body.clear_api_key ? undefined : body.api_key_cipher ?? existing?.api_key_cipher,
          custom_model_ids: customModelIds,
          discovered_model_ids: existing?.discovered_model_ids ?? [],
          has_api_key:
            (!body.clear_api_key && Boolean(body.api_key_cipher || existing?.api_key_cipher)) ||
            body.template_id === "ollama",
          pi_provider_id: template.pi_provider_id,
          requires_api_key: template.requires_api_key,
          vendor_id: template.vendor_id,
          vendor_label: template.vendor_label,
          option_label: template.option_label,
          label: template.label,
        };
        const connections = [
          ...deps.providerSettings.connections.filter((item) => item.template_id !== body.template_id),
          connection,
        ];
        const modelId = body.custom_model_id || template.default_model_id || customModelIds[0];
        let enabledModels = [...deps.providerSettings.enabled_models];
        let activeModel = deps.providerSettings.active_model;
        if (modelId && !activeModel) {
          activeModel = { template_id: body.template_id, model_id: modelId };
          if (!enabledModels.some((item) => item.template_id === body.template_id && item.model_id === modelId)) {
            enabledModels = [...enabledModels, activeModel];
          }
        } else if (modelId) {
          const ref = { template_id: body.template_id, model_id: modelId };
          if (
            !enabledModels.some(
              (item) => item.template_id === ref.template_id && item.model_id === ref.model_id,
            )
          ) {
            enabledModels = [...enabledModels, ref];
          }
        }
        deps.providerSettings = {
          ...deps.providerSettings,
          connections,
          enabled_models: enabledModels,
          active_model: activeModel,
          configured: Boolean(activeModel),
        };
        deps.rebuildAvailableModels();
        await json(route, 200, deps.providerSettings);
        return true;
      }
      if (
        request.method() === "POST" &&
        path.startsWith("/settings/provider/connections/") &&
        path.endsWith("/refresh-models")
      ) {
        const templateId = decodeURIComponent(
          path.slice("/settings/provider/connections/".length, -"/refresh-models".length),
        );
        const connection = deps.providerSettings.connections.find((item) => item.template_id === templateId);
        if (!connection) {
          await json(route, 400, { error: "请先配置该服务商" });
          return true;
        }
        const template = deps.providerSettings.templates.find((item) => item.id === templateId);
        if (!template?.supports_model_discovery) {
          await json(route, 400, { error: "该服务商不支持自动拉取模型列表" });
          return true;
        }
        const discovered = ["qwen3:4b", "llama3.2:3b"];
        connection.discovered_model_ids = discovered;
        let enabledModels = [...deps.providerSettings.enabled_models];
        let activeModel = deps.providerSettings.active_model;
        if (!activeModel) {
          activeModel = { template_id: templateId, model_id: discovered[0]! };
          enabledModels = [...enabledModels, activeModel];
        }
        deps.providerSettings = {
          ...deps.providerSettings,
          enabled_models: enabledModels,
          active_model: activeModel,
          configured: Boolean(activeModel),
        };
        deps.rebuildAvailableModels();
        await json(route, 200, deps.providerSettings);
        return true;
      }
      if (
        request.method() === "DELETE" &&
        path.startsWith("/settings/provider/connections/") &&
        path.includes("/custom-models/")
      ) {
        const rest = path.slice("/settings/provider/connections/".length);
        const marker = "/custom-models/";
        const at = rest.indexOf(marker);
        const templateId = decodeURIComponent(rest.slice(0, at));
        const modelId = decodeURIComponent(rest.slice(at + marker.length));
        const connection = deps.providerSettings.connections.find((item) => item.template_id === templateId);
        if (!connection) {
          await json(route, 400, { error: "请先配置该服务商" });
          return true;
        }
        if (!connection.custom_model_ids.includes(modelId)) {
          await json(route, 400, { error: "只能移除手动添加的模型" });
          return true;
        }
        connection.custom_model_ids = connection.custom_model_ids.filter((id: string) => id !== modelId);
        let enabledModels = deps.providerSettings.enabled_models.filter(
          (item) => !(item.template_id === templateId && item.model_id === modelId),
        );
        let activeModel = deps.providerSettings.active_model;
        if (activeModel?.template_id === templateId && activeModel.model_id === modelId) {
          activeModel = enabledModels.find((item) => item.template_id === templateId) ?? enabledModels[0] ?? null;
        }
        deps.providerSettings = {
          ...deps.providerSettings,
          enabled_models: enabledModels,
          active_model: activeModel,
          configured: Boolean(activeModel),
        };
        deps.rebuildAvailableModels();
        await json(route, 200, deps.providerSettings);
        return true;
      }
      if (request.method() === "DELETE" && path.startsWith("/settings/provider/connections/")) {
        const templateId = decodeURIComponent(path.slice("/settings/provider/connections/".length));
        // refresh-models 已在上方处理；此处忽略带斜杠的子路径
        if (templateId.includes("/")) {
          await json(route, 404, { error: "not found" });
          return true;
        }
        const connections = deps.providerSettings.connections.filter((item) => item.template_id !== templateId);
        let enabledModels = deps.providerSettings.enabled_models.filter((item) => item.template_id !== templateId);
        let activeModel =
          deps.providerSettings.active_model?.template_id === templateId ? null : deps.providerSettings.active_model;
        if (!activeModel && enabledModels.length > 0) activeModel = enabledModels[0]!;
        deps.providerSettings = {
          ...deps.providerSettings,
          connections,
          enabled_models: enabledModels,
          active_model: activeModel,
          configured: Boolean(activeModel),
        };
        deps.rebuildAvailableModels();
        await json(route, 200, deps.providerSettings);
        return true;
      }
      if (request.method() === "POST" && path === "/settings/provider/models/enabled") {
        const body = request.postDataJSON() as {
          template_id: string;
          model_id: string;
          enabled: boolean;
        };
        const key = `${body.template_id}::${body.model_id}`;
        let enabledModels = [...deps.providerSettings.enabled_models];
        let activeModel = deps.providerSettings.active_model;
        const exists = enabledModels.some(
          (item) => item.template_id === body.template_id && item.model_id === body.model_id,
        );
        if (body.enabled && !exists) {
          enabledModels.push({ template_id: body.template_id, model_id: body.model_id });
          if (!activeModel) activeModel = { template_id: body.template_id, model_id: body.model_id };
        }
        if (!body.enabled && exists) {
          enabledModels = enabledModels.filter(
            (item) => !(item.template_id === body.template_id && item.model_id === body.model_id),
          );
          if (activeModel && `${activeModel.template_id}::${activeModel.model_id}` === key) {
            activeModel = enabledModels[0] ?? null;
          }
        }
        deps.providerSettings = {
          ...deps.providerSettings,
          enabled_models: enabledModels,
          active_model: activeModel,
          configured: enabledModels.length > 0,
        };
        deps.rebuildAvailableModels();
        await json(route, 200, deps.providerSettings);
        return true;
      }
      if (request.method() === "POST" && path === "/settings/provider/models/active") {
        const body = request.postDataJSON() as { template_id: string; model_id: string };
        let enabledModels = [...deps.providerSettings.enabled_models];
        if (
          !enabledModels.some(
            (item) => item.template_id === body.template_id && item.model_id === body.model_id,
          )
        ) {
          enabledModels.push({ template_id: body.template_id, model_id: body.model_id });
        }
        deps.providerSettings = {
          ...deps.providerSettings,
          enabled_models: enabledModels,
          active_model: { template_id: body.template_id, model_id: body.model_id },
          configured: true,
        };
        deps.rebuildAvailableModels();
        await json(route, 200, deps.providerSettings);
        return true;
      }
  return false;
}
