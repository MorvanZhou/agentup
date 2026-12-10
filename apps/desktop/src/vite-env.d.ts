/// <reference types="vite/client" />

declare module "*.vue" {
  import type { DefineComponent } from "vue";

  const component: DefineComponent;
  export default component;
}

interface AgentUpSession {
  kind?: "guest" | "account";
  userId: string;
  email: string;
  nickname: string;
  token: string;
}

interface GuestBrowserState {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  visible: boolean;
  role: string;
}

interface Window {
  agentUp?: {
    /** Electron `process.platform`，如 darwin / win32 / linux */
    platform?: string;
    readSession(): Promise<AgentUpSession | null>;
    saveSession(session: AgentUpSession): Promise<void>;
    clearSession(): Promise<void>;
    secretEncryptionReady?(): Promise<boolean>;
    encryptSecret?(plaintext: string): Promise<string>;
    decryptSecret?(cipher: string): Promise<string>;
    selectSkillPackage(kind: "directory" | "zip"): Promise<string | null>;
    /** 取用户选择/拖拽文件的本地绝对路径；粘贴的内存文件拿不到，返回 null。 */
    filePathForStaging?(file: File): string | null;
    /** 粘贴的内存文件：主进程写临时文件并返回路径（之后走 from-path 复制）。 */
    stageInMemoryFile?(name: string, bytes: ArrayBuffer): Promise<string | null>;
    /** staging 完成后删除粘贴临时文件。 */
    discardStagedTempFile?(filePath: string): Promise<void>;
    /** 选择本机目录；返回绝对路径，取消为 null。 */
    selectDirectory?(): Promise<string | null>;
    /** 另存为对话框；返回绝对路径，取消为 null。 */
    selectSavePath?(defaultName?: string): Promise<string | null>;
    openVisitDirectory(directory: string): Promise<void>;
    revealInFolder(target: string): Promise<void>;
    /** 用系统默认应用打开本机工作文件（cwd 内）。 */
    openPath(target: string): Promise<void>;
    /** 打开工作区外绝对路径（存在且非敏感根；聊天 Markdown 链化用）。 */
    openHostPath?(target: string): Promise<void>;
    /** 用系统浏览器打开 http(s) 链接（OAuth 等）。 */
    openExternal?(url: string): Promise<void>;
    /** 互动列 Guest WebContentsView */
    guestBrowserCreate?(input?: {
      id?: string;
      url?: string;
      role?: string;
      scope?: string;
    }): Promise<GuestBrowserState | null>;
    guestBrowserDestroy?(id: string): Promise<void>;
    guestBrowserNavigate?(id: string, url: string): Promise<GuestBrowserState | null>;
    guestBrowserSetBounds?(
      id: string,
      bounds: { x: number; y: number; width: number; height: number },
    ): Promise<GuestBrowserState | null>;
    guestBrowserSetVisible?(id: string, visible: boolean): Promise<GuestBrowserState | null>;
    guestBrowserFocusVisible?(
      id: string,
      bounds: { x: number; y: number; width: number; height: number },
    ): Promise<GuestBrowserState | null>;
    guestBrowserHideAll?(): Promise<void>;
    guestBrowserGoBack?(id: string): Promise<GuestBrowserState | null>;
    guestBrowserGoForward?(id: string): Promise<GuestBrowserState | null>;
    guestBrowserReload?(id: string): Promise<GuestBrowserState | null>;
    guestBrowserGetState?(id: string): Promise<GuestBrowserState | null>;
    guestBrowserEnsureAgent?(): Promise<{
      id: string;
      cdpEndpoint: string;
      controlPort: number;
    }>;
    guestBrowserSelectAgent?(id: string): Promise<GuestBrowserState | null>;
    onGuestBrowserState?(listener: (state: GuestBrowserState) => void): () => void;
    onGuestBrowserAgentFocus?(
      listener: (payload: { id: string; cdpEndpoint: string }) => void,
    ): () => void;
    onGuestBrowserTabOpened?(
      listener: (payload: {
        id: string;
        url?: string;
        openerId?: string;
        currentId?: string;
      }) => void,
    ): () => void;
    onGuestBrowserTabClosed?(
      listener: (payload: { id: string; currentId?: string }) => void,
    ): () => void;
    oauthLoopbackStart?(locale?: "zh" | "en"): Promise<{ loopbackUri: string; port: number }>;
    oauthLoopbackWait?(timeoutMs?: number): Promise<{ code: string }>;
    oauthLoopbackTakePending?(): Promise<{ code: string } | null>;
    oauthLoopbackCancelWait?(): Promise<void>;
    oauthLoopbackStop?(): Promise<void>;
    /** 对外 Web 登录门面根地址（无尾斜杠）。 */
    webUrl?(): Promise<string>;
    /** 产品名与版本（与系统 About 同源）。 */
    getAppAbout?(): Promise<{ name: string; version: string }>;
    /** 同步 Electron nativeTheme（DevTools / 菜单等）与应用主题。 */
    setThemeSource?(mode: "system" | "light" | "dark"): Promise<void>;
    /** 同步 Dock / 任务栏待处理角标（0 清除）。 */
    setAppBadge?(count: number): Promise<void>;
    /** 弹出系统横幅（macOS 通知中心 / Windows toast）。 */
    showSystemBanner?(payload: {
      title: string;
      body: string;
      /** Windows toast 上的操作按钮；点后打开对应会话。 */
      actionLabel?: string;
      target: { kind: "agent" | "group" | "schedule"; id: string };
    }): Promise<void>;
    /** 取走点击横幅时窗口尚未就绪而记下的会话。 */
    takePendingSystemBanner?(): Promise<{ kind: string; id: string } | null>;
    /** 点击系统横幅：主进程已把窗口拉到前台。 */
    onSystemBannerOpen?(listener: (payload: { kind: string; id: string }) => void): () => void;
    /** 同步 macOS 菜单栏图标右侧数字（待审批 + 未读，0 清除）。非 darwin 主进程忽略。 */
    setMenuBarUnread?(count: number): Promise<void>;
    /** 显示或隐藏 macOS 菜单栏图标（含未读提示）。非 darwin 主进程忽略。 */
    setMenuBarVisible?(visible: boolean): Promise<void>;
    /** 同步壳层应用菜单 / 状态栏右键语言。 */
    setUiLocale?(locale: "zh" | "en"): Promise<"zh" | "en">;
    /** 触发一次应用更新检查（与系统菜单同一路径）。 */
    checkForUpdates?(): Promise<void>;
    /** 打开已校验域名的安装包下载链接。 */
    openUpdateDownload?(url: string): Promise<void>;
    /** 主进程推送检查结果：checking / available / up-to-date / error */
    onUpdateCheckResult?(
      listener: (payload: {
        status: string;
        latestVersion?: string;
        currentVersion?: string;
        downloadUrl?: string;
        sha512?: string;
        fileName?: string;
        message?: string;
      }) => void,
    ): () => void;
    /** 真实系统是否深色（不受应用 themeSource 覆盖影响） */
    systemPrefersDark?: () => boolean;
    onSystemThemeChanged?: (listener: (prefersDark: boolean) => void) => () => void;
  };
  openedVisit?: string;
  /** e2e：openExternal 记下的最近一次外链（SDK 登录 / Web 登录） */
  openedExternal?: string;
}
