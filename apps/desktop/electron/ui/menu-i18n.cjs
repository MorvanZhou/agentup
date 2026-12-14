/**
 * Electron 壳层菜单 / 对话框文案（主进程无 vue-i18n）。
 * 与界面语言 zh|en 对齐；缺省回落 zh。
 */

/** @typedef {"zh" | "en"} UiLocale */

const COPY = {
  zh: {
    about: "关于 AgentUp",
    checkForUpdates: "检查更新…",
    quit: "退出 AgentUp",
    file: "文件",
    close: "关闭窗口",
    edit: "编辑",
    developer: "开发",
    reload: "重新加载",
    forceReload: "强制重新加载",
    developerTools: "开发者工具",
    exportLogs: "导出日志…",
    eraseLocalData: "清除所有本地数据…",
    window: "窗口",
    help: "帮助",
    showApp: "显示 {name}",
    exportLogsConfirmTitle: "导出日志？",
    exportLogsConfirmMessage: "打包最近日志和近 1 天的对话，方便排查问题。",
    exportLogsConfirmDetail:
      "压缩包会包含运行日志、近 1 天聊天记录和部分本机配置摘要。不会包含登录凭证与密钥。请自行决定是否发给他人。",
    exportLogsConfirmCancel: "取消",
    exportLogsConfirmOk: "选择保存位置",
    exportLogsFailedTitle: "导出失败",
    exportLogsFailedMessage: "未能导出日志。",
    exportLogsFailedOk: "好的",
    exportLogsDoneTitle: "已导出",
    exportLogsDoneMessage: "日志已保存。",
    exportLogsDoneReveal: "在文件夹中显示",
    exportLogsDoneOk: "好的",
    eraseConfirmTitle: "清除所有本地数据？",
    eraseConfirmMessage: "要清除这台电脑上的全部 AgentUp 数据吗？",
    eraseConfirmDetail:
      "将永久删除聊天记录、本地 Agent、各 Agent 的工作文件与产出、已保存的密钥、登录状态和日志。此操作无法撤销。",
    eraseConfirmCancel: "取消",
    eraseConfirmOk: "全部清除",
    eraseFailedTitle: "清除失败",
    eraseFailedMessage: "未能清除全部本地数据。",
    eraseFailedOk: "好的",
  },
  en: {
    about: "About AgentUp",
    checkForUpdates: "Check for Updates…",
    quit: "Quit AgentUp",
    file: "File",
    close: "Close Window",
    edit: "Edit",
    developer: "Developer",
    reload: "Reload",
    forceReload: "Force Reload",
    developerTools: "Developer Tools",
    exportLogs: "Export Logs…",
    eraseLocalData: "Erase All Local Data…",
    window: "Window",
    help: "Help",
    showApp: "Show {name}",
    exportLogsConfirmTitle: "Export Logs?",
    exportLogsConfirmMessage: "Package recent logs and the last day’s chats for troubleshooting.",
    exportLogsConfirmDetail:
      "The archive includes runtime logs, chats from the last day, and a short summary of local settings. Sign-in credentials and API keys are not included. Only share the file if you are comfortable doing so.",
    exportLogsConfirmCancel: "Cancel",
    exportLogsConfirmOk: "Choose Save Location",
    exportLogsFailedTitle: "Export Failed",
    exportLogsFailedMessage: "Could not export logs.",
    exportLogsFailedOk: "OK",
    exportLogsDoneTitle: "Exported",
    exportLogsDoneMessage: "Logs were saved.",
    exportLogsDoneReveal: "Show in Folder",
    exportLogsDoneOk: "OK",
    eraseConfirmTitle: "Erase All Local Data?",
    eraseConfirmMessage: "Erase all AgentUp data on this computer?",
    eraseConfirmDetail:
      "This permanently deletes chat history, local agents, every agent's work files and outputs, saved API keys, sign-in state, and logs. This cannot be undone.",
    eraseConfirmCancel: "Cancel",
    eraseConfirmOk: "Erase Everything",
    eraseFailedTitle: "Erase Failed",
    eraseFailedMessage: "Could not erase all local data.",
    eraseFailedOk: "OK",
  },
};

/**
 * @param {unknown} raw
 * @returns {UiLocale | null}
 */
function normalizeUiLocale(raw) {
  return raw === "zh" || raw === "en" ? raw : null;
}

/**
 * 系统 / Electron app.getLocale() → 界面语言。
 * @param {unknown} appLocale
 * @returns {UiLocale}
 */
function localeFromSystemTag(appLocale) {
  const tag = typeof appLocale === "string" ? appLocale.trim().toLowerCase() : "";
  return tag.startsWith("zh") ? "zh" : "en";
}

/**
 * @param {unknown} locale
 * @returns {typeof COPY.zh}
 */
function menuCopy(locale) {
  const normalized = normalizeUiLocale(locale);
  return COPY[normalized || "zh"];
}

/**
 * @param {string} template
 * @param {Record<string, string>} vars
 */
function formatMenuCopy(template, vars) {
  return template.replace(/\{(\w+)\}/g, (_, key) => vars[key] ?? "");
}

module.exports = {
  COPY,
  formatMenuCopy,
  localeFromSystemTag,
  menuCopy,
  normalizeUiLocale,
};
