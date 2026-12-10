---
name: browser-assist
description: 打开网址、网页点击/输入、填表、截图或读取页面时，必须 read 本 skill，经 tool_search 后调用 mcp__browser__*（外站登录态）或 mcp__playwright__*（本机 preview）。
---

平台 Browser Use 已注入。外站有窗 server 名为 `browser`；本机 headless 验页为 `playwright`。工具全名形如 `mcp__browser__browser_*` / `mcp__playwright__browser_*`，不要用裸名。

## 何时用哪套

| 场景 | search query | 工具前缀 |
|------|--------------|----------|
| 外站、需用户登录态、真人可见操作 | `browser` | `mcp__browser__*` |
| 本机 `preview_url` / CI 式页检 | `playwright` | `mcp__playwright__*` |

已登录任务**禁止**切到 `playwright`（headless 没有那份登录态）。关有窗后仍调 `mcp__browser__*`。

## 定时 / 自动化任务

需要复用当前登录态做巡检、通知「页面变了」时：用 `propose_task` 的 **`execution_mode='agent'`**，在 `prompt` 里写清打开哪页、比对什么、如何交卷；跑起来再 `tool_search` `browser` → `mcp__browser__*`。

**不要**为这类任务建 `execution_mode='script'`（脚本拿不到这份登录态），也**不要**把 Cookie 抠进脚本或自起无头 Playwright。仅当接口有稳定公开凭证、且不依赖浏览器登录时，才考虑纯脚本。

## 工具种类（两套同名后缀）

| 种类 | 工具 | 用途 |
|------|------|------|
| 导航 | `browser_navigate` / `browser_navigate_back` / `browser_tabs` | 打开 URL、后退、标签 |
| 观察 | `browser_snapshot` / `browser_take_screenshot` | 读结构 / 截图（**优先 snapshot**；勿每步 `take_screenshot`） |
| 指针 | `browser_click` / `browser_hover` / `browser_drag` / `browser_scroll` | 点击与指针动作 |
| 输入 | `browser_type` / `browser_fill` / `browser_fill_form` / `browser_press_key` / `browser_select_option` | 输入、填表、按键、下拉 |
| 等待与其它 | `browser_wait_for` / `browser_handle_dialog` / `browser_file_upload` / `browser_evaluate` / `browser_console_messages` / `browser_network_requests` / `browser_resize` / `browser_close` | 等待、对话框、上传、调试等 |

## 调用顺序

1. 按场景 `tool_search` 一次（`browser` 或 `playwright`），装齐套件后直接调，不要每步重搜。
2. 需要打开页时：`mcp__browser__browser_navigate`（或 playwright 对应名），参数带 `url`。
3. 操作前先 `browser_snapshot`（文本树）；**不要**每步 `browser_take_screenshot`。click/type 结果若已含 inline image，先读图再决定要不要另截。
4. 改页面后再 snapshot 校验；不要把整页 YAML 贴进对用户的回复。
5. 有窗窗口被用户关掉：继续调 `mcp__browser__*`，不要改搜 `playwright`。

## 边界

- 原生桌面 App → `computer`，不要用 browser 点本机 App。
- 能 API / 直链解决的，不要为了点而点。
- 支付、改账号、删数据等敏感操作先确认用户；失败如实转告，不编造结果。
