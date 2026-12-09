import { computed, onMounted, ref } from "vue";

import { useDesktop } from "../../../app/desktop";
import { DesktopApi, DesktopApiError } from "../../../shared/api/runtime";
import type { NetworkProxyMode, NetworkSettings } from "../../../shared/model/runtime/runtime";
import { showToast } from "../../../shared/model/ui/toast";
import { t } from "../../../shared/model/ui/ui-locale";

export function useNetworkSettings(api = new DesktopApi()) {
  const { session } = useDesktop();
  const busy = ref(false);
  const loaded = ref(false);
  const mode = ref<NetworkProxyMode>("system");
  const proxyUrl = ref("");

  const modeOptions = computed(() => [
    { id: "system" as const, label: t("networkModeSystem"), hint: t("networkModeSystemHint") },
    { id: "custom" as const, label: t("networkModeCustom"), hint: t("networkModeCustomHint") },
    { id: "off" as const, label: t("networkModeOff"), hint: t("networkModeOffHint") },
  ]);

  const showCustomFields = computed(() => mode.value === "custom");

  onMounted(() => void load());

  async function load(): Promise<void> {
    if (!session.value) return;
    try {
      const next = await api.networkSettings(session.value.token);
      applyLocal(next);
      loaded.value = true;
    } catch (caught) {
      showToast(messageOf(caught), "error");
    }
  }

  function applyLocal(next: NetworkSettings): void {
    mode.value = next.mode;
    proxyUrl.value = next.proxyUrl;
  }

  async function selectMode(next: NetworkProxyMode): Promise<void> {
    if (!session.value || busy.value || mode.value === next) return;
    const previous = snapshot();
    mode.value = next;
    if (next !== "custom") {
      await persist();
      return;
    }
    // 切到自定义：先露出表单，等用户填完再点保存（避免空 custom 被拒）
    if (!proxyUrl.value.trim()) return;
    const ok = await persist();
    if (!ok) applyLocal(previous);
  }

  async function saveCustom(): Promise<void> {
    if (!session.value || busy.value || mode.value !== "custom") return;
    await persist();
  }

  async function persist(): Promise<boolean> {
    if (!session.value) return false;
    busy.value = true;
    try {
      const saved = await api.saveNetworkSettings(session.value.token, {
        mode: mode.value,
        proxyUrl: proxyUrl.value.trim(),
      });
      applyLocal(saved);
      showToast(t("networkSaved"), "success");
      return true;
    } catch (caught) {
      showToast(messageOf(caught), "error");
      return false;
    } finally {
      busy.value = false;
    }
  }

  function snapshot(): NetworkSettings {
    return { mode: mode.value, proxyUrl: proxyUrl.value };
  }

  return {
    loaded,
    busy,
    mode,
    proxyUrl,
    modeOptions,
    showCustomFields,
    selectMode,
    saveCustom,
  };
}

function messageOf(caught: unknown): string {
  return caught instanceof DesktopApiError ? caught.message : t("networkSaveFailed");
}
