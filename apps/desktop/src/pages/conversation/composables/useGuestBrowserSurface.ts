import { onBeforeUnmount, onMounted, ref, unref, watch, type MaybeRef, type Ref } from "vue";

import { guestBrowserCreateInput } from "../model/guest-browser-create";

export type GuestBrowserBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/** 把 DOM 元素的屏幕矩形换成相对主窗口内容区的 CSS 像素 bounds。 */
export function elementToGuestBounds(el: HTMLElement): GuestBrowserBounds {
  const rect = el.getBoundingClientRect();
  return {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

/**
 * 互动列内容区占位：创建/聚焦 WebContentsView，并在 resize / 显隐时同步 bounds。
 * resize 只改 bounds，不重复带 url 的 create，避免 loadURL ERR_ABORTED 刷屏。
 */
export function useGuestBrowserSurface(options: {
  guestId: Ref<string | null>;
  active: Ref<boolean>;
  initialUrl?: Ref<string | undefined>;
  /** 单聊 agentId；群人工 Tab 用 groupId，便于 Agent list 看见 */
  scope?: Ref<string | undefined>;
  /** agent | human | preview；按 guestId 分辨，勿一律 human */
  role?: MaybeRef<string | undefined>;
}) {
  const surfaceEl = ref<HTMLElement | null>(null);
  const state = ref<GuestBrowserState | null>(null);
  let resizeObserver: ResizeObserver | null = null;
  let unsubState: (() => void) | null = null;
  /** 已向主进程 create 过的 guest id；换 id 时重置。 */
  let ensuredId: string | null = null;
  let syncSeq = 0;

  function bridge() {
    return window.agentUp;
  }

  async function applyBounds(id: string): Promise<void> {
    const api = bridge();
    if (!api?.guestBrowserFocusVisible || !surfaceEl.value) return;
    const bounds = elementToGuestBounds(surfaceEl.value);
    // 布局未稳时 rect 常是 0 宽或贴到左缘；硬贴会把 WCV「跳」到窗口左侧
    if (bounds.width < 8 || bounds.height < 8) return;
    state.value = (await api.guestBrowserFocusVisible(id, bounds)) ?? null;
  }

  async function syncFocus(): Promise<void> {
    const api = bridge();
    const id = options.guestId.value;
    const seq = ++syncSeq;
    if (!api?.guestBrowserCreate) return;
    try {
      if (!options.active.value || !id || !surfaceEl.value) {
        // 只藏当前 guest，勿 hideAll（会把所有 View 钉到 0,0，abort/切 Tab 后易跳左侧）
        if (seq === syncSeq && id && api.guestBrowserSetVisible) {
          await api.guestBrowserSetVisible(id, false);
        }
        return;
      }
      if (ensuredId !== id) {
        // ensure：有 seed 才带 url；切回已有 Tab 省略 url，避免占位 blank 冲真页
        await api.guestBrowserCreate(
          guestBrowserCreateInput({
            id,
            role: unref(options.role) || "human",
            seedUrl: options.initialUrl?.value,
            scope: options.scope?.value,
          }),
        );
        if (seq !== syncSeq) return;
        ensuredId = id;
      }
      await applyBounds(id);
    } catch (error) {
      // 主进程已吞掉可忽略 load 错；此处再兜底，避免 Uncaught (in promise) 刷控制台
      console.warn("[guest-browser] syncFocus", error);
    }
  }

  async function navigate(url: string): Promise<void> {
    const api = bridge();
    const id = options.guestId.value;
    if (!api?.guestBrowserNavigate || !id) return;
    try {
      if (ensuredId !== id) {
        // 有意导航：带真实 url 作种子（或已有 View 时导航到该 url）
        await api.guestBrowserCreate?.(
          guestBrowserCreateInput({
            id,
            role: unref(options.role) || "human",
            seedUrl: url,
            scope: options.scope?.value,
          }),
        );
        ensuredId = id;
      } else {
        state.value = (await api.guestBrowserNavigate(id, url)) ?? null;
      }
      if (options.active.value && surfaceEl.value) await applyBounds(id);
    } catch (error) {
      console.warn("[guest-browser] navigate", error);
    }
  }

  async function goBack(): Promise<void> {
    const api = bridge();
    const id = options.guestId.value;
    if (!api?.guestBrowserGoBack || !id) return;
    try {
      state.value = (await api.guestBrowserGoBack(id)) ?? null;
    } catch (error) {
      console.warn("[guest-browser] goBack", error);
    }
  }

  async function goForward(): Promise<void> {
    const api = bridge();
    const id = options.guestId.value;
    if (!api?.guestBrowserGoForward || !id) return;
    try {
      state.value = (await api.guestBrowserGoForward(id)) ?? null;
    } catch (error) {
      console.warn("[guest-browser] goForward", error);
    }
  }

  async function reload(): Promise<void> {
    const api = bridge();
    const id = options.guestId.value;
    if (!api?.guestBrowserReload || !id) return;
    try {
      state.value = (await api.guestBrowserReload(id)) ?? null;
    } catch (error) {
      console.warn("[guest-browser] reload", error);
    }
  }

  async function destroy(): Promise<void> {
    const api = bridge();
    const id = options.guestId.value;
    if (!api?.guestBrowserDestroy || !id) return;
    try {
      await api.guestBrowserDestroy(id);
    } catch (error) {
      console.warn("[guest-browser] destroy", error);
    }
    if (ensuredId === id) ensuredId = null;
    state.value = null;
  }

  function setSurfaceEl(el: HTMLElement | null): void {
    surfaceEl.value = el;
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (!el) return;
    resizeObserver = new ResizeObserver(() => {
      // 尺寸变化只贴 bounds，不重新 create/navigate
      const id = options.guestId.value;
      if (!options.active.value || !id || ensuredId !== id) {
        void syncFocus();
        return;
      }
      void applyBounds(id).catch((error) => console.warn("[guest-browser] bounds", error));
    });
    resizeObserver.observe(el);
    void syncFocus();
  }

  onMounted(() => {
    unsubState =
      bridge()?.onGuestBrowserState?.((next) => {
        if (next.id === options.guestId.value) state.value = next;
      }) ?? null;
    window.addEventListener("resize", onWindowResize);
  });

  function onWindowResize(): void {
    const id = options.guestId.value;
    if (!options.active.value || !id || ensuredId !== id) {
      void syncFocus();
      return;
    }
    void applyBounds(id).catch((error) => console.warn("[guest-browser] bounds", error));
  }

  onBeforeUnmount(() => {
    window.removeEventListener("resize", onWindowResize);
    unsubState?.();
    resizeObserver?.disconnect();
    const id = options.guestId.value;
    if (id) void bridge()?.guestBrowserSetVisible?.(id, false);
  });

  watch([options.guestId, options.active], () => {
    if (options.guestId.value !== ensuredId) ensuredId = null;
    void syncFocus();
  });

  // initialUrl 变化：只 navigate，不再走整段 create（避免与 syncFocus 竞态 abort）
  watch(
    () => options.initialUrl?.value,
    (url, prev) => {
      if (!url || url === prev) return;
      if (!options.active.value || !options.guestId.value) return;
      void navigate(url);
    },
  );

  return {
    surfaceEl,
    setSurfaceEl,
    state,
    syncFocus,
    navigate,
    goBack,
    goForward,
    reload,
    destroy,
  };
}
