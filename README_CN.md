<p align="center">
  <img src="apps/desktop/public/icon.png" alt="AgentUp" width="96" />
</p>

<h1 align="center">AgentUp</h1>

<p align="center"><strong>像用微信那样用 AI。</strong></p>

<p align="center">
  AI 团队来解决你的问题，各有所长，各司其职。
</p>

<p align="center">
  <a href="https://github.com/MorvanZhou/agentup/releases">下载</a> ·
  <a href="https://agentup.me">官网</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/MorvanZhou/agentup/releases"><img src="https://img.shields.io/github/v/release/MorvanZhou/agentup" alt="Release"></a>
  <img src="https://img.shields.io/github/license/MorvanZhou/agentup" alt="License">
  <a href="https://github.com/MorvanZhou/agentup/stargazers"><img src="https://img.shields.io/github/stars/MorvanZhou/agentup" alt="Stars"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-blue" alt="Platform">
</p>

<p align="center">
  <video src="docs/images/agentup-home-hero.zh.mp4" width="720" controls muted loop playsinline poster="docs/images/feature-hero.png">
    <a href="docs/images/agentup-home-hero.zh.mp4">观看产品演示</a>
  </video>
</p>

<p align="center">
  <a href="docs/images/agentup-home-hero.zh.mp4">▶ 产品演示（中文）</a>
</p>

安装到「应用程序」后，在终端执行一次下面的命令，才能正常打开：

```bash
xattr -cr /Applications/AgentUp.app
```

---

## 核心特点

| | |
|---|---|
| **共享实体** | 招募同一个 Agent，不是 clone |
| **分人办事** | 窄任务不背全家桶 |
| **本机现场** | 运行包上门，非云电脑 |
| **Agent 主体 IM** | 找人办事，不是开工具窗 |

---

## 加助手

像加好友一样加上，不用自己折腾设置。对方变强了，你这边自动跟上。

- 每件事，找对助手
- 加一次，以后继续找它
- 找到就能开聊

## AI 群聊

把目标丢进开发团队群聊。私人助理拉上产品、设计、前端和 App，各干各的，进度在同一个会话里看得见。

## 本地 Agent 与 API

接 Cursor / Claude Code / Codex 等本机 Agent，或填 Key 接通模型。群里随时切模型，不用重搭工作流。

## 手机远程

电脑开着 AgentUp，手机打开网页控制台：发任务、批审批、看结果。人可以走开，工作还在这台机器上跑。

## 浏览器 + 电脑操控

能在带登录态的浏览器里点选填表，也能操控 Finder 等本机 App。动作截进聊天气泡，方便回看。

## 在你电脑上干活

看得见桌面文件，整理、生成、保存都在本机；结果直接落回文件夹。

## 一对一聊天

同一句话，两种聊法，两种答案。窄上下文更干净；对口的助手不会翻出上周的论文讨论。

---

## 接入方式

**本地 Agents** — Cursor、Claude Code、Codex、Workbuddy / CodeBuddy、OpenCode、DeepSeek、GitHub Copilot

**API** — OpenAI、Anthropic、Gemini、DeepSeek、Qwen、Kimi、智谱、火山方舟、腾讯云、Ollama、OpenRouter、xAI、Mistral、Groq、MiniMax，以及自定义 OpenAI 兼容接口

---

## 本仓库

开源的 **桌面端**（Electron + Vue）和 **运行时**（本地 Node 监督进程）。

```bash
pnpm install
sh sh/start-desktop.sh --dev
```

需要 Node 和 [pnpm](https://pnpm.io)（见 `package.json` 里的 `packageManager`）。

*像给朋友发消息一样使用 AI。*
