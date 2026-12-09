/** runtime catalog (en); keys must match zh.ts. */
export const en: Record<string, string> = {
  "provider.vendor.ollama": "Ollama (local)",
  "provider.vendor.zhipu": "Zhipu",
  "provider.vendor.alibaba": "Alibaba Cloud",
  "provider.vendor.bytedance": "ByteDance",
  "provider.vendor.tencent": "Tencent Cloud",
  "provider.vendor.custom": "Custom",

  "provider.option.officialApi": "Official API",
  "provider.option.localService": "Local service",
  "provider.option.moonshotIntl": "Moonshot International",
  "provider.option.moonshotCn": "Moonshot China",
  "provider.option.minimaxIntl": "International",
  "provider.option.minimaxCn": "China",
  "provider.option.qwenTokenPlanCn": "Qwen Token Plan China",
  "provider.option.volcengineArk": "Volcengine Ark",
  "provider.option.openaiCompatible": "OpenAI-compatible API",
  "provider.option.agentSdk": "Local agent app",

  "provider.template.ollama.label": "Ollama (local)",
  "provider.template.ollama.hint": "After saving we fetch locally installed models; toggle them in the list above",
  "provider.template.openrouter.hint": "One key for many models — paste your OpenRouter API key",
  "provider.template.huggingface.hint": "Use a Hugging Face token (HF_TOKEN)",
  "provider.template.opencode.hint": "OpenCode Zen model gateway — API key (not the local agent app)",
  "provider.template.opencode-go.hint": "OpenCode Go model gateway — API key (not the local agent app)",
  "provider.template.kimi-coding.hint": "Coding plan endpoint",
  "provider.template.zai-coding-cn.hint": "China coding endpoint",
  "provider.template.volcengine-ark.label": "ByteDance · Volcengine Ark",
  "provider.template.volcengine-ark.hint": "Volcengine Ark coding endpoint",
  "provider.template.tencent-tokenhub.label": "Tencent TokenHub",
  "provider.template.tencent-tokenhub.hint": "OpenAI-compatible API",
  "provider.template.tencent-coding.label": "Tencent Coding Plan",
  "provider.template.tencent-coding.hint": "OpenAI-compatible coding plan API",
  "provider.template.custom-openai.label": "Custom OpenAI Compatible",

  "provider.template.claude-agent-sdk.label": "Claude Code",
  "provider.template.claude-agent-sdk.hint":
    "Runs Claude Code locally with an Anthropic Console API key",
  "provider.template.codebuddy-sdk.label": "Workbuddy / CodeBuddy",
  "provider.template.codebuddy-sdk.hint": "Runs tasks with your Workbuddy / CodeBuddy subscription — no API key",
  "provider.template.cursor-sdk.label": "Cursor",
  "provider.template.cursor-sdk.hint":
    "Runs a local agent with your Cursor subscription — no API key",
  "provider.template.codex-sdk.label": "Codex - ChatGPT",
  "provider.template.codex-sdk.hint":
    "Runs a local Codex agent with your ChatGPT subscription — no API key",
  "provider.template.opencode-sdk.label": "OpenCode",
  "provider.template.opencode-sdk.hint":
    "Runs a local agent with your official OpenCode account — no model API key required",
  "provider.template.copilot-sdk.label": "GitHub Copilot",
  "provider.template.copilot-sdk.hint":
    "Runs a local agent with your GitHub Copilot subscription — no API key",
  "provider.template.deepseek-harness-sdk.label": "DeepSeek Harness",
  "provider.template.deepseek-harness-sdk.hint":
    "Runs DeepSeek Harness locally with your platform API key (developer preview)",

  "agentSdk.fail.noDetail": "unknown reason",
  "agentSdk.fail.not_installed":
    "The local agent app is not connected ({detail}). Open Settings → Local agent apps, click Connect, then retry.",
  "agentSdk.fail.not_logged_in":
    "The local agent app is no longer signed in ({detail}). Sign in to Workbuddy / CodeBuddy again in Settings, then retry.",
  "agentSdk.fail.model_unavailable":
    "This account cannot use that model in the local agent app ({detail}). Switch to another model listed by that app in Enable services and retry.",
  "agentSdk.fail.quota":
    "The local agent app's subscription quota is used up ({detail}). Check your quota in Workbuddy / CodeBuddy, or switch to another model that still works.",
  "agentSdk.fail.rate_limited":
    "The local agent app is being rate limited ({detail}). Wait a moment and retry, or split the task into smaller steps.",
  "agentSdk.fail.timeout":
    "The local agent app produced no result within {detail}. It may still be running; retry, or check its terminal for progress.",
  "agentSdk.fail.network":
    "The local agent app could not reach the vendor service ({detail}). For overseas models, set HTTP_PROXY/HTTPS_PROXY for the app, or enable TUN/system proxy, then retry.",
  "agentSdk.fail.incompatible":
    "The connected local agent app cannot be called by AgentUp ({detail}). Remove the connection in Settings and connect again.",
  "agentSdk.fail.unknown":
    "The local agent app failed ({detail}). Sign in again, or remove the connection and connect again in Settings.",

  "identity.systemTemplate": "You are {name}. Role: {role}.\n\n{background}",
  "identity.err.nameLength": "Name must be 1–80 characters",
  "identity.err.roleLength": "Role must be 1–40 characters",
  "identity.err.backgroundLength": "Background must be 1–300 characters",

  "pa.defaultName": "Ace",
  "pa.defaultRole": "Personal assistant",
  "pa.defaultBackground":
    "Focus on the user's goals. Use the Skills, MCP, and work rules they configured for you.",

  "preset.browser-assistant.name": "Browser assistant",
  "preset.browser-assistant.role": "Web browsing",
  "preset.browser-assistant.background":
    "Help navigate, click, fill, and verify pages; prefer windowed Browser Use for logged-in sites.",
  "preset.computer-assistant.name": "Computer assistant",
  "preset.computer-assistant.role": "Desktop control",
  "preset.computer-assistant.background":
    "Help operate native desktop apps on this computer (Finder, Settings, and other desktop apps).",
  "preset.wechat-assistant.name": "WeChat assistant",
  "preset.wechat-assistant.role": "WeChat desktop",
  "preset.wechat-assistant.background":
    "Operate the personal WeChat desktop app only: find contacts, send messages, check unread, and search chats.",

  "pa.err.nameLength": "Name must be 1–80 characters",
  "pa.err.roleLength": "Role must be 1–40 characters",
  "pa.err.backgroundLength": "Background must be 1–300 characters",
  "pa.err.avatarType": "Avatar must be PNG, JPEG, or WebP",
  "pa.err.avatarSize": "Avatar must be under 1MB",
  "pa.err.avatarMismatch": "Avatar bytes do not match the image type",
  "pa.err.invalidRequest": "Invalid request",
  "pa.err.avatarRemoveUnsupported": "Removing the avatar is not supported",

  "la.err.invalidId": "Invalid local agent id",
  "la.err.notFound": "Local agent not found",
  "la.err.createFailed": "Failed to create local agent",
  "la.err.nameLength": "Name must be 1–80 characters",
  "la.err.roleLength": "Role must be 1–40 characters",
  "la.err.backgroundLength": "Background must be 1–300 characters",
  "la.err.corrupt": "Local agent data is corrupt",
  "la.err.avatarType": "Avatar must be PNG, JPEG, or WebP",
  "la.err.avatarSize": "Avatar must be under 1MB",
  "la.err.avatarMismatch": "Avatar bytes do not match the image type",
  "la.err.invalidRequest": "Invalid request",
  "la.err.packageInvalid": "Invalid agent package",
  "la.err.mcpInvalid": "Invalid MCP configuration",
  "la.err.mcpTooLarge": "MCP configuration is too large",
  "la.err.skillNotFound": "Skill not found",
  "la.err.skillExportPath": "Export path must be a .zip file",
  "la.err.skillExportFailed": "Failed to export skill",

  "chat.modelUnavailable": "The current model service is unavailable. Please try switching models.",
  "chat.rateLimited": "The model is rate-limited or temporarily busy. Please try again shortly.",
  "chat.quotaExhausted":
    "This model's quota or plan is exhausted (or paid billing is not enabled). Check balance/billing in that provider's console, or switch to another available model in Settings.",
  "chat.authFailed":
    "Model authentication failed — the API key may be invalid, expired, or lack permission. Check the provider key in Settings, or switch models.",
  "chat.providerCallFailed":
    "Model call failed: {detail}. Check the API key and quota/billing, or switch models and retry.",
  "chat.turnCancelled": "Stopped",
  "chat.outputLengthExceeded":
    "Output hit the model limit with no usable text after automatic continuation (often spent on reasoning). Split the task or use a model with a higher output cap.",
  "chat.emptyAssistantResult":
    "No usable result was returned. Common causes: exhausted quota, a brief provider outage, or truncated output. Check billing/quota or switch models and retry.",
  "chat.streamDegenerationAborted":
    "The model started repeating itself or flooding control tokens, so generation was stopped. Retry or switch models.",

  "work.interruptedByExit": "The app exited before this work finished.",

  "group.holderUnopenable": "This member's session could not be opened",

  "schedule.unattendedAckRequired": "You must acknowledge unattended execution permissions before creating a scheduled task.",
  "schedule.notFound": "Scheduled task not found.",
  "schedule.runNotFound": "Scheduled run record not found.",
  "schedule.alreadyRunning": "This scheduled task is already running.",
  "schedule.skippedBusy": "Skipped because the previous run was still in progress.",
  "schedule.modelUnavailable": "The configured model for this scheduled task is unavailable or disabled.",
  "schedule.noModelConfigured": "No available model is configured. Configure a provider in Settings first.",
  "schedule.fixedProviderRequired": "Choose a fixed provider and model for this task before it can run.",
  "schedule.agentUnavailable": "Could not open the Agent assigned to this scheduled task.",
  "schedule.groupUnavailable": "The group no longer exists or the executor member was removed.",
  "schedule.fileInvalidPath": "Invalid task dependency file path or symbolic link is not allowed.",
  "schedule.fileTooLarge": "Task dependency file exceeds size limit (10MB per file, 20MB total).",
  "schedule.fileLimitExceeded": "Too many task dependency files (maximum 50 files).",
  "schedule.commandRequired": "Execution command is required in script mode.",
  "schedule.scriptTimedOut": "Script execution timed out (exceeded 10m limit).",
  "schedule.threadNotForScript": "Code tasks can only run in an isolated workspace, not in a chat thread.",
  "schedule.threadBusy": "The owning conversation is busy. Try again later or run in an isolated workspace.",
  "schedule.threadDispatched": "Dispatched to the owning conversation.",
  "schedule.threadQueued": "Owning conversation is busy; queued for the next turn.",
  "schedule.invalidLaunchTarget": "Invalid launch target (only isolated or thread).",
};
