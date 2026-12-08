import { ref } from "vue";

/**
 * 本机会话 / 群模型变更代数（来自 desktop-pulse.session_model_epoch）。
 * 远程 /app 改模型后 Desktop Composer 对照重拉；与 providerConfigEpoch 独立。
 */
export const sessionModelEpoch = ref(0);

export function applySessionModelEpoch(next: number): void {
  if (!Number.isFinite(next) || next <= sessionModelEpoch.value) return;
  sessionModelEpoch.value = next;
}
