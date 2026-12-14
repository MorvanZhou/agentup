import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";

const { applicationMenuTemplate } = createRequire(import.meta.url)("../../electron/ui/menu.cjs") as {
  applicationMenuTemplate(options?: {
    platform?: string;
    locale?: "zh" | "en";
    onEraseLocalData?: () => void | Promise<void>;
    onExportLogs?: () => void | Promise<void>;
    onCheckForUpdates?: () => void | Promise<void>;
  }): Array<{
    label?: string;
    role?: string;
    submenu?: Array<{ label?: string; role?: string; type?: string; click?: () => void }>;
  }>;
};

function viewMenu(platform: string, locale: "zh" | "en" = "en") {
  return applicationMenuTemplate({ platform, locale }).find((item) =>
    locale === "zh" ? item.label === "开发" : item.label === "Developer",
  );
}

it("把刷新、开发者工具、导出日志与全清本机数据放进开发菜单", () => {
  for (const platform of ["darwin", "win32"]) {
    const submenu = viewMenu(platform, "en")?.submenu ?? [];
    expect(submenu.map((item) => ({ label: item.label, role: item.role, type: item.type }))).toEqual([
      { label: "Reload", role: "reload", type: undefined },
      { label: "Force Reload", role: "forceReload", type: undefined },
      { label: undefined, role: undefined, type: "separator" },
      { label: "Developer Tools", role: "toggleDevTools", type: undefined },
      { label: "Export Logs…", role: undefined, type: undefined },
      { label: undefined, role: undefined, type: "separator" },
      { label: "Erase All Local Data…", role: undefined, type: undefined },
    ]);
  }
});

it("中文 locale 下开发菜单与检查更新用中文标签", () => {
  const developer = viewMenu("darwin", "zh");
  expect(developer?.submenu?.map((item) => item.label)).toEqual([
    "重新加载",
    "强制重新加载",
    undefined,
    "开发者工具",
    "导出日志…",
    undefined,
    "清除所有本地数据…",
  ]);
  const [appMenu] = applicationMenuTemplate({ platform: "darwin", locale: "zh" });
  expect(appMenu.submenu?.find((entry) => entry.label === "检查更新…")).toBeTruthy();
  expect(appMenu.submenu?.find((entry) => entry.label === "关于 AgentUp")?.role).toBe("about");
  expect(appMenu.submenu?.find((entry) => entry.label === "退出 AgentUp")?.role).toBe("quit");
});

it("点击全清菜单项会调用回调", () => {
  const onEraseLocalData = vi.fn();
  const developer = applicationMenuTemplate({
    platform: "darwin",
    locale: "en",
    onEraseLocalData,
  }).find((item) => item.label === "Developer");
  const erase = developer?.submenu?.find((item) => item.label === "Erase All Local Data…");
  erase?.click?.();
  expect(onEraseLocalData).toHaveBeenCalledOnce();
});

it("点击导出日志菜单项会调用回调", () => {
  const onExportLogs = vi.fn();
  const developer = applicationMenuTemplate({
    platform: "darwin",
    locale: "en",
    onExportLogs,
  }).find((item) => item.label === "Developer");
  const exportLogs = developer?.submenu?.find((item) => item.label === "Export Logs…");
  exportLogs?.click?.();
  expect(onExportLogs).toHaveBeenCalledOnce();
});

it("macOS 应用菜单在关于与退出之间放检查更新", () => {
  const [appMenu] = applicationMenuTemplate({ platform: "darwin", locale: "en" });
  expect(appMenu.label).toBe("AgentUp");
  expect(appMenu.submenu?.map((item) => ({ label: item.label, role: item.role, type: item.type }))).toEqual([
    { label: "About AgentUp", role: "about", type: undefined },
    { label: undefined, role: undefined, type: "separator" },
    { label: "Check for Updates…", role: undefined, type: undefined },
    { label: undefined, role: undefined, type: "separator" },
    { label: "Quit AgentUp", role: "quit", type: undefined },
  ]);
});

it("Windows 帮助菜单含关于与检查更新", () => {
  const help = applicationMenuTemplate({ platform: "win32", locale: "en" }).find(
    (item) => item.label === "Help",
  );
  expect(help?.submenu?.map((item) => ({ label: item.label, role: item.role, type: item.type }))).toEqual([
    { label: "About AgentUp", role: "about", type: undefined },
    { label: undefined, role: undefined, type: "separator" },
    { label: "Check for Updates…", role: undefined, type: undefined },
  ]);
});

it("点击检查更新会调用回调", () => {
  const onCheckForUpdates = vi.fn();
  const [appMenu] = applicationMenuTemplate({ platform: "darwin", locale: "en", onCheckForUpdates });
  const item = appMenu.submenu?.find((entry) => entry.label === "Check for Updates…");
  item?.click?.();
  expect(onCheckForUpdates).toHaveBeenCalledOnce();
});

/** 系统 Cmd/Ctrl+W 靠菜单 role:close；缺这项加速键不会注册。 */
function fileMenu(platform: string, locale: "zh" | "en" = "en") {
  return applicationMenuTemplate({ platform, locale }).find((item) =>
    locale === "zh" ? item.label === "文件" : item.label === "File",
  );
}

it("macOS 与 Windows 文件菜单含关闭窗口（role close → Cmd/Ctrl+W）", () => {
  for (const platform of ["darwin", "win32"]) {
    const close = fileMenu(platform, "en")?.submenu?.find((item) => item.role === "close");
    expect(close?.label).toBe("Close Window");
  }
  expect(fileMenu("darwin", "zh")?.submenu?.find((item) => item.role === "close")?.label).toBe(
    "关闭窗口",
  );
});

it("Windows 文件菜单在关闭之外仍保留退出", () => {
  const submenu = fileMenu("win32", "en")?.submenu ?? [];
  expect(submenu.map((item) => ({ label: item.label, role: item.role, type: item.type }))).toEqual([
    { label: "Close Window", role: "close", type: undefined },
    { label: undefined, role: undefined, type: "separator" },
    { label: "Quit AgentUp", role: "quit", type: undefined },
  ]);
});
