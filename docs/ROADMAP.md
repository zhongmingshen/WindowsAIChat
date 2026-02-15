# AIChat 能力提升路线图

> 生成日期: 2026-02-14
> 状态标记: ⬜ 未开始 | 🔨 进行中 | ✅ 已完成

---

## Phase 1 — 核心补齐（1-2 周）

### 1.1 ✅ 剪贴板读写（mcp-window-manager）

- **工具**: `clipboard_read`, `clipboard_write`
- **实现**: PowerShell `Get-Clipboard` / `Set-Clipboard`
- **估计工时**: 0.5 天
- **完成日期**: 2026-02-14

### 1.2 ✅ 鼠标高级操作（mcp-window-manager）

- **工具**: `ui_scroll`, `ui_drag`, `ui_mouse_move`
- **实现**: PowerShell + Win32 `mouse_event` / `SendInput`
- **估计工时**: 1 天
- **完成日期**: 2026-02-14

### 1.3 ✅ 截图增强（mcp-window-manager）

- **功能**: 区域截图（`region` 参数）、返回 base64（`returnBase64` 参数）
- **修改**: `screenshot` 工具增加参数
- **估计工时**: 0.5 天
- **完成日期**: 2026-02-14

### 1.4 ✅ 安全确认机制（C# 后端 + 前端）

- **后端**: 工具标记风险等级（safe/system/destructive），`GetToolRiskLevel()` 分类
- **后端**: `ChatOrchestrator` 在执行 destructive/system 工具前发送确认请求到前端
- **后端**: `WebViewBridge.SendToolConfirm()` 发送 `tool_confirm` 消息
- **后端**: `MainWindow.HandleToolConfirmResponse()` 处理前端响应
- **前端**: `ToolConfirmDialog.vue` 弹出确认对话框，红色/橙色风险标记
- **前端**: `useChat.ts` 添加 `pendingConfirmation` 状态 + `respondToolConfirm()`
- **超时**: 5 分钟无响应自动拒绝
- **估计工时**: 2 天
- **完成日期**: 2026-02-14

### 1.5 ✅ UIA 元素感知（mcp-window-manager）

- **工具**: `ui_inspect`, `ui_find_element`, `ui_element_action`
- **实现**: PowerShell + UIAutomation API（`System.Windows.Automation`）
- **估计工时**: 3 天
- **完成日期**: 2026-02-14

### 1.6 ✅ 图片上传 + 多模态消息（前端 + 后端）

- **前端**: `ChatInput` 添加图片粘贴/上传/预览，支持 4MB 限制
- **前端**: `MessageBubble` 支持内联图片渲染 + 全屏查看器
- **后端**: `ProviderMessage.Content` 从 `string?` 改为 `object?`，支持 content-parts 数组
- **后端**: `ImageAttachment` 类 + `BuildMultimodalContent()` 辅助方法
- **后端**: `MainWindow` 从 payload 提取 images 传递到 `ProcessUserMessageAsync`
- **估计工时**: 3 天
- **完成日期**: 2026-02-14

---

## Phase 2 — 体验提升（2-3 周）

### 2.1 ✅ 进程/系统信息专用工具（mcp-window-manager）

- **工具**: `process_list`, `process_kill`, `system_info`（含磁盘信息）
- **实现**: PowerShell + WMI/CIM
- **估计工时**: 1 天
- **完成日期**: 2026-02-14
- **备注**: 已提前到 Phase 1 完成，合并至 mcp-window-manager

### 2.2 ✅ 工具并行执行（C# 后端 ChatOrchestrator）

- **修改**: 串行 `foreach` → `Task.WhenAll` 并行执行无依赖工具
- **策略**: allSafe && !hasUiAutomation && count > 1 时并行
- **新增**: `WindowAutomationCtx` 类替代 ref 参数以支持 async
- **新增**: `ExecuteToolCallAsync`（并行安全）+ `ExecuteToolCallSequentialAsync`（串行+确认）
- **估计工时**: 1 天
- **完成日期**: 2026-02-14

### 2.3 ✅ 消息重新生成 + 代码块复制（前端 + 后端）

- **前端**: 助手消息添加 ↻ 重新生成按钮
- **前端**: `<pre>` 代码块 `.code-header` + 复制按钮 + 语言标签
- **后端**: `regenerate` 消息类型，`HandleRegenerate()` 找到最后用户消息重新处理
- **估计工时**: 1.5 天
- **完成日期**: 2026-02-14

### 2.4 ✅ 系统托盘 + 开机自启（C# 后端）

- **托盘**: `System.Windows.Forms.NotifyIcon`，蓝色 "AI" 图标，双击/右键菜单(显示窗口/退出)
- **关闭行为**: ✕ 按钮隐藏到托盘，托盘菜单"退出"才真正关闭
- **自启**: `StartWithWindows` 配置写入注册表 `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Run`
- **最小化启动**: `StartMinimized` 在 Loaded 事件中检查并隐藏
- **估计工时**: 1 天
- **完成日期**: 2026-02-14

### 2.5 ✅ MCP 自动重连 + 日志轮转（C# 后端）

- **重连**: `TryAutoReconnectAsync()` — 指数退避（2s/4s/8s）最多 3 次，仅对已激活服务
- **重连**: reader `finally` 块检测进程退出后触发，`_crashCounts` 计数，成功后重置
- **日志**: `RotateIfNeeded()` — 10MB 限制，最多保留 5 个轮转文件（.1 ~ .5）
- **估计工时**: 1 天
- **完成日期**: 2026-02-14

---

## Phase 3 — 扩展能力（3-4 周）

### 3.1 ✅ 浏览器自动化（新 MCP: mcp-browser）

- **工具**: `browser_open`, `browser_navigate`, `browser_click`, `browser_input`, `browser_screenshot`, `browser_extract`, `browser_wait`, `browser_tabs`, `browser_scroll`
- **实现**: Playwright（headless=false，Chromium），多标签管理，持久浏览器上下文
- **估计工时**: 3 天
- **完成日期**: 2026-02-15
- **备注**: Playwright Chromium 浏览器需手动安装：`cd src/mcp-browser && npm run install-browser`

### 3.2 ✅ Office 文档写入（mcp-office-automation）

- **工具**: `excel_write`（创建/追加/更新工作表）, `word_write`（从结构化内容创建 DOCX）
- **实现**: xlsx 写入（overwrite/append/update 三种模式）+ 基于 JSZip 的 OpenXML DOCX 生成
- **估计工时**: 2 天
- **完成日期**: 2026-02-15

### 3.3 ✅ 定时任务 + 音频控制（新 MCP: mcp-system-tools）

- **工具**: `schedule_task`, `schedule_list`, `audio_volume`, `tts_speak`, `media_player_control`
- **实现**: Windows Task Scheduler (schtasks.exe + Get-ScheduledTask) + Core Audio API (COM 互操作) + System.Speech.Synthesis + 媒体按键模拟
- **估计工时**: 2 天
- **完成日期**: 2026-02-15

### 3.4 ✅ 对话搜索/导出（前端）（部分完成）

- **搜索**: 历史对话标题搜索过滤
- **导出**: Markdown/JSON 格式导出（前端 Blob 下载）
- **虚拟滚动**: ⬜ 未实现（`vue-virtual-scroller` 或自实现）
- **估计工时**: 2 天
- **完成日期**: 2026-02-15（搜索 + 导出部分）

### 3.5 ✅ 多显示器完整支持（C# + MCP）

- **AppBar**: 支持选择停靠到哪个显示器（`SidebarSettings.Monitor` 配置 + `MonitorFromWindow` API）
- **Floating**: 浮动模式支持多显示器定位
- **截图/布局**: `screenshot` 和 `window_layout` 工具增加 `monitor` 参数
- **新工具**: `screen_info` — 枚举所有显示器信息（索引、分辨率、工作区、DPI、主屏标识）
- **估计工时**: 1.5 天
- **完成日期**: 2026-02-15

---

## 已知技术债（随时修复）

| 项目                 | 位置                                    | 描述                                                                               | 状态      |
| -------------------- | --------------------------------------- | ---------------------------------------------------------------------------------- | --------- |
| ~~Token 估算不准~~   | `ConversationManager.cs` / `useChat.ts` | ~~中文按 4字符/token 估算严重偏差~~ → 已改为 CJK 1.5t/字 + ASCII 4c/t              | ✅ 已修复 |
| ~~上下文裁剪不安全~~ | `ConversationManager.cs`                | ~~删除旧消息不考虑 tool 消息配对~~ → 已实现配对裁剪                                | ✅ 已修复 |
| ~~配置写入不原子~~   | `SettingsManager.cs`                    | ~~`File.WriteAllText` 写入中断会损坏文件~~ → 已改为写临时文件+原子重命名           | ✅ 已修复 |
| ~~字符串拼接性能~~   | `ChatOrchestrator.cs`                   | ~~流式处理用 `+=` 而非 `StringBuilder`~~ → 已改用 StringBuilder                    | ✅ 已修复 |
| ~~AppBar 回调冲突~~  | `AppBarManager.cs`                      | ~~固定 `WM_USER+100` 而非 `RegisterWindowMessage`~~ → 已改用 RegisterWindowMessage | ✅ 已修复 |
