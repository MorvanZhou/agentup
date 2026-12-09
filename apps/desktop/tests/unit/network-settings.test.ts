/** @vitest-environment happy-dom */
import { beforeEach, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";

import { mountView } from "./mount-view";

const networkSettings = vi.fn();
const saveNetworkSettings = vi.fn();

const session = ref({
  token: "tok",
  userId: "u1",
  kind: "account" as const,
  email: "a@b.c",
  nickname: "n",
});

vi.mock("../../src/shared/api/runtime", () => ({
  DesktopApi: class {
    networkSettings = networkSettings;
    saveNetworkSettings = saveNetworkSettings;
  },
  DesktopApiError: class extends Error {},
}));

vi.mock("../../src/app/desktop", () => ({
  useDesktop: () => ({ session }),
}));

vi.mock("../../src/shared/model/ui/toast", () => ({
  showToast: vi.fn(),
}));

vi.mock("../../src/shared/model/ui/ui-locale", async () => {
  const actual = await vi.importActual<typeof import("../../src/shared/model/ui/ui-locale")>(
    "../../src/shared/model/ui/ui-locale",
  );
  return {
    ...actual,
    t: (key: string) => key,
  };
});

beforeEach(() => {
  networkSettings.mockReset();
  saveNetworkSettings.mockReset();
  networkSettings.mockResolvedValue({
    mode: "system",
    proxyUrl: "",
  });
  saveNetworkSettings.mockImplementation(async (_token: string, update: unknown) => update);
});

it("加载后可切自定义并保存代理地址", async () => {
  const { useNetworkSettings } = await import(
    "../../src/pages/settings/composables/useNetworkSettings"
  );

  let api: ReturnType<typeof useNetworkSettings> | null = null;
  const Host = defineComponent({
    setup() {
      api = useNetworkSettings();
      return () => h("div");
    },
  });
  mountView(Host);
  await nextTick();
  await Promise.resolve();
  await Promise.resolve();
  await nextTick();

  expect(networkSettings).toHaveBeenCalledWith("tok");
  expect(api!.mode.value).toBe("system");
  expect(api!.busy.value).toBe(false);

  // 空地址切自定义：只改本地态，不 PUT
  await api!.selectMode("custom");
  expect(api!.mode.value).toBe("custom");
  expect(saveNetworkSettings).not.toHaveBeenCalled();

  api!.proxyUrl.value = "http://127.0.0.1:7891";
  await api!.saveCustom();
  expect(saveNetworkSettings).toHaveBeenCalledWith(
    "tok",
    expect.objectContaining({
      mode: "custom",
      proxyUrl: "http://127.0.0.1:7891",
    }),
  );

  // 关闭：立刻落盘
  await api!.selectMode("off");
  expect(saveNetworkSettings).toHaveBeenCalledWith(
    "tok",
    expect.objectContaining({ mode: "off" }),
  );
});
