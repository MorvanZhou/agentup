const { menuCopy, normalizeUiLocale } = require("./menu-i18n.cjs");

/**
 * @param {{
 *   platform?: string,
 *   locale?: "zh" | "en",
 *   onEraseLocalData?: () => void | Promise<void>,
 *   onExportLogs?: () => void | Promise<void>,
 *   onCheckForUpdates?: () => void | Promise<void>,
 * }} [options]
 */
function applicationMenuTemplate(options = {}) {
  const platform = options.platform ?? process.platform;
  const locale = normalizeUiLocale(options.locale) || "zh";
  const copy = menuCopy(locale);
  const checkForUpdatesItem = {
    label: copy.checkForUpdates,
    click: () => {
      if (typeof options.onCheckForUpdates === "function") {
        void options.onCheckForUpdates();
      }
    },
  };
  const viewMenu = {
    label: copy.developer,
    submenu: [
      { label: copy.reload, role: "reload" },
      { label: copy.forceReload, role: "forceReload" },
      { type: "separator" },
      { label: copy.developerTools, role: "toggleDevTools" },
      {
        label: copy.exportLogs,
        click: () => {
          if (typeof options.onExportLogs === "function") {
            void options.onExportLogs();
          }
        },
      },
      { type: "separator" },
      {
        label: copy.eraseLocalData,
        click: () => {
          if (typeof options.onEraseLocalData === "function") {
            void options.onEraseLocalData();
          }
        },
      },
    ],
  };
  // role:close 注册系统 Cmd/Ctrl+W；仅靠 windowMenu 时 macOS 默认不含关闭项。
  const fileMenu = {
    label: copy.file,
    submenu: [{ label: copy.close, role: "close" }],
  };
  if (platform === "darwin") {
    return [
      {
        label: "AgentUp",
        submenu: [
          { label: copy.about, role: "about" },
          { type: "separator" },
          checkForUpdatesItem,
          { type: "separator" },
          { label: copy.quit, role: "quit" },
        ],
      },
      fileMenu,
      { label: copy.edit, role: "editMenu" },
      viewMenu,
      { label: copy.window, role: "windowMenu" },
    ];
  }
  // Windows / Linux：About 与检查更新放在窗口 Help 菜单（左上角菜单栏）
  return [
    {
      label: copy.file,
      submenu: [
        { label: copy.close, role: "close" },
        { type: "separator" },
        { label: copy.quit, role: "quit" },
      ],
    },
    { label: copy.edit, role: "editMenu" },
    viewMenu,
    { label: copy.window, role: "windowMenu" },
    {
      label: copy.help,
      submenu: [{ label: copy.about, role: "about" }, { type: "separator" }, checkForUpdatesItem],
    },
  ];
}

module.exports = { applicationMenuTemplate };
