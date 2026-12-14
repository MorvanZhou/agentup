/**
 * 导出排障诊断包：日志尾、近 1 天会话、脱敏配置 → zip。
 * 不引入额外依赖（deflateRaw + ZIP 本地/中央目录头，对齐 runtime zip-dir）。
 */

const fs = require("node:fs");
const path = require("node:path");
const { crc32, deflateRawSync } = require("node:zlib");

const DAY_MS = 24 * 60 * 60 * 1000;
const LOG_TAIL_BYTES = 5 * 1024 * 1024;
const HOST_LOG_TAIL_BYTES = 2 * 1024 * 1024;
const BACKGROUND_LOG_TAIL_BYTES = 1 * 1024 * 1024;
const SESSION_BUDGET_BYTES = 30 * 1024 * 1024;
const ZIP_MAX_BYTES = 50 * 1024 * 1024;

/**
 * @param {number} [nowMs]
 * @returns {string}
 */
function defaultExportZipName(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  return `AgentUp-logs-${stamp}.zip`;
}

/**
 * 读文件尾部（无轮转日志可能很大）。
 * @param {string} filePath
 * @param {number} maxBytes
 * @returns {{ data: Buffer, truncated: boolean, totalBytes: number } | null}
 */
function readFileTail(filePath, maxBytes) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null;
  const totalBytes = fs.statSync(filePath).size;
  if (totalBytes <= maxBytes) {
    return { data: fs.readFileSync(filePath), truncated: false, totalBytes };
  }
  const fd = fs.openSync(filePath, "r");
  try {
    const data = Buffer.alloc(maxBytes);
    fs.readSync(fd, data, 0, maxBytes, totalBytes - maxBytes);
    return { data, truncated: true, totalBytes };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * @param {unknown} value
 * @returns {unknown}
 */
function redactProviderJson(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const root = /** @type {Record<string, unknown>} */ ({ ...value });
  const connections = root.connections;
  if (Array.isArray(connections)) {
    root.connections = connections.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      const next = { .../** @type {Record<string, unknown>} */ (item) };
      if ("apiKeyCipher" in next) {
        next.hasApiKey = Boolean(next.apiKeyCipher);
        delete next.apiKeyCipher;
      }
      return next;
    });
  }
  return root;
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function listUserIds(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/**
 * @param {string} dir
 * @param {(name: string) => boolean} [filter]
 * @returns {string[]}
 */
function listFiles(dir, filter) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && (!filter || filter(entry.name)))
    .map((entry) => path.join(dir, entry.name));
}

/**
 * @param {string} filePath
 * @param {number} cutoffMs
 * @returns {boolean}
 */
function isRecentFile(filePath, cutoffMs) {
  try {
    return fs.statSync(filePath).mtimeMs >= cutoffMs;
  } catch {
    return false;
  }
}

/**
 * @param {string} markerPath
 * @returns {{ exists: boolean, content?: string }}
 */
function readReadyMarker(markerPath) {
  if (!fs.existsSync(markerPath) || !fs.statSync(markerPath).isFile()) {
    return { exists: false };
  }
  try {
    return { exists: true, content: fs.readFileSync(markerPath, "utf8").trim().slice(0, 200) };
  } catch {
    return { exists: true };
  }
}

/**
 * @param {{
 *   agentDataRoot: string,
 *   logsPath: string,
 *   zipPath: string,
 *   meta?: {
 *     appVersion?: string,
 *     electronVersion?: string,
 *     locale?: string,
 *     packaged?: boolean,
 *     platform?: string,
 *     arch?: string,
 *     nowMs?: number,
 *   },
 *   sessionBudgetBytes?: number,
 *   zipMaxBytes?: number,
 * }} input
 */
async function exportDiagnosticsBundle(input) {
  const nowMs = input.meta?.nowMs ?? Date.now();
  const cutoffMs = nowMs - DAY_MS;
  const sessionBudget = input.sessionBudgetBytes ?? SESSION_BUDGET_BYTES;
  const zipMaxBytes = input.zipMaxBytes ?? ZIP_MAX_BYTES;
  const agentRoot = path.resolve(input.agentDataRoot);
  const logsPath = path.resolve(input.logsPath);
  const zipPath = path.resolve(input.zipPath);

  /** @type {Map<string, Buffer>} */
  const entries = new Map();
  /** @type {string[]} */
  const included = [];
  /** @type {string[]} */
  const notes = [];

  /**
   * @param {string} archivePath
   * @param {Buffer | string} data
   */
  const put = (archivePath, data) => {
    const normalized = archivePath.replace(/\\/g, "/");
    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    entries.set(normalized, buf);
    included.push(normalized);
  };

  /**
   * @param {string} archivePath
   * @param {string} sourcePath
   * @param {number} maxBytes
   */
  const putTail = (archivePath, sourcePath, maxBytes) => {
    const tail = readFileTail(sourcePath, maxBytes);
    if (!tail) {
      notes.push(`missing:${archivePath}`);
      return;
    }
    put(archivePath, tail.data);
    if (tail.truncated) {
      notes.push(`truncated:${archivePath}:kept=${tail.data.byteLength}:total=${tail.totalBytes}`);
    }
  };

  // —— 壳层日志 ——
  putTail("logs/main.log", path.join(logsPath, "main.log"), LOG_TAIL_BYTES);
  putTail("logs/runtime.log", path.join(logsPath, "runtime.log"), LOG_TAIL_BYTES);

  // —— 平台 MCP 宿主日志 ——
  putTail(
    "runtime/browser-use.host.log",
    path.join(agentRoot, "runtime", "browser-use.host.log"),
    HOST_LOG_TAIL_BYTES,
  );
  putTail(
    "runtime/computer-use.host.log",
    path.join(agentRoot, "runtime", "computer-use.host.log"),
    HOST_LOG_TAIL_BYTES,
  );

  // —— 机级配置（脱敏） ——
  const providerPath = path.join(agentRoot, "settings", "provider.json");
  if (fs.existsSync(providerPath) && fs.statSync(providerPath).isFile()) {
    try {
      const raw = JSON.parse(fs.readFileSync(providerPath, "utf8"));
      put(
        "settings/provider.redacted.json",
        `${JSON.stringify(redactProviderJson(raw), null, 2)}\n`,
      );
    } catch (error) {
      notes.push(`provider_parse_failed:${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    notes.push("missing:settings/provider.json");
  }

  for (const name of ["network.json", "model-catalog.json"]) {
    const source = path.join(agentRoot, "settings", name);
    if (fs.existsSync(source) && fs.statSync(source).isFile()) {
      put(`settings/${name}`, fs.readFileSync(source));
    }
  }

  const browserEngine = path.join(agentRoot, "runtime", "browser-engine.json");
  if (fs.existsSync(browserEngine) && fs.statSync(browserEngine).isFile()) {
    put("runtime/browser-engine.json", fs.readFileSync(browserEngine));
  }

  // —— MCP 就绪 marker（只记摘要，不打安装树） ——
  const mcpReady = {
    playwrightMcp: readReadyMarker(path.join(agentRoot, "runtime", "playwright-mcp", ".agentup-ready")),
    playwrightBrowsers: readReadyMarker(
      path.join(agentRoot, "runtime", "playwright-browsers", ".agentup-ready"),
    ),
    openComputerUse: readReadyMarker(
      path.join(agentRoot, "runtime", "open-computer-use", ".agentup-ready"),
    ),
  };

  // —— 各用户：状态、名片、近 1 天会话 / 委托 / bg 日志 ——
  let sessionBytes = 0;
  let sessionsTruncated = false;
  const usersRoot = path.join(agentRoot, "users");
  for (const userId of listUserIds(usersRoot)) {
    const userRoot = path.join(usersRoot, userId);
    const stateFile = path.join(userRoot, "state.json");
    if (fs.existsSync(stateFile) && fs.statSync(stateFile).isFile()) {
      put(`users/${userId}/state.json`, fs.readFileSync(stateFile));
    }

    const paProfile = path.join(userRoot, "personal-assistant", "profile.json");
    if (fs.existsSync(paProfile) && fs.statSync(paProfile).isFile()) {
      put(`users/${userId}/personal-assistant/profile.json`, fs.readFileSync(paProfile));
    }

    const agentsDir = path.join(userRoot, "agents");
    for (const agentId of listUserIds(agentsDir)) {
      const instance = path.join(agentsDir, agentId, "instance.json");
      if (fs.existsSync(instance) && fs.statSync(instance).isFile()) {
        put(`users/${userId}/agents/${agentId}/instance.json`, fs.readFileSync(instance));
      }
    }

    /** @type {string[]} */
    const sessionDirs = [
      path.join(userRoot, "personal-assistant", "sessions"),
      ...listUserIds(agentsDir).map((id) => path.join(agentsDir, id, "sessions")),
    ];

    const groupsRoot = path.join(userRoot, ".runtime", "groups");
    for (const groupId of listUserIds(groupsRoot)) {
      sessionDirs.push(path.join(groupsRoot, groupId, "sessions"));
      const holdersRoot = path.join(groupsRoot, groupId, "holders");
      for (const holderId of listUserIds(holdersRoot)) {
        sessionDirs.push(path.join(holdersRoot, holderId, "sessions"));
      }
    }

    /** @type {{ file: string, archive: string, mtime: number, size: number }[]} */
    const sessionCandidates = [];
    for (const dir of sessionDirs) {
      for (const file of listFiles(dir, (name) => name.endsWith(".jsonl") || name.endsWith(".model.json"))) {
        if (!isRecentFile(file, cutoffMs)) continue;
        const rel = path.relative(agentRoot, file).split(path.sep).join("/");
        const size = fs.statSync(file).size;
        sessionCandidates.push({
          file,
          archive: rel,
          mtime: fs.statSync(file).mtimeMs,
          size,
        });
      }
    }
    sessionCandidates.sort((a, b) => b.mtime - a.mtime);
    for (const item of sessionCandidates) {
      if (sessionBytes + item.size > sessionBudget) {
        sessionsTruncated = true;
        notes.push(`session_budget_skip:${item.archive}`);
        continue;
      }
      put(item.archive, fs.readFileSync(item.file));
      sessionBytes += item.size;
    }

    const delegationsDir = path.join(userRoot, ".runtime", "delegations");
    for (const file of listFiles(delegationsDir, (name) => name.endsWith(".json"))) {
      if (!isRecentFile(file, cutoffMs)) continue;
      const rel = path.relative(agentRoot, file).split(path.sep).join("/");
      put(rel, fs.readFileSync(file));
    }

    const backgroundDir = path.join(userRoot, ".runtime", "background");
    for (const file of listFiles(backgroundDir, (name) => name.endsWith(".log"))) {
      if (!isRecentFile(file, cutoffMs)) continue;
      const rel = path.relative(agentRoot, file).split(path.sep).join("/");
      putTail(rel, file, BACKGROUND_LOG_TAIL_BYTES);
    }
  }

  if (sessionsTruncated) {
    notes.push(`sessions_truncated:budget=${sessionBudget}:used=${sessionBytes}`);
  }

  const manifest = {
    exportedAt: new Date(nowMs).toISOString(),
    appVersion: input.meta?.appVersion ?? null,
    electronVersion: input.meta?.electronVersion ?? process.versions.electron ?? null,
    nodeVersion: process.versions.node,
    platform: input.meta?.platform ?? process.platform,
    arch: input.meta?.arch ?? process.arch,
    locale: input.meta?.locale ?? null,
    packaged: input.meta?.packaged ?? null,
    agentDataRoot: agentRoot,
    logsPath,
    windowHours: 24,
    sessionBudgetBytes: sessionBudget,
    sessionBytesUsed: sessionBytes,
    mcpReady,
    included,
    notes,
  };
  put("MANIFEST.json", `${JSON.stringify(manifest, null, 2)}\n`);

  writeZipFromEntries(entries, zipPath, zipMaxBytes);
  return { zipPath, includedCount: included.length, included: [...included], notes };
}

/**
 * @param {Map<string, Buffer>} entryMap
 * @param {string} zipPath
 * @param {number} maxBytes
 */
function writeZipFromEntries(entryMap, zipPath, maxBytes) {
  /** @type {{ name: string, data: Buffer, payload: Buffer, method: 0 | 8, crc: number }[]} */
  const entries = [];
  let total = 0;
  for (const [name, data] of entryMap) {
    total += data.byteLength;
    if (total > maxBytes) throw new Error("package too large");
    const deflated = deflateRawSync(data);
    const store = deflated.byteLength >= data.byteLength;
    entries.push({
      name,
      data,
      payload: store ? data : deflated,
      method: store ? 0 : 8,
      crc: crc32(data),
    });
  }

  const parts = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(entry.method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(entry.crc >>> 0, 14);
    local.writeUInt32LE(entry.payload.byteLength, 18);
    local.writeUInt32LE(entry.data.byteLength, 22);
    local.writeUInt16LE(nameBuf.byteLength, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, nameBuf, entry.payload);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0, 8);
    header.writeUInt16LE(entry.method, 10);
    header.writeUInt16LE(0, 12);
    header.writeUInt16LE(0, 14);
    header.writeUInt32LE(entry.crc >>> 0, 16);
    header.writeUInt32LE(entry.payload.byteLength, 20);
    header.writeUInt32LE(entry.data.byteLength, 24);
    header.writeUInt16LE(nameBuf.byteLength, 28);
    header.writeUInt16LE(0, 30);
    header.writeUInt16LE(0, 32);
    header.writeUInt16LE(0, 34);
    header.writeUInt16LE(0, 36);
    header.writeUInt32LE(0, 38);
    header.writeUInt32LE(offset, 42);
    central.push(header, nameBuf);
    offset += local.byteLength + nameBuf.byteLength + entry.payload.byteLength;
  }

  const centralDir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDir.byteLength, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  const out = path.resolve(zipPath);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const temporary = `${out}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, Buffer.concat([...parts, centralDir, end]));
  fs.renameSync(temporary, out);
}

module.exports = {
  DAY_MS,
  LOG_TAIL_BYTES,
  HOST_LOG_TAIL_BYTES,
  BACKGROUND_LOG_TAIL_BYTES,
  SESSION_BUDGET_BYTES,
  ZIP_MAX_BYTES,
  defaultExportZipName,
  readFileTail,
  redactProviderJson,
  exportDiagnosticsBundle,
  writeZipFromEntries,
};
