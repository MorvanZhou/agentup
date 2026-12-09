/**
 * 可移植任务包：manifest.json + home/ 真文件。
 * 写出复用本机 zlib zip（local/agents/zip-dir），读入用已有的 yauzl。
 * 不把 files[]+base64 当权威格式。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { fromBufferPromise, type Entry, type ZipFile } from "yauzl";

import { writeZipFromDirectory } from "../../local/agents/zip-dir.js";
import { t, type UiLocale } from "../../i18n/index.js";
import {
  MAX_SCHEDULE_SINGLE_FILE_BYTES,
  MAX_SCHEDULE_TOTAL_FILES_BYTES,
  ScheduleError,
} from "./types.js";

const MANIFEST_NAME = "manifest.json";

export type TaskTemplateZipFile = {
  path: string;
  bytes: Buffer;
};

async function readZipEntry(zip: ZipFile, entry: Entry): Promise<Buffer> {
  const readStream = await zip.openReadStreamPromise(entry);
  const chunks: Buffer[] = [];
  for await (const chunk of readStream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/** 把 manifest 与 home 相对路径打成 zip 字节。 */
export function buildTaskTemplateZip(
  manifest: unknown,
  files: readonly TaskTemplateZipFile[],
): Buffer {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "agentup-task-template-"));
  const zipPath = `${stage}.zip`;
  try {
    fs.writeFileSync(path.join(stage, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`);
    for (const file of files) {
      const dest = path.join(stage, "home", ...file.path.split("/"));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, file.bytes);
    }
    // manifest 本身占一点体积，闸比 home 总字节略宽
    writeZipFromDirectory(stage, zipPath, {
      maxBytes: MAX_SCHEDULE_TOTAL_FILES_BYTES + 256 * 1024,
    });
    return fs.readFileSync(zipPath);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
    fs.rmSync(zipPath, { force: true });
  }
}

/**
 * 解开任务 zip。权威文件在 home/；跳过 ARTIFACT 与 macOS 杂项。
 * manifest 里若仍带旧 files[]，调用方应忽略，以 home/ 为准。
 */
export async function readTaskTemplateZip(
  bytes: Buffer,
  locale: UiLocale = "zh",
): Promise<{ manifest: unknown; files: TaskTemplateZipFile[] }> {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new ScheduleError(
      locale === "zh" ? "请上传 .task-template.zip 任务包" : "Upload a .task-template.zip package",
      400,
    );
  }
  let zip: ZipFile;
  try {
    zip = await fromBufferPromise(bytes, { lazyEntries: true });
  } catch {
    throw new ScheduleError(
      locale === "zh" ? "任务包无法打开" : "The task package could not be opened",
      400,
    );
  }

  let manifest: unknown = null;
  const files: TaskTemplateZipFile[] = [];
  let total = 0;
  for await (const entry of zip.eachEntry()) {
    const name = entry.fileName.replace(/\\/g, "/");
    if (!name || name.endsWith("/")) continue;
    const parts = name.split("/");
    if (parts.some((part) => part === ".." || part === ".")) {
      throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
    }
    if (name.startsWith("__MACOSX/") || parts.some((part) => part.startsWith("."))) continue;
    if (path.posix.isAbsolute(name)) {
      throw new ScheduleError(t("schedule.fileInvalidPath", locale), 400);
    }
    const declared = entry.uncompressedSize;
    if (declared > MAX_SCHEDULE_SINGLE_FILE_BYTES) {
      throw new ScheduleError(t("schedule.fileTooLarge", locale), 400);
    }

    if (name === MANIFEST_NAME) {
      manifest = JSON.parse((await readZipEntry(zip, entry)).toString("utf8")) as unknown;
      continue;
    }
    if (!name.startsWith("home/")) {
      throw new ScheduleError(
        locale === "zh"
          ? "任务包只能包含 manifest.json 和 home/ 里的文件"
          : "A task package may only contain manifest.json and files under home/",
        400,
      );
    }
    const rel = name.slice("home/".length);
    if (!rel || rel.split("/").includes("ARTIFACT")) continue;
    const data = await readZipEntry(zip, entry);
    if (data.length > MAX_SCHEDULE_SINGLE_FILE_BYTES) {
      throw new ScheduleError(t("schedule.fileTooLarge", locale), 400);
    }
    total += data.length;
    if (total > MAX_SCHEDULE_TOTAL_FILES_BYTES) {
      throw new ScheduleError(t("schedule.fileTooLarge", locale), 400);
    }
    files.push({ path: rel, bytes: data });
  }
  if (!manifest) {
    throw new ScheduleError(
      locale === "zh" ? "任务包缺少 manifest.json" : "The task package is missing manifest.json",
      400,
    );
  }
  return { manifest, files };
}
