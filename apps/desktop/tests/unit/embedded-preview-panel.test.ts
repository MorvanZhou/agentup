/**
 * @vitest-environment happy-dom
 */
import { nextTick } from "vue";
import { afterEach, expect, it, vi } from "vitest";

import EmbeddedPreviewPanel from "../../src/pages/conversation/components/chat-main/space/preview/EmbeddedPreviewPanel.vue";
import type { AgentUpPreviewRecipe } from "../../src/pages/conversation/model/message/message-preview.js";
import { mountView } from "./mount-view.js";

afterEach(() => {
  Reflect.deleteProperty(window, "agentUp");
});

const recipe: AgentUpPreviewRecipe = {
  id: "demo",
  title: "Demo site",
  command: "npm run dev",
  cwd: ".",
  // about:blank：挂载测不真拉页面
  preview_url: "about:blank#preview",
};

const GUEST_ID = "preview-demo";

type GuestState = GuestBrowserState;

function makeState(partial: Partial<GuestState> & Pick<GuestState, "url">): GuestState {
  return {
    id: GUEST_ID,
    title: "",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    visible: true,
    role: "preview",
    ...partial,
  };
}

/** 假 guest bridge：create / navigate / 后退前进改 state，供壳层按钮可点态。 */
function installGuestBridge(options?: {
  openExternal?: (url: string) => Promise<void>;
}): {
  create: ReturnType<typeof vi.fn>;
  navigate: ReturnType<typeof vi.fn>;
  goBack: ReturnType<typeof vi.fn>;
  goForward: ReturnType<typeof vi.fn>;
  openExternal: ReturnType<typeof vi.fn>;
} {
  let current = makeState({ url: recipe.preview_url });
  const create = vi.fn(async (input?: { id?: string; url?: string; role?: string }) => {
    current = makeState({
      url: input?.url || "about:blank",
      role: input?.role || "preview",
    });
    return current;
  });
  const navigate = vi.fn(async (_id: string, url: string) => {
    current = makeState({
      url,
      canGoBack: true,
      canGoForward: false,
    });
    return current;
  });
  const goBack = vi.fn(async () => {
    current = makeState({
      url: recipe.preview_url,
      canGoBack: false,
      canGoForward: true,
    });
    return current;
  });
  const goForward = vi.fn(async () => {
    current = makeState({
      url: "about:blank#other",
      canGoBack: true,
      canGoForward: false,
    });
    return current;
  });
  const openExternal =
    options?.openExternal != null
      ? vi.fn(options.openExternal)
      : vi.fn(async (_url: string) => undefined);

  window.agentUp = {
    openExternal,
    guestBrowserCreate: create,
    guestBrowserNavigate: navigate,
    guestBrowserGoBack: goBack,
    guestBrowserGoForward: goForward,
    guestBrowserReload: vi.fn(async () => current),
    guestBrowserDestroy: vi.fn(async () => undefined),
    guestBrowserFocusVisible: vi.fn(async () => current),
    guestBrowserSetVisible: vi.fn(async () => current),
    onGuestBrowserState: () => () => undefined,
    readSession: async () => null,
    saveSession: async () => {},
    clearSession: async () => {},
    selectSkillPackage: async () => null,
    openVisitDirectory: async () => {},
    revealInFolder: async () => {},
    openPath: async () => {},
  };
  return { create, navigate, goBack, goForward, openExternal };
}

function mount(props: {
  recipe: AgentUpPreviewRecipe | null;
  open: boolean;
  busy?: boolean;
  guestId?: string;
  active?: boolean;
}): HTMLElement {
  return mountView(EmbeddedPreviewPanel, {
    props: {
      guestId: GUEST_ID,
      active: true,
      ...props,
    },
  });
}

it("打开时画出浏览器壳：地址栏与后退/前进/刷新/关闭；初始无栈时后退前进禁用", async () => {
  const { create } = installGuestBridge();
  const host = mount({ recipe, open: true });
  await vi.waitFor(() => {
    expect(create).toHaveBeenCalled();
  });
  expect(host.querySelector('[aria-label="内嵌预览"]')).toBeTruthy();
  expect(host.querySelector("iframe")).toBeNull();
  const address = host.querySelector<HTMLInputElement>('input[aria-label="预览地址"]');
  expect(address?.value).toBe(recipe.preview_url);
  const back = host.querySelector<HTMLButtonElement>('[aria-label="后退"]');
  const forward = host.querySelector<HTMLButtonElement>('[aria-label="前进"]');
  expect(back?.disabled).toBe(true);
  expect(forward?.disabled).toBe(true);
  expect(host.querySelector('[aria-label="刷新预览"]')).toBeTruthy();
  expect(host.querySelector('[aria-label="关闭预览"]')).toBeTruthy();
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ id: GUEST_ID, url: recipe.preview_url, role: "preview" }),
  );
});

it("地址栏回车跳转后可后退；后退后可前进", async () => {
  const { navigate, goBack } = installGuestBridge();
  const host = mount({ recipe, open: true });
  await nextTick();
  const address = host.querySelector<HTMLInputElement>('input[aria-label="预览地址"]');
  expect(address).toBeTruthy();
  address!.value = "about:blank#other";
  address!.dispatchEvent(new Event("input", { bubbles: true }));
  address!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await vi.waitFor(() => {
    expect(navigate).toHaveBeenCalledWith(GUEST_ID, "about:blank#other");
  });
  await nextTick();

  const back = host.querySelector<HTMLButtonElement>('[aria-label="后退"]');
  expect(back?.disabled).toBe(false);

  back!.click();
  await vi.waitFor(() => {
    expect(goBack).toHaveBeenCalledWith(GUEST_ID);
  });
  await nextTick();
  expect(address!.value).toBe(recipe.preview_url);
  const forward = host.querySelector<HTMLButtonElement>('[aria-label="前进"]');
  expect(forward?.disabled).toBe(false);
});

it("外链按钮走 openExternal，地址栏回车仍走 guest 导航", async () => {
  const { navigate, openExternal } = installGuestBridge();
  const host = mount({ recipe, open: true });
  await nextTick();
  const address = host.querySelector<HTMLInputElement>('input[aria-label="预览地址"]');
  expect(address).toBeTruthy();
  address!.value = "https://qq.com";
  address!.dispatchEvent(new Event("input", { bubbles: true }));
  address!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await vi.waitFor(() => {
    expect(navigate).toHaveBeenCalledWith(GUEST_ID, "https://qq.com");
  });
  expect(openExternal).not.toHaveBeenCalled();

  host.querySelector<HTMLButtonElement>('[aria-label="在浏览器打开"]')?.click();
  await vi.waitFor(() => {
    expect(openExternal).toHaveBeenCalledWith("https://qq.com");
  });
});

it("未打开或无配方时不渲染预览面板", () => {
  installGuestBridge();
  const closed = mount({ recipe, open: false });
  expect(closed.querySelector('[aria-label="内嵌预览"]')).toBeNull();

  const empty = mount({ recipe: null, open: true });
  expect(empty.querySelector('[aria-label="内嵌预览"]')).toBeNull();
});
