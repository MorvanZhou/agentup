import { computed, onMounted, ref, watch } from "vue";
import { renderSVG } from "uqr";

import { useDesktop } from "../../../app/desktop";
import { isAccountSession, isGuestSession } from "../../../shared/model/session/session";
import { showToast } from "../../../shared/model/ui/toast";
import { t, uiLocale } from "../../../shared/model/ui/ui-locale";
import { buildRemoteAppUrl } from "../model/remote-app-link";
import type { RemotePresenceStatus } from "../../../shared/api/runtime/remote";

export function useRemoteSettings() {
  const { api, session, beginBrowserLogin } = useDesktop();
  const presence = ref<RemotePresenceStatus>({ state: "idle" });
  const allowRemote = ref(false);
  const appUrl = ref("");
  const qrSvg = ref("");
  const claimExpiresAt = ref("");
  const busy = ref(false);
  const linkBusy = ref(false);
  const webBase = ref("");

  const deviceId = computed(() => presence.value.deviceId || "");
  const online = computed(() => presence.value.state === "online");
  // 开关跟本机持久化 allow_remote；presence 仅表示连接态
  const enabled = computed(() => allowRemote.value);

  onMounted(() => {
    void bootstrap();
    // e2e：Win 上 switch 的 DOM click 偶发不进 Vue，测例可直接调开启。
    // 清 busy：bootstrap/上一次失败若卡住，enableRemote 会静默 return，starts 永远为 0。
    const bag = window as unknown as {
      __agentUpE2e?: { enableRemote?: () => Promise<void> };
    };
    bag.__agentUpE2e = {
      ...(bag.__agentUpE2e ?? {}),
      enableRemote: async () => {
        busy.value = false;
        await enableRemote();
      },
    };
  });

  watch(
    () => (session.value ? `${session.value.userId}:${session.value.token}` : ""),
    () => {
      void bootstrap();
    },
  );

  /** bridge webUrl 可能比 onMounted 晚到；扫码前再取一次。 */
  async function ensureWebBase(): Promise<string> {
    if (webBase.value) return webBase.value;
    try {
      const base = (await window.agentUp?.webUrl?.())?.trim() || "";
      if (base) webBase.value = base.replace(/\/$/, "");
    } catch {
      /* e2e 可能无 bridge */
    }
    return webBase.value;
  }

  async function bootstrap(): Promise<void> {
    await ensureWebBase();
    const current = session.value;
    if (!current || isGuestSession(current)) {
      presence.value = { state: "idle" };
      allowRemote.value = false;
      appUrl.value = "";
      qrSvg.value = "";
      return;
    }
    const token = current.token;
    const userId = current.userId;
    try {
      presence.value = await api.remotePresenceStatus(token, userId);
      if (typeof presence.value.allowRemote === "boolean") {
        allowRemote.value = presence.value.allowRemote;
      } else {
        const config = await api.remoteLocalConfig(token, userId);
        allowRemote.value = config.allowRemote;
        if (!presence.value.deviceId && config.deviceId) {
          presence.value = { ...presence.value, deviceId: config.deviceId };
        }
      }
      if (presence.value.state === "online" && presence.value.deviceId) {
        await refreshLink();
      }
    } catch {
      /* 未开远程时 idle */
    }
  }

  async function enableRemote(): Promise<void> {
    const current = session.value;
    if (!current || !isAccountSession(current) || busy.value) return;
    busy.value = true;
    try {
      // 慢机上点开关时 bootstrap 可能还没写上 webBase；先补齐再 start/claim。
      await ensureWebBase();
      // presence 内存可能还没 deviceId：先回落本机 remote.json，再交给 runtime 二次回落
      let deviceId = presence.value.deviceId?.trim() || "";
      if (!deviceId) {
        try {
          const config = await api.remoteLocalConfig(current.token, current.userId);
          deviceId = config.deviceId?.trim() || "";
          if (deviceId) {
            presence.value = { ...presence.value, deviceId };
          }
        } catch {
          /* 无落盘配置则首次登记 */
        }
      }
      presence.value = await api.remotePresenceStart(current.token, {
        ...(deviceId ? { deviceId } : {}),
        userId: current.userId,
      });
      if (presence.value.state === "error") {
        showToast(presence.value.detail || t("remoteStartFailed"), "error");
        return;
      }
      allowRemote.value = presence.value.allowRemote !== false;
      await refreshLink();
      showToast(t("remoteEnabled"), "success");
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("remoteStartFailed"), "error");
    } finally {
      busy.value = false;
    }
  }

  async function disableRemote(): Promise<void> {
    const current = session.value;
    if (!current || !isAccountSession(current) || busy.value) return;
    busy.value = true;
    try {
      const id = deviceId.value;
      if (id) {
        await api.remoteSetAllow(current.token, false, {
          deviceId: id,
          userId: current.userId,
        });
      } else {
        await api.remotePresenceStop(current.token, current.userId);
      }
      allowRemote.value = false;
      presence.value = { state: "idle", deviceId: id || undefined, allowRemote: false };
      appUrl.value = "";
      qrSvg.value = "";
      claimExpiresAt.value = "";
      showToast(t("remoteDisabled"), "success");
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("remoteStopFailed"), "error");
    } finally {
      busy.value = false;
    }
  }

  async function onToggle(next: boolean): Promise<void> {
    if (next) await enableRemote();
    else await disableRemote();
  }

  async function refreshLink(): Promise<void> {
    const current = session.value;
    const id = deviceId.value;
    if (!current || !id || linkBusy.value) return;
    const base = await ensureWebBase();
    if (!base) {
      showToast(t("remoteNoWebBase"), "error");
      return;
    }
    linkBusy.value = true;
    try {
      const issued = await api.remoteCreateClaim(current.token, id);
      const url = buildRemoteAppUrl(base, uiLocale.value, {
        deviceId: issued.deviceId || id,
        claim: issued.claim,
      });
      appUrl.value = url;
      claimExpiresAt.value = issued.expiresAt;
      qrSvg.value = renderSVG(url, { ecc: "M", border: 2 });
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("remoteClaimFailed"), "error");
    } finally {
      linkBusy.value = false;
    }
  }

  async function copyLink(): Promise<void> {
    if (!appUrl.value) {
      await refreshLink();
    }
    if (!appUrl.value) return;
    try {
      await navigator.clipboard.writeText(appUrl.value);
      showToast(t("remoteLinkCopied"), "success");
    } catch {
      showToast(t("remoteCopyFailed"), "error");
    }
  }

  async function openLink(): Promise<void> {
    if (!appUrl.value) await refreshLink();
    if (!appUrl.value) return;
    try {
      await window.agentUp?.openExternal?.(appUrl.value);
    } catch {
      showToast(t("remoteOpenFailed"), "error");
    }
  }

  /** 撤销本机云侧登记；下次开启会重新发 device_id */
  async function revokeDevice(): Promise<void> {
    const current = session.value;
    if (!current || !isAccountSession(current) || busy.value) return;
    const id = deviceId.value;
    if (!id) {
      showToast(t("remoteRevokeNoDevice"), "error");
      return;
    }
    busy.value = true;
    try {
      await api.remoteRevokeDevice(current.token, {
        deviceId: id,
        userId: current.userId,
      });
      allowRemote.value = false;
      presence.value = { state: "idle", allowRemote: false };
      appUrl.value = "";
      qrSvg.value = "";
      claimExpiresAt.value = "";
      showToast(t("remoteRevoked"), "success");
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("remoteRevokeFailed"), "error");
    } finally {
      busy.value = false;
    }
  }

  return {
    session,
    presence,
    deviceId,
    online,
    enabled,
    busy,
    linkBusy,
    appUrl,
    qrSvg,
    claimExpiresAt,
    beginBrowserLogin,
    onToggle,
    refreshLink,
    copyLink,
    openLink,
    revokeDevice,
  };
}
