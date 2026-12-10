const { menuCopy, normalizeUiLocale } = require("./menu-i18n.cjs");

/**
 * @param {{
 *   platform?: string,
 *   locale?: "zh" | "en",
 *   onEraseLocalData?: () => void | Promise<void>,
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
      { label: copy.edit, role: "editMenu" },
      viewMenu,
      { label: copy.window, role: "windowMenu" },
    ];
  }
  // Windows / Linux：About 与检查更新放在窗口 Help 菜单（左上角菜单栏）
  return [
    { label: copy.file, role: "fileMenu" },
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
