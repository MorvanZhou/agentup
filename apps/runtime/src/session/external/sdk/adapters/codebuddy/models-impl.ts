import { ConfigError } from "../../../../../config/load.js";
import { getProviderTemplate } from "../../../../../config/provider-templates.js";
import {
  agentSdkModels,
  MODEL_CATALOG_UNAVAILABLE,
  setAgentSdkModels,
  throwModelCatalogUnavailable,
} from "../../../../../config/provider/index.js";
import { positiveTokenCount, withTokenLimits } from "../../host/model-meta.js";
import {
  DeadlineError,
  installedCliPath,
  loadCodebuddyModule,
  withDeadline,
  type CodebuddySession,
} from "./load.js";

/** 主查询预算；失败后再给短二次（合计约 15s，避免串 60s）。 */
const MODEL_QUERY_PRIMARY_MS = 10_000;
const MODEL_QUERY_FALLBACK_MS = 5_000;
const MAX_AGENT_SDK_MODELS = 200;
const RETRY_COOLDOWN_MS = 60_000;
const MODEL_ERROR_DETAIL_MAX = 120;

export interface AgentSdkModel {
  id: string;
  name: string;
  credits?: number;
  contextWindow?: number;
  maxTokens?: number;
}

/** 测例可压短超时；生产走默认预算。 */
export interface FetchCodebuddyModelsOptions {
  primaryTimeoutMs?: number;
  fallbackTimeoutMs?: number;
}

const lastAttempt = new Map<string, number>();

export async function fetchAgentSdkModels(
  userDataRoot: string,
  templateId: string,
  options: FetchCodebuddyModelsOptions = {},
): Promise<AgentSdkModel[]> {
  const template = getProviderTemplate(templateId);
  if (!template?.agentSdk) throw new ConfigError("该接入方式没有本地模型目录");
  const sdk = await loadCodebuddyModule(userDataRoot, templateId);
  const createSession = sdk.unstable_v2_createSession;
  if (typeof createSession !== "function") throw new ConfigError("本地 SDK 不支持查询模型");

  const primaryMs = options.primaryTimeoutMs ?? MODEL_QUERY_PRIMARY_MS;
  const fallbackMs = options.fallbackTimeoutMs ?? MODEL_QUERY_FALLBACK_MS;
  const timeoutMessage = "拉取超时，请检查网络或 VPN";

  const cliPath = installedCliPath(userDataRoot, templateId);
  const session: CodebuddySession = createSession.call(sdk, {
    ...(cliPath ? { pathToCodebuddyCode: cliPath } : {}),
  });
  try {
    let models: AgentSdkModel[] = [];
    let lastFailure: unknown;

    const rawQuery = session.getAvailableModelsRaw;
    if (typeof rawQuery === "function") {
      try {
        const raw = await withDeadline(rawQuery.call(session), primaryMs, timeoutMessage);
        models = normalizeModels(raw);
      } catch (error) {
        lastFailure = error;
      }
    }

    // raw 空或失败：短二次走 plain；无 raw 时 plain 用主预算
    if (!models.length) {
      const query = session.getAvailableModels;
      if (typeof query !== "function") {
        if (lastFailure) throw modelCatalogErrorFrom(lastFailure);
        throw new ConfigError("本地 SDK 不支持查询模型");
      }
      const secondMs = typeof rawQuery === "function" ? fallbackMs : primaryMs;
      try {
        const plain = await withDeadline(query.call(session), secondMs, timeoutMessage);
        models = normalizeModels(plain);
      } catch (error) {
        lastFailure = lastFailure ?? error;
      }
    }

    if (!models.length) {
      if (lastFailure) throw modelCatalogErrorFrom(lastFailure);
      throwModelCatalogUnavailable();
    }
    return models;
  } finally {
    try {
      session.close?.();
    } catch {
      /* 关不掉也别挡住结果 */
    }
  }
}

export async function refreshAgentSdkModels(
  userDataRoot: string,
  templateId: string,
  options: FetchCodebuddyModelsOptions = {},
): Promise<AgentSdkModel[]> {
  const models = await fetchAgentSdkModels(userDataRoot, templateId, options);
  setAgentSdkModels(userDataRoot, templateId, models);
  return models;
}

export async function ensureAgentSdkModels(
  userDataRoot: string,
  templateId: string,
): Promise<void> {
  if (agentSdkModels(userDataRoot, templateId).length > 0) return;
  const last = lastAttempt.get(templateId) ?? 0;
  if (Date.now() - last < RETRY_COOLDOWN_MS) return;
  lastAttempt.set(templateId, Date.now());
  try {
    await refreshAgentSdkModels(userDataRoot, templateId);
  } catch {
    /* 查不到模型不推翻已登录状态 */
  }
}

export async function syncAgentSdkModelsAfterLogin(
  userDataRoot: string,
  templateId: string,
  options?: { accountChanged?: boolean },
): Promise<void> {
  if (!options?.accountChanged) {
    await ensureAgentSdkModels(userDataRoot, templateId);
    return;
  }
  setAgentSdkModels(userDataRoot, templateId, []);
  lastAttempt.delete(templateId);
  try {
    await refreshAgentSdkModels(userDataRoot, templateId);
  } catch {
    /* 查不到就先空着 */
  }
}

/** 测例 / 探针共用：归一 CodeBuddy 目录行（含窗口字段）。 */
export function normalizeCodebuddyModels(raw: unknown): AgentSdkModel[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentSdkModel[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as {
      modelId?: unknown;
      id?: unknown;
      name?: unknown;
      credits?: unknown;
      maxInputTokens?: unknown;
      maxOutputTokens?: unknown;
      contextWindow?: unknown;
    };
    const id =
      typeof record.modelId === "string"
        ? record.modelId.trim()
        : typeof record.id === "string"
          ? record.id.trim()
          : "";
    if (!id || seen.has(id)) continue;
    const name = (typeof record.name === "string" && record.name.trim()) || id;
    seen.add(id);
    const credits = creditRateOf(record.credits);
    // 优先 maxInputTokens；否则 contextWindow 数值或 { defaultLength }
    const contextWindow =
      positiveTokenCount(record.maxInputTokens) ?? readCodebuddyContextWindow(record.contextWindow);
    const maxTokens = positiveTokenCount(record.maxOutputTokens);
    out.push(
      withTokenLimits({
        id,
        name,
        ...(credits === undefined ? {} : { credits }),
        ...(contextWindow === undefined ? {} : { contextWindow }),
        ...(maxTokens === undefined ? {} : { maxTokens }),
      }),
    );
    if (out.length >= MAX_AGENT_SDK_MODELS) break;
  }
  return out;
}

function normalizeModels(raw: unknown): AgentSdkModel[] {
  return normalizeCodebuddyModels(raw);
}

/** CodeBuddy：纯数字，或 `{ defaultLength }` / `{ default }`。 */
function readCodebuddyContextWindow(value: unknown): number | undefined {
  const direct = positiveTokenCount(value);
  if (direct !== undefined) return direct;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as { defaultLength?: unknown; default?: unknown };
  return positiveTokenCount(row.defaultLength) ?? positiveTokenCount(row.default);
}

export function creditRateOf(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : undefined;
  if (typeof value !== "string") return undefined;
  const matched = /(\d+(?:\.\d+)?)/.exec(value);
  if (!matched) return undefined;
  const rate = Number(matched[1]);
  return Number.isFinite(rate) && rate >= 0 ? rate : undefined;
}

/** 统一前缀 + 可执行 detail（超时 / 网络）；空 detail 回落笼统句。 */
export function modelCatalogErrorFrom(error: unknown): ConfigError {
  if (error instanceof DeadlineError) {
    return new ConfigError(`${MODEL_CATALOG_UNAVAILABLE}（${error.message}）`);
  }
  const detail = error instanceof Error ? error.message.trim() : "";
  if (!detail) return new ConfigError(MODEL_CATALOG_UNAVAILABLE);
  const short =
    detail.length > MODEL_ERROR_DETAIL_MAX
      ? `${detail.slice(0, MODEL_ERROR_DETAIL_MAX - 1)}…`
      : detail;
  return new ConfigError(`${MODEL_CATALOG_UNAVAILABLE}（${short}）`);
}
