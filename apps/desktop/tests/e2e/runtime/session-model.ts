/** 会话当前模型 payload（与桌面 reader 对齐）。 */
export function sessionModelPayload(
  settings: {
  active_model: { template_id: string; model_id: string } | null;
  available_models: Array<{
    template_id: string;
    model_id: string;
    name: string;
    vendor_id?: string;
    vendor_label: string;
    option_label: string;
    label?: string;
    enabled: boolean;
    credits?: number;
  }>;
  configured: boolean;
  model_mode?: string;
  templates?: Array<{ id: string; access?: string; label?: string }>;
},
  followUp = false,
) {
  const enabled = settings.available_models.filter((model) => model.enabled);
  const activeAccess = settings.active_model
    ? settings.templates?.find((item) => item.id === settings.active_model!.template_id)?.access
    : undefined;
  return {
    current: settings.active_model,
    models: enabled.map((model) => ({
      template_id: model.template_id,
      model_id: model.model_id,
      name: model.name,
      vendor_id: model.vendor_id ?? "",
      vendor_label: model.vendor_label,
      option_label: model.option_label,
      label:
        model.label ??
        settings.templates?.find((item) => item.id === model.template_id)?.label ??
        "",
      credits: model.credits ?? null,
    })),
    configured: settings.configured,
    model_mode: settings.model_mode === "per_agent" ? "per_agent" : "unified",
    // 本地 Agent App 当前模型 → 桌面回合中发送改成排队（也可由 prompt 场景强制）
    follow_up: followUp || activeAccess === "agent-sdk",
  };
}
