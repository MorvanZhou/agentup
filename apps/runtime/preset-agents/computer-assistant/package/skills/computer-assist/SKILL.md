---
name: computer-assist
description: 操作本机原生桌面 App（点击、输入、读界面、Finder/系统设置等）时，必须 read 本 skill，经 tool_search 后调用 mcp__computer__*。
---

平台 Computer Use 已注入，server 名为 `computer`。工具全名形如 `mcp__computer__<tool>`，不要用裸名。

## 读屏（必守）

1. **唯一截图来源**：`get_app_state` / `click` / `press_key` 等 toolResult 里的 **inline image**。直接看这张图；**不要**在磁盘找 png，不要假设会写到 `/tmp`。
2. **AX 够用就先动手**：`get_app_state` 已有可用 `element_index` 时直接操作；**不要**仅为再看一张图反复 `get_app_state`，同阶段勿连续 `include_ax:false`。改 UI 后再观察一次即可；禁止无目的连刷截图。
3. **看不清时**：再调 `mcp__computer__get_app_state`（可 `include_ax:false` 只要图）。禁止为「放大 / 裁剪 / 高清」另开通道。
4. **禁止旁路截图与探窗**（会抓到前台 Electron/AgentUp，或 `could not create image from window` / 区域灰块）：
   - macOS：`screencapture`、AppleScript、`CGWindowList*`、ScreenCaptureKit、自写 Swift/ObjC crop
   - Windows：盲目全屏截图、自写探窗几何脚本
5. 点击 / 滚动坐标**一律**取自最近一次带图的 Computer Use 结果（窗口相对坐标）。

## 不要抢用户前台（必守）

目标：用户可继续用 AgentUp / 其它软件；默认不抢系统前台、不挪真实鼠标。

**Host（Computer Theater）实际行为**（以工具返回为准，不要按旧文档猜）：

- 写操作默认升 `sky_click` / `sky_key`（工具名仍是 `click` / `type_text` / `press_key`）。
- **默认不** park 到私有屏；`get_app_state` 带 `window_placement: agent_display` 会被 Host 拒绝（`computer.private_display_blocked`）。
- 未开接管时：`Raise` / `click_method: global` 会被拒（`computer.takeover_required`）。
- 个人微信键盘（`cmd+f` / 搜区打字等）：未接管会 `computer.wechat_search_unverified`；开接管后 Host 用 `open` 拉前台，再转发 OCU **默认按键**（剥掉 `sky_key`），`type_text` 会改成剪贴板粘贴。

| 做法 | 何时用 |
|------|--------|
| **默认** | 直接 `get_app_state` / `click` / `type_text`；有 AX 用 `element_index`，空壳用截图坐标 + `sky_*` |
| **接管** | 工具结果要求接管，或后台按键/点按确认无效（尤其自绘 UI / 微信搜人）；用户同意 HITL「接管模式」后重试 |
| **禁止** | `agent_display`；未授权 Raise / global |

注意：

- AgentUp（Electron）常是 `frontmost`——**正常**。仍选用户要的 App。
- `include_ax:false` 或空壳后，**禁止**对旧 `"0"` 调 Raise。
- 输入前用截图确认焦点；字进错框先清掉，勿盲目 `Return`。
- 个人微信搜人/读历史：优先 `wechat-assist`；本 skill 只做通用桌面，不要把微信当成普通 AX App。

## 工具种类

| 种类 | 工具 | 用途 |
|------|------|------|
| 发现 | `list_apps` | 列出运行中与近期用过的 App |
| 观察 | `get_app_state` | 开 session；**inline 截图** + AX 树；可用 `restore`，**禁止** `agent_display` |
| 指针 | `click` / `drag` / `scroll` / `perform_secondary_action` | 按 `element_index` 或坐标；macOS 坐标优先 `sky_click`；Raise 仅接管后 |
| 键盘 | `type_text` / `press_key` / `set_value` | 可编辑优先 `set_value`；macOS 默认路径优先 `sky_key`（微信接管下由 Host 改默认按键） |
| macOS | `query` / `select_text` | 定向 AX 查找 / 选中文本 |

## 调用顺序

1. `tool_search` 一次，query 用 `computer`（或 `desktop`），装齐 `mcp__computer__*`。
2. 不确定目标 App 时先调 `mcp__computer__list_apps`。`Electron`/`AgentUp` 为 frontmost 时仍选**用户要的 App**，不要改去点 Electron。
3. `mcp__computer__get_app_state`（参数 `app`）。不要带 `agent_display`。
4. **分支**：
   - AX 有可用控件 → 用 `element_index` 执行 `click` / `set_value` / `type_text` / `press_key` / `scroll` / `drag` 等；
   - AX 空壳或节点极少（自绘 / 部分 Electron）→ 认截图 + 窗口相对坐标；macOS 点击优先 `sky_click`，打字优先 `sky_key`。`include_ax:false` 或空壳后**不要**用旧 `element_index` 滚/点。
5. 点按/输入无效 → 截图确认焦点；仍无效且工具提示接管 → **请用户开接管**后重试。**不要**改 `agent_display` 或 `global`。
6. 改 UI 后再 `get_app_state` 校验（看图或 AX）。
7. macOS 上可用 `query` 精确定位；对空壳 App 勿空耗 `query`。

## 边界

- 普通网页 → `browser` / `playwright`，不要用 `computer` 点浏览器页。
- 能 shell / API / 文件解决的，不要走桌面点击。
- 优先 AX（`element_index`）；AX 不够用时再截图像素，不要旁路系统截屏。
- 禁止解析微信等 App 本地加密库 / 非官方 hook。
- 敏感操作（删除、改系统、支付等）先确认用户；失败如实转告，不编造结果。

## 踩坑

- 「截图没落盘」不是故障：图在 toolResult image 里；去 `find`、编译 crop、`screencapture` 是错误分支。
- **不要再调 `agent_display`**：Host 默认禁止；旧文档「先 park 私有屏」已作废。
- **后台 sky_* 不够时开接管**：自绘 App / 微信搜人需要真前台键窗；未接管硬按会假成功或字落错框。
- **Raise 是回落且须接管**：一上来 Raise 会打断用户；空壳后对 `"0"` Raise 会失败。
- **禁止 global**：抢鼠标/前台；门禁拒绝是预期。
