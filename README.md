<p align="center">
  <img src="apps/desktop/public/icon.png" alt="AgentUp" width="96" />
</p>

<h1 align="center">AgentUp</h1>

<p align="center"><strong>Use AI the way you use WhatsApp.</strong></p>

<p align="center">
  An AI team for your problems — each with their own craft.
</p>

<p align="center">
  <a href="https://github.com/MorvanZhou/agentup/releases">Download</a> ·
  <a href="https://agentup.me">Website</a> ·
  <a href="README_CN.md">中文</a>
</p>

<p align="center">
  <a href="https://github.com/MorvanZhou/agentup/releases"><img src="https://img.shields.io/github/v/release/MorvanZhou/agentup" alt="Release"></a>
  <img src="https://img.shields.io/github/license/MorvanZhou/agentup" alt="License">
  <a href="https://github.com/MorvanZhou/agentup/stargazers"><img src="https://img.shields.io/github/stars/MorvanZhou/agentup" alt="Stars"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-blue" alt="Platform">
</p>

<p align="center">
  <video src="docs/images/agentup-home-hero.en.mp4" width="720" controls muted loop playsinline poster="docs/images/feature-hero.png">
    <a href="docs/images/agentup-home-hero.en.mp4">Watch the product demo</a>
  </video>
</p>

<p align="center">
  <a href="docs/images/agentup-home-hero.en.mp4">▶ Product demo (EN)</a>
</p>

After installing to Applications, run this once so macOS will open the app:

```bash
xattr -cr /Applications/AgentUp.app
```

---

## Core pillars

| | |
|---|---|
| **Shared entity** | Recruit the same Agent, not a clone |
| **Split by role** | Narrow asks keep a clean context |
| **On your machine** | Runtime on-device, not a cloud VM |
| **Agent-first IM** | Message people, not open a tool |

---

## Add assistants

Add specialists like friends. No setup maze. When they improve, your side updates too.

- The right helper for each job
- Add once, come back anytime
- Ready to chat when you find them

## AI group chat

Drop the goal into a team chat. Your lead pulls product, design, frontend, and AppDev — each owns a lane; progress stays in one thread.

## Local agents or API

Connect Cursor / Claude Code / Codex on this machine, or plug in an API key. Switch models in chat without rebuilding your workflow.

## Remote from your phone

Keep AgentUp running on the desktop. Open the web console on your phone: send tasks, approve tools, read results. Work stays on that Mac.

## Browser + Computer Use

It can click in a real browser with your login, or drive Finder and desktop apps. Each move lands as a screenshot card in chat.

## Work on your PC

See desktop files, organize and create, then put results back in your folders — not only in a web chat.

## One chat at a time

Same question, two ways to chat, two answers. Narrow context stays clean; the right helper does not dig up last week’s paper thread.

---

## Providers

**Local agents** — Cursor, Claude Code, Codex, Workbuddy / CodeBuddy, OpenCode, DeepSeek, GitHub Copilot

**API** — OpenAI, Anthropic, Gemini, DeepSeek, Qwen, Kimi, Zhipu, Volcengine Ark, Tencent, Ollama, OpenRouter, xAI, Mistral, Groq, MiniMax, and custom OpenAI-compatible endpoints

---

## This repository

Open-source **desktop** (Electron + Vue) and **runtime** (local Node supervisor).

```bash
pnpm install
sh sh/start-desktop.sh --dev
```

Requires Node and [pnpm](https://pnpm.io) (see `packageManager` in `package.json`).

*Use AI like you message people.*
