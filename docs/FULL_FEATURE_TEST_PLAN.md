# AIChat 全量功能测试清单（覆盖所有功能）

> 版本：2026-02-18
> 目标：覆盖 AIChat 当前已实现的全部用户可见功能与 MCP 工具能力。
> 范围：WPF 主程序、Vue 前端、Bridge 消息、ChatOrchestrator、数据与安全能力、10 个 MCP 服务（91 工具）。

---

## 1. 测试目标与覆盖口径

- **功能覆盖**：所有已上线功能至少 1 条正向用例。
- **异常覆盖**：每个模块至少 1 条异常/降级用例。
- **安全覆盖**：风险确认、隐私模式、破坏性工具确认链路全覆盖。
- **回归覆盖**：重启应用后关键状态（配置、会话、服务状态）可恢复。

---

## 2. 执行前准备

### 2.1 环境

- Windows 10/11（建议 Win11）
- .NET 8 SDK
- Node.js 20+
- Docker Desktop（用于 SearXNG）
- 可访问的 OpenAI 兼容模型 API（含视觉模型）

### 2.2 启动步骤

1. 启动 SearXNG：
   - `cd src/searxng`
   - `docker compose up -d`
2. 检查配置：
   - `config/settings.json` 填好 AI 与 Vision Key
3. 启动应用：
   - `start-aichat.bat`

### 2.3 结果记录建议

- 每条用例记录：`通过/失败`、`截图`、`日志路径`、`失败复现步骤`。
- 日志建议关注：`src/AIChat.App/AIChat.App/bin/Debug/net8.0-windows10.0.17763.0/logs/`

---

## 3. 构建与启动基线（P0）

- [X] B-001 一键启动脚本完整执行成功（Node/npm/dotnet 检查、各模块 build、主程序启动）。
- [X] B-002 10 个 MCP 服务产物复制到运行目录成功。
- [X] B-003 ChatUI 构建产物复制到运行目录成功。
- [X] B-004 主程序可正常启动并显示聊天界面。
- [X] B-005 关闭应用后无僵尸 Node 进程残留（可接受极短暂退出延迟）。

---

## 4. 主程序 + 前端 UI 功能（P0/P1）

### 4.1 聊天主流程

- [X] UI-001 发送纯文本消息，收到流式回复。
- [X] UI-002 生成中点击取消，生成中断且 UI 状态恢复。
- [X] UI-003 新建会话成功，消息区清空。
- [X] UI-004 会话列表可显示、切换、加载。
- [X] UI-005 会话删除成功且列表即时刷新。
- [X] UI-006 历史搜索可按标题过滤。
- [X] UI-007 导出 Markdown 成功，内容结构正确。
- [X] UI-008 导出 JSON 成功，字段完整。
- [X] UI-009 助手消息“重新生成”成功，内容替换符合预期。

### 4.2 多模态与视觉预处理

- [X] UI-010 粘贴/上传图片后可发送。
- [X] UI-011 视觉预处理中显示状态（running/success）。
- [X] UI-012 视觉模型失败时降级为文本上下文（error 状态可见）。
- [X] UI-013 图片消息在消息区可正常渲染与查看。

### 4.3 设置与主题

- [X] UI-014 AI Provider 切换后配置可保存并生效。
- [X] UI-015 模型名称、API Base、API Key、Temperature 保存成功。
- [X] UI-016 `maxToolCallRounds` 修改后生效。
- [ ] UI-017 系统提示词覆盖保存成功并生效。
- [X] UI-018 Vision Provider 参数保存成功并可用于下一次视觉请求。
- [X] UI-019 主题 light/dark/system 切换生效。
- [X] UI-020 侧边栏宽度修改生效并持久化。
- [ ] UI-021 开机启动配置保存并正确写入/移除注册表。
- [ ] UI-022 启动最小化配置生效。
- [X] UI-023 SearXNG URL、自动启动 Docker 配置保存成功。

### 4.4 MCP 管理面板

- [X] UI-024 MCP 面板可显示所有服务。
- [X] UI-025 启用/禁用服务成功并即时刷新状态。
- [X] UI-026 重启服务成功（状态：Starting → Running/Idle）。
- [X] UI-027 面板可显示工具数量与工具名。

### 4.5 扩展面板

- [X] UI-028 剪贴板历史面板打开并加载分页数据。
- [X] UI-029 操作日志面板可查询与筛选。
- [X] UI-030 AI 记忆面板���加载、编辑、删除、清空。
- [X] UI-031 工作流面板可加载列表。
- [X] UI-032 背景任务徽标可实时显示任务状态。

### 4.6 托盘与窗口行为

- [X] UI-033 点击窗口关闭按钮时最小化到托盘（而非进程退出）。
- [X] UI-034 托盘双击可恢复窗口。
- [X] UI-035 托盘菜单“退出”可正常结束进程。
- [X] UI-036 AppBar/Floating 两模式切换正常。
- [ ] UI-037 多显示器下 monitor 配置生效。

---

## 5. 编排与 Bridge 协议（P0）

### 5.1 消息协议

- [X] BR-001 `send_message` 路由正确。
- [X] BR-002 `new_chat`、`get_conversations`、`load_conversation`、`delete_conversation` 正常。
- [X] BR-003 `regenerate` 正常。
- [X] BR-004 `tool_confirm_response` 正常回传。
- [X] BR-005 `get_config` / `update_config` 正常。
- [X] BR-006 `get_mcp_status` / `toggle_mcp_server` / `restart_mcp_server` 正常。
- [ ] BR-007 热键、剪贴板、记忆、日志、隐私、后台任务、工作流相关消息路由正确。
- [X] BR-008 未知消息类型不会导致应用崩溃（仅记录 warn）。

### 5.2 ChatOrchestrator 行为

- [ ] OR-001 工具调用循环可结束于自然语言回复。
- [X] OR-002 `select_tools` 两阶段激活可按需加载 MCP。
- [ ] OR-003 无依赖安全工具多调用时可并行执行。
- [X] OR-004 UI 自动化相关调用保持串行策略。
- [ ] OR-005 超过最大轮数时可安全退出并给出提示。

---

## 6. 安全、隐私、审计（P0）

- [X] SEC-001 safe 工具默认无需确认。
- [X] SEC-002 system/destructive 工具触发确认弹窗。
- [X] SEC-003 用户"拒绝"后工具不执行。
- [X] SEC-004 用户"同意"后工具执行并回填结果。
- [ ] SEC-005 确认超时（5 分钟）自动拒绝。
- [ ] SEC-006 开启隐私模式后敏感工具强制确认。
- [X] SEC-007 操作日志记录完整（时间、工具、风险级别、状态、错误）。
- [X] SEC-008 操作日志 CSV 导出成功。

---

## 7. 数据层与后台能力（P1）

### 7.1 会话与持久化

1. [X] DATA-001 会话创建/保存/重载正常。
2. [X] DATA-002 会话标题自动生成正常。
3. [X] DATA-003 会话删除后磁盘数据同步删除。

### 7.2 SQLite（剪贴板/记忆/日志）

1. [X] DATA-004 首次启动自动初始化数据库成功。
2. [X] DATA-005 剪贴板写入、分页查询、搜索、置顶、删除、清空可用。
3. [X] DATA-006 记忆增删改查、搜索、衰减逻辑可用。
4. [X] DATA-007 日志查询统计、导出、清理（vacuum）可用。

### 7.3 运行时稳健性

1. [ ] REL-001 MCP 进程异常退出后自动重连（指数退避）成功。
2. [X] REL-002 日志轮转生效（大于阈值时保留历史分片）。
3. [X] REL-003 应用重启后配置、会话、隐私状态保持一致。

---

## 8. 热键、剪贴板、工作流、后台任务（P1）

- [X] EX-001 全局热键 `Ctrl+Shift+Space` 唤起窗口。
- [ ] EX-002 翻译/解释/截图热键动作可触发对应流程。
- [X] EX-003 剪贴板监听可持续入库并在面板可见。
- [X] EX-004 工作流录制开始/停止并保存成功。
- [X] EX-005 工作流预览可见、确认执行可播放。
- [X] EX-006 工作流取消执行生效。
- [X] EX-007 工作流重命名/删除生效。
- [X] EX-008 后台任务状态事件可推送到前端徽标。

---

## 9. MCP 全量工具测试（91/91）

> 规则：每个工具至少执行 1 条**正向**用例；每个服务至少补 1 条**异常**用例（参数缺失/路径不存在/权限不足/超时）。

### 9.1 mcp-filesystem（13）

- [X] MCP-FS-001 `file_search`
- [X] MCP-FS-002 `file_read`
- [X] MCP-FS-003 `folder_list`
- [X] MCP-FS-004 `file_delete`
- [X] MCP-FS-005 `file_preview`
- [X] MCP-FS-006 `file_batch_rename`
- [X] MCP-FS-007 `file_batch_move`
- [X] MCP-FS-008 `file_compress`
- [X] MCP-FS-009 `file_extract`
- [X] MCP-FS-010 `file_compare`
- [X] MCP-FS-011 `dir_compare`
- [X] MCP-FS-012 `file_attributes`
- [X] MCP-FS-013 `smart_file_search`
- [X] MCP-FS-NEG 参数错误/路径不存在时返回 isError 且前端可见

### 9.2 mcp-file-editor（3）

- [X] MCP-FE-001 `file_write`
- [X] MCP-FE-002 `file_replace`
- [X] MCP-FE-003 `content_region_replace`
- [X] MCP-FE-NEG 目标文件只读/不存在时错误返回正确

### 9.3 mcp-powershell（3）

- [X] MCP-PS-001 `powershell_execute`
- [X] MCP-PS-002 `command_history`
- [X] MCP-PS-003 `command_templates`
- [X] MCP-PS-NEG 非法命令执行失败可控、不会阻塞主流程

### 9.4 mcp-web-search（5）

- [X] MCP-WS-001 `web_search`
- [X] MCP-WS-002 `search_history`
- [X] MCP-WS-003 `search_filtered`
- [X] MCP-WS-004 `local_search`
- [X] MCP-WS-005 `web_fetch`
- [X] MCP-WS-NEG SearXNG 不可达时错误提示明确

### 9.5 mcp-window-manager（28）

- [X] MCP-WM-001 `screen_info`
- [X] MCP-WM-002 `window_list`
- [X] MCP-WM-003 `window_focus`
- [X] MCP-WM-004 `window_topmost`
- [X] MCP-WM-005 `window_layout`
- [X] MCP-WM-006 `window_opacity`
- [X] MCP-WM-007 `screenshot`
- [X] MCP-WM-008 `notification_send`
- [X] MCP-WM-009 `ui_click`
- [X] MCP-WM-010 `ui_click_relative`
- [X] MCP-WM-011 `ui_type`
- [X] MCP-WM-012 `ui_hotkey`
- [X] MCP-WM-013 `ocr_extract`
- [X] MCP-WM-014 `ocr_find_text`
- [X] MCP-WM-015 `vision_analyze`
- [X] MCP-WM-016 `clipboard_read`
- [X] MCP-WM-017 `clipboard_write`
- [X] MCP-WM-018 `ui_scroll`
- [X] MCP-WM-019 `ui_drag`
- [X] MCP-WM-020 `ui_mouse_move`
- [X] MCP-WM-021 `ui_inspect`
- [X] MCP-WM-022 `ui_find_element`
- [X] MCP-WM-023 `ui_element_action`
- [X] MCP-WM-024 `process_list`
- [X] MCP-WM-025 `process_kill`
- [X] MCP-WM-026 `system_info`
- [X] MCP-WM-027 `screen_understand`
- [X] MCP-WM-028 `ui_element_at`
- [X] MCP-WM-NEG 前台窗口变化/权限不足时失败可控

### 9.6 mcp-dev-tools（11）

- [X] MCP-DT-001 `code_run`
- [X] MCP-DT-002 `git_status`
- [X] MCP-DT-003 `git_log`
- [X] MCP-DT-004 `git_diff`
- [X] MCP-DT-005 `git_commit`
- [X] MCP-DT-006 `git_branch`
- [X] MCP-DT-007 `env_list`
- [X] MCP-DT-008 `env_get`
- [X] MCP-DT-009 `env_set`
- [X] MCP-DT-010 `path_cleanup`
- [X] MCP-DT-011 `api_test`
- [X] MCP-DT-NEG 非 git 目录执行 git 工具时错误可解释

### 9.7 mcp-office-automation（10）

- [X] MCP-OA-001 `pdf_extract`
- [X] MCP-OA-002 `pdf_merge`
- [X] MCP-OA-003 `pdf_split`
- [X] MCP-OA-004 `excel_read`
- [X] MCP-OA-005 `excel_filter`
- [X] MCP-OA-006 `ppt_extract`
- [X] MCP-OA-007 `word_extract`
- [X] MCP-OA-008 `document_convert`
- [X] MCP-OA-009 `excel_write`
- [X] MCP-OA-010 `word_write`
- [X] MCP-OA-NEG 输入文档损坏时错误处理正确

### 9.8 mcp-browser（9）

- [X] MCP-BR-001 `browser_open`
- [X] MCP-BR-002 `browser_navigate`
- [X] MCP-BR-003 `browser_click`
- [X] MCP-BR-004 `browser_input`
- [X] MCP-BR-005 `browser_screenshot`
- [X] MCP-BR-006 `browser_extract`
- [X] MCP-BR-007 `browser_wait`
- [X] MCP-BR-008 `browser_tabs`
- [X] MCP-BR-009 `browser_scroll`
- [X] MCP-BR-NEG 未安装浏览器二进制时提示可定位

### 9.9 mcp-system-tools（5）

- [X] MCP-ST-001 schedule_task
- [X] MCP-ST-002 schedule_list
- [X] MCP-ST-003 audio_volume
- [X] MCP-ST-004 tts_speak
- [X] MCP-ST-005 media_player_control
- [X] MCP-ST-NEG 非法参数（音量越界/任务名非法）处理正确

### 9.10 mcp-diagnostics（4）

- [X] MCP-DG-001 `diagnose_lookup`
- [X] MCP-DG-002 `diagnose_check`
- [X] MCP-DG-003 `diagnose_fix`
- [X] MCP-DG-004 `eventlog_query`
- [X] MCP-DG-NEG 不存在诊断项时返回可读错误

---

## 10. 回归与发布门禁（建议）

### 10.1 P0 门禁（必须通过）

- [X] 构建与启动基线全通过
- [X] 主聊天流程全通过（发送/流式/取消/新会话/导出）
- [ ] 安全确认 + 隐私模式全通过
- [X] 10 个 MCP 服务均可调用（每服务至少 1 正向）

### 10.2 P1 门禁（版本前建议通过）

- [X] 91 工具全部跑通正向
- [X] 每服务至少 1 条异常用例通过
- [ ] 多显示器、托盘、开机启动、工作流能力通过
- [ ] 重启回归通过

### 10.3 缺陷分级建议

- **S0**：崩溃、数据损坏、安全绕过
- **S1**：主流程阻塞、核心功能不可用
- **S2**：功能可绕过但体验差
- **S3**：文案、样式、轻微交互问题

---

## 11. 推荐执行节奏（1 人）

- Day 1：P0（第 3~6 节）
- Day 2：MCP 全量（第 9 节前 5 个服务）
- Day 3：MCP 全量（后 5 个服务）+ 回归（第 10 节）

> 如果你希望，我可以下一步把这份清单再拆成：
>
> 1. 手工测试版（带具体输入样例）
> 2. 自动化回归版（按命令行可执行脚本组织）
