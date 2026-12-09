/** runtime 下发 / 落盘默认值 / 校验错误；不与 Desktop 词库合并。 */
export const zh: Record<string, string> = {
  "provider.vendor.ollama": "Ollama（本机）",
  "provider.vendor.zhipu": "智谱",
  "provider.vendor.alibaba": "阿里云",
  "provider.vendor.bytedance": "字节跳动",
  "provider.vendor.tencent": "腾讯云",
  "provider.vendor.custom": "自定义",

  "provider.option.officialApi": "官方 API",
  "provider.option.localService": "本机服务",
  "provider.option.moonshotIntl": "Moonshot 国际",
  "provider.option.moonshotCn": "Moonshot 国内",
  "provider.option.minimaxIntl": "国际",
  "provider.option.minimaxCn": "国内",
  "provider.option.qwenTokenPlanCn": "Qwen Token Plan 国内",
  "provider.option.volcengineArk": "火山方舟",
  "provider.option.openaiCompatible": "OpenAI 兼容接口",
  "provider.option.agentSdk": "本地 Agent App",

  "provider.template.ollama.label": "Ollama（本机）",
  "provider.template.ollama.hint": "保存后自动拉取本机已下载的模型，在上方列表里开关即可",
  "provider.template.openrouter.hint": "一把钥匙聚合多家模型；填 OpenRouter API Key 即可",
  "provider.template.huggingface.hint": "使用 Hugging Face Token（HF_TOKEN）",
  "provider.template.opencode.hint": "OpenCode Zen 模型网关；填 API Key（不是本地 Agent App）",
  "provider.template.opencode-go.hint": "OpenCode Go 模型网关；填 API Key（不是本地 Agent App）",
  "provider.template.kimi-coding.hint": "编程套餐端点",
  "provider.template.zai-coding-cn.hint": "国内 Coding 端点",
  "provider.template.volcengine-ark.label": "字节 · 火山方舟",
  "provider.template.volcengine-ark.hint": "火山方舟 Coding 端点",
  "provider.template.tencent-tokenhub.label": "腾讯 TokenHub",
  "provider.template.tencent-tokenhub.hint": "兼容 OpenAI 的接口",
  "provider.template.tencent-coding.label": "腾讯 Coding Plan",
  "provider.template.tencent-coding.hint": "兼容 OpenAI 的编程套餐接口",
  "provider.template.custom-openai.label": "自定义 OpenAI Compatible",

  "provider.template.claude-agent-sdk.label": "Claude Code",
  "provider.template.claude-agent-sdk.hint":
    "用 Anthropic Console API Key 在本机跑 Claude Code",
  "provider.template.codebuddy-sdk.label": "Workbuddy / CodeBuddy",
  "provider.template.codebuddy-sdk.hint": "用你的 Workbuddy / CodeBuddy 订阅执行任务（无需 API Key）",
  "provider.template.cursor-sdk.label": "Cursor",
  "provider.template.cursor-sdk.hint":
    "用你的 Cursor 订阅在本机跑 Agent（无需 API Key）",
  "provider.template.codex-sdk.label": "Codex - ChatGPT",
  "provider.template.codex-sdk.hint":
    "用你的 ChatGPT 订阅在本机跑 Codex Agent（无需 API Key）",
  "provider.template.opencode-sdk.label": "OpenCode",
  "provider.template.opencode-sdk.hint":
    "用你的 OpenCode 官方账号在本机跑 Agent（无需自备模型 API Key）",
  "provider.template.copilot-sdk.label": "GitHub Copilot",
  "provider.template.copilot-sdk.hint":
    "用你的 GitHub Copilot 订阅在本机跑 Agent（无需 API Key）",
  "provider.template.deepseek-harness-sdk.label": "DeepSeek Harness",
  "provider.template.deepseek-harness-sdk.hint":
    "用 DeepSeek 平台 API Key 在本机跑 Harness Agent（developer preview）",

  "agentSdk.fail.noDetail": "未知原因",
  "agentSdk.fail.not_installed":
    "本地 Agent App 尚未接入（{detail}）。请到「设置 → 本地 Agent App 接入」点「开始接入」后重试。",
  "agentSdk.fail.not_logged_in":
    "本地 Agent App 的登录态已失效（{detail}）。请在设置里重新登录 Workbuddy / CodeBuddy 后重试。",
  "agentSdk.fail.model_unavailable":
    "本地 Agent App 的当前账号用不了这个模型（{detail}）。请在「启用服务」里换成该 App 查到的其它模型后重试。",
  "agentSdk.fail.quota":
    "本地 Agent App 的订阅额度已用尽（{detail}）。请到 Workbuddy / CodeBuddy 查看额度，或换一个仍可用的模型后重试。",
  "agentSdk.fail.rate_limited":
    "本地 Agent App 请求过于频繁（{detail}）。稍等一会儿再试，或把任务拆小一些。",
  "agentSdk.fail.timeout":
    "本地 Agent App 超过 {detail} 没有给出结果。它可能还在跑；可以重试，或到它的终端看进度。",
  "agentSdk.fail.network":
    "本地 Agent App 无法连上厂商服务（{detail}）。若需访问境外模型，请确认本机已配置 HTTP_PROXY/HTTPS_PROXY，或开启代理 TUN / 系统代理后重试。",
  "agentSdk.fail.incompatible":
    "本机接入的本地 Agent App 不能被 AgentUp 调用（{detail}）。请在设置里移除接入后重新接入。",
  "agentSdk.fail.unknown":
    "本地 Agent App 执行失败（{detail}）。可在设置里重新登录，或移除接入后重新接入。",

  "identity.systemTemplate": "你是{name}。岗位：{role}。\n\n{background}",
  "identity.err.nameLength": "名称须为 1–80 个字符",
  "identity.err.roleLength": "岗位须为 1–40 个字符",
  "identity.err.backgroundLength": "人物背景须为 1–300 个字符",

  "pa.defaultName": "小A",
  "pa.defaultRole": "我的助理",
  "pa.defaultBackground": "优先理解用户目标，使用用户为你配置的 Skills、MCP 与工作规则完成任务。",

  "preset.browser-assistant.name": "浏览器操作助手",
  "preset.browser-assistant.role": "网页操作",
  "preset.browser-assistant.background":
    "帮助用户在网页上导航、点击、填写与核对页面；外站登录态优先有窗 Browser Use。",
  "preset.computer-assistant.name": "电脑操作助手",
  "preset.computer-assistant.role": "桌面操作",
  "preset.computer-assistant.background":
    "帮助用户操作本机原生桌面 App（Finder、系统设置、各类桌面端 App 等）。",
  "preset.wechat-assistant.name": "微信操作助手",
  "preset.wechat-assistant.role": "微信桌面",
  "preset.wechat-assistant.background":
    "只操作本机个人微信桌面端：搜人、发消息、看未读、在会话或聊天记录里找内容。",

  "pa.err.nameLength": "助理名称须为 1–80 个字符",
  "pa.err.roleLength": "岗位须为 1–40 个字符",
  "pa.err.backgroundLength": "人物背景须为 1–300 个字符",
  "pa.err.avatarType": "头像只支持 PNG、JPEG 或 WebP",
  "pa.err.avatarSize": "头像须小于 1MB",
  "pa.err.avatarMismatch": "头像内容与图片格式不一致",
  "pa.err.invalidRequest": "请求无效",
  "pa.err.avatarRemoveUnsupported": "不支持移除头像",

  "la.err.invalidId": "本机 Agent ID 无效",
  "la.err.notFound": "找不到本机 Agent",
  "la.err.createFailed": "创建本机 Agent 失败",
  "la.err.nameLength": "名称须为 1–80 个字符",
  "la.err.roleLength": "岗位须为 1–40 个字符",
  "la.err.backgroundLength": "人物背景须为 1–300 个字符",
  "la.err.corrupt": "本机 Agent 数据损坏",
  "la.err.avatarType": "头像只支持 PNG、JPEG 或 WebP",
  "la.err.avatarSize": "头像须小于 1MB",
  "la.err.avatarMismatch": "头像内容与图片格式不一致",
  "la.err.invalidRequest": "请求无效",
  "la.err.packageInvalid": "运行包无效",
  "la.err.mcpInvalid": "外部工具配置无效",
  "la.err.mcpTooLarge": "外部工具配置过大",
  "la.err.skillNotFound": "找不到该 Skill",
  "la.err.skillExportPath": "导出路径须为 .zip 文件",
  "la.err.skillExportFailed": "导出 Skill 失败",

  "chat.modelUnavailable": "当前模型服务不可用，请尝试切换模型。",
  "chat.rateLimited": "模型请求过于频繁或服务繁忙，请稍后再试。",
  "chat.quotaExhausted":
    "当前模型额度或套餐已用尽（或未开通付费）。请到该供应商控制台检查余额/账单，或在设置里换一个仍可用的模型后再试。",
  "chat.authFailed":
    "模型鉴权失败，可能是 API Key 无效、过期或权限不足。请到设置里检查该供应商的密钥后重试，或切换其他模型。",
  "chat.providerCallFailed":
    "模型调用失败：{detail}。可检查 API Key、余额/套餐是否正常，或切换模型后重试。",
  "chat.turnCancelled": "已停止",
  "chat.outputLengthExceeded":
    "输出达到模型上限（自动续写后仍无可用正文，可能被推理占满）。可拆小任务或换更大输出上限的模型。",
  "chat.emptyAssistantResult":
    "未返回可用结果。常见原因：模型额度用尽、服务短暂故障，或输出被截断。请检查供应商余额/套餐，或切换模型后重试。",
  "chat.streamDegenerationAborted":
    "模型输出陷入重复或控制符刷屏，已自动停止。请重试或换模型。",

  "work.interruptedByExit": "应用已退出，这项工作在完成前中断",

  "group.holderUnopenable": "无法打开这位成员的会话",

  "schedule.unattendedAckRequired": "创建定时任务前必须确认知晓无人值守自动放行规则",
  "schedule.notFound": "定时任务不存在",
  "schedule.runNotFound": "执行记录不存在",
  "schedule.alreadyRunning": "该定时任务正在执行中",
  "schedule.skippedBusy": "上一轮仍在执行中，本轮自动跳过",
  "schedule.modelUnavailable": "任务配置的模型不可用或已被禁用，请在设置或任务中更换模型",
  "schedule.noModelConfigured": "尚未配置可用模型，请先在设置或对应会话中配置模型",
  "schedule.fixedProviderRequired": "请先为这个模型任务选定固定的服务商和模型",
  "schedule.agentUnavailable": "无法打开执行该任务的 Agent",
  "schedule.groupUnavailable": "所属群聊不存在或执行成员已不在群内",
  "schedule.fileInvalidPath": "任务依赖文件路径无效或不允许使用符号链接",
  "schedule.fileTooLarge": "任务依赖文件超过大小限制（单文件上限 10MB，总计上限 20MB）",
  "schedule.fileLimitExceeded": "任务依赖文件数量超过上限（最多 50 个）",
  "schedule.commandRequired": "脚本直跑模式下执行命令不能为空",
  "schedule.scriptTimedOut": "脚本执行超时（超过 10 分钟上限）",
  "schedule.threadNotForScript": "脚本型任务只能在独立工作区运行，不能投递到会话",
  "schedule.threadBusy": "所属会话正在忙，请稍后再试或改用独立工作区运行",
  "schedule.threadDispatched": "已投递到所属会话",
  "schedule.threadQueued": "所属会话忙碌，已排队到下一轮",
  "schedule.invalidLaunchTarget": "无效的运行落点（仅支持 isolated 或 thread）",
};
