/**
 * 互动列（工作区 / 预览 / 日常任务）外壳 class。
 * - min-[730px]:relative：给左缘 absolute 拖条当定位祖先（static 会锚到整行左缘）
 * - z-40：压过 ChatPane 对话列 spaceOpen 时的 z-30，否则把手半幅点不到
 * 断点与 pane-width.SPACE_SPLIT_MIN_VIEWPORT（730）对齐。
 */
export const SPACE_SHELL_CLASS =
  "absolute inset-y-0 right-0 z-40 flex h-full shrink-0 min-[730px]:relative";

/**
 * 拉满对话行：fullView，或窄窗叠层自适应（不钉并排像素宽）。
 * 窄屏 absolute inset-x-0；宽屏 flex-1 吃掉隐藏后的聊天列。
 */
export const SPACE_SHELL_FULL_CLASS =
  "inset-x-0 w-full min-[730px]:flex-1 min-[730px]:w-auto";

/** @deprecated 旧名；测例与过渡 import 用 */
export const RIGHT_PANE_SHELL_CLASS = SPACE_SHELL_CLASS;
