import type { UiLocale } from "../../i18n/index.js";
import { getExecutor } from "./executors/registry.js";
import { ScheduleError, type ScheduleLinkedSurface } from "./types.js";
import type { TaskTrigger } from "./task-shape.js";

/** 市场与本地文件交换的可移植任务包；不含用户、运行记录或本机连接。 */
export const TASK_TEMPLATE_SCHEMA_VERSION = 1 as const;

export type TaskTemplateFile = {
  path: string;
  contentBase64: string;
};

export type TaskTemplate =
  | {
      schemaVersion: typeof TASK_TEMPLATE_SCHEMA_VERSION;
      title: string;
      description?: string;
      triggers: TaskTrigger[];
      executor: { kind: "code"; command: string };
      files: TaskTemplateFile[];
    }
  | {
      schemaVersion: typeof TASK_TEMPLATE_SCHEMA_VERSION;
      title: string;
      description?: string;
      triggers: TaskTrigger[];
      executor: {
        kind: "model";
        prompt: string;
        modelBinding: { provider: { templateId: string; modelId: string } };
      };
      files: TaskTemplateFile[];
    };

export type ImportTaskTemplateOptions = {
  linkedSurfaces?: ScheduleLinkedSurface[];
  unattendedAck: boolean;
  locale?: UiLocale;
};

export function isTaskTemplate(value: unknown): value is TaskTemplate {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (
    record.schemaVersion !== TASK_TEMPLATE_SCHEMA_VERSION ||
    typeof record.title !== "string" ||
    !Array.isArray(record.triggers) ||
    record.triggers.length === 0 ||
    !Array.isArray(record.files) ||
    !record.executor ||
    typeof record.executor !== "object" ||
    Array.isArray(record.executor)
  ) {
    return false;
  }
  const executor = record.executor as Record<string, unknown>;
  const plugin = typeof executor.kind === "string" ? getExecutor(executor.kind) : undefined;
  if (!plugin) return false;
  if (!plugin.requiresProvider) return typeof executor.command === "string";
  if (typeof executor.prompt !== "string") return false;
  const binding = executor.modelBinding;
  if (!binding || typeof binding !== "object" || Array.isArray(binding)) return false;
  const provider = (binding as Record<string, unknown>).provider;
  return Boolean(
    provider &&
      typeof provider === "object" &&
      !Array.isArray(provider) &&
      typeof (provider as Record<string, unknown>).templateId === "string" &&
      typeof (provider as Record<string, unknown>).modelId === "string",
  );
}

export function requireTaskTemplate(value: unknown, locale: UiLocale = "zh"): TaskTemplate {
  if (!isTaskTemplate(value)) {
    throw new ScheduleError(
      locale === "zh"
        ? "自动任务格式不正确。请使用 .task-template.zip；带 files 的旧 JSON 仍可导入一次"
        : "The automated task is not valid. Use a .task-template.zip; an older JSON file with files can still be imported once",
      400,
    );
  }
  return value;
}

/** zip 里的 manifest 不含 files[]；旧 files 字段一律忽略。 */
export type TaskTemplateManifest = Omit<TaskTemplate, "files">;

export function requireTaskTemplateManifest(value: unknown, locale: UiLocale = "zh"): TaskTemplateManifest {
  const probe =
    value && typeof value === "object" && !Array.isArray(value)
      ? { ...(value as Record<string, unknown>), files: [] }
      : value;
  const template = requireTaskTemplate(probe, locale);
  const { files: _files, ...manifest } = template;
  return manifest;
}
