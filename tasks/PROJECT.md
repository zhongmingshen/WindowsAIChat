# AIChat 项目架构与介绍

> 本文档为任务执行 AI 提供项目全貌，确保每个 AI Agent 在接手任务前理解系统架构和代码组织方式。

---

## 一、项目定位

AIChat 是一款 **Windows 桌面智能助手**，通过 WPF + WebView2 承载 Vue 3 前端，后端编排多个 MCP (Model Context Protocol) 工具服务器，结合大语言模型实现自然语言驱动的桌面自动化。

**核心理念**：用户用自然语言描述需求 → AI 理解并选择工具 → MCP 服务器执行操作 → 结果返回给用户。

---

## 二、技术栈

| 层级           | 技术                      | 说明                                              |
| -------------- | ------------------------- | ------------------------------------------------- |
| **桌面壳**     | C# / WPF / .NET 8         | 主窗口、AppBar 停靠、系统托盘、全局热键（计划中） |
| **浏览器内核** | WebView2 1.0.2903.40      | 承载前端 UI                                       |
| **前端**       | Vue 3 + TypeScript + Vite | 聊天界面、设置面板、MCP 管理面板                  |
| **AI 接口**    | OpenAI SDK 2.2.0-beta.4   | 兼容 OpenAI / DeepSeek / GLM / DashScope 等       |
| **MCP 服务器** | Node.js + TypeScript      | 9 个独立进程，stdio JSON-RPC 2.0 通信             |
| **搜索引擎**   | SearXNG (Docker)          | 本地部署的元搜索引擎                              |

---

## 三、目录结构

```
AIChat/
├── config/                          # 配置文件
│   ├── settings.json                # 应用设置（AI provider、侧边栏、SearXNG）
│   └── mcp-servers.json             # MCP 服务器注册表
├── docs/                            # 原始文档（Agent.md / ROADMAP.md 等）
├── tasks/                           # ★ 任务管理（本文件夹）
│   ├── PROJECT.md                   # 本文件 - 项目架构
│   ├── CONTRIBUTING.md              # AI 协作规范
│   ├── pending/                     # 待完成任务（按优先级分文件夹）
│   └── completed/                   # 已完成任务
├── src/
│   ├── AIChat.App/AIChat.App/       # C# WPF 后端
│   │   ├── MainWindow.xaml.cs       # 主窗口（1255行），Bridge 消息路由
│   │   ├── App.xaml.cs              # 应用入口，全局异常捕获
│   │   ├── AppBar/
│   │   │   ├── AppBarManager.cs     # Win32 AppBar 右侧停靠
│   │   │   └── FloatingManager.cs   # 浮动模式
│   │   ├── Bridge/
│   │   │   └── WebViewBridge.cs     # C# ↔ JS 双向通信（JSON 消息协议）
│   │   ├── Models/
│   │   │   ├── AppSettings.cs       # 配置模型（Provider / Sidebar / SearXNG / Vision）
│   │   │   ├── ChatMessage.cs       # 消息实体（含多模态、工具调用、推理内容）
│   │   │   └── McpModels.cs         # MCP 服务配置 / 工具定义 / 状态枚举
│   │   └── Services/
│   │       ├── ChatOrchestrator.cs  # ★ 核心编排器（1181行）：两阶段工具调用、并行执行、安全确认
│   │       ├── AIProvider/          # AI 提供商抽象层（SSE 流式、工具调用）
│   │       ├── McpManagerService.cs # MCP 生命周期管理（懒加载、自动重连、JSON-RPC）
│   │       ├── ConversationManager.cs # 对话持久化（JSON 文件 → %APPDATA%\AIChat\conversations\）
│   │       ├── SettingsManager.cs   # 配置管理（原子写入、MCP 自动发现）
│   │       ├── SystemPrompt.cs      # 系统提示词构建
│   │       └── LocalLogger.cs       # 异步日志（队列刷写、10MB 轮转）
│   ├── AIChat.ChatUI/              # Vue 3 前端
│   │   └── src/
│   │       ├── components/
│   │       │   ├── ChatView.vue     # 主视图容器
│   │       │   ├── ChatInput.vue    # 输入框（多行 + 图片粘贴/上传）
│   │       │   ├── MessageList.vue  # 消息列表
│   │       │   ├── MessageBubble.vue # 消息气泡（Markdown + 代码高亮 + 重新生成）
│   │       │   ├── ToolCallCard.vue # 工具调用卡片（折叠/展开）
│   │       │   ├── ToolConfirmDialog.vue # 风险确认对话框
│   │       │   ├── SettingsPanel.vue # 设置面板
│   │       │   └── McpPanel.vue     # MCP 管理面板
│   │       ├── composables/
│   │       │   ├── useBridge.ts     # WebView2 双向通信桥
│   │       │   └── useChat.ts       # 聊天状态管理（770行）
│   │       ├── types/index.ts       # TypeScript 类型定义
│   │       └── config/model-presets.json # 模型预设
│   ├── mcp-filesystem/             # 文件系统操作（12 工具）
│   ├── mcp-file-editor/            # 文件编辑（3 工具）
│   ├── mcp-powershell/             # PowerShell 执行（3 工具）
│   ├── mcp-web-search/             # 网络搜索（5 工具）
│   ├── mcp-window-manager/         # 窗口/UI/截图/进程（26 工具，3156行）
│   ├── mcp-dev-tools/              # 开发工具 Git/环境变量/API测试（11 工具）
│   ├── mcp-office-automation/      # Office 文档处理（10 工具）
│   ├── mcp-browser/                # 浏览器自动化 Playwright（9 工具）
│   ├── mcp-system-tools/           # 系统工具 定时任务/音频/TTS（5 工具）
│   └── searxng/                    # SearXNG Docker 配置
└── start-aichat.bat                # 一键构建启动脚本
```

---

## 四、核心数据流

```
用户输入
  │
  ▼
Vue ChatInput ──sendMessage()──→ useBridge.ts ──window.chrome.webview──→ WebViewBridge.cs
  │                                                                         │
  │                                                                         ▼
  │                                                                   MainWindow
  │                                                                   Bridge_MessageReceived()
  │                                                                         │
  │                                                                         ▼
  │                                                              ChatOrchestrator
  │                                                              ProcessUserMessageAsync()
  │                                                                    │
  │                                                         ┌─────────┼─────────┐
  │                                                         ▼         ▼         ▼
  │                                                    构建系统提示词  注入MCP摘要  构建消息历史
  │                                                         │
  │                                                         ▼
  │                                                    AI Provider
  │                                                    StreamChatAsync()
  │                                                         │
  │                                                         ▼
  │                                                  ┌── AI 返回纯文本 ──→ 流式推送前端
  │                                                  │
  │                                                  └── AI 返回 tool_call
  │                                                         │
  │                                                         ▼
  │                                                    select_tools 元工具
  │                                                    → 按需启动 MCP 进程
  │                                                    → 注入完整 schema
  │                                                    → AI 继续调用实际工具
  │                                                         │
  │                                                  ┌──────┴──────┐
  │                                                  ▼             ▼
  │                                             safe 工具      destructive/system 工具
  │                                             直接并行执行    → 前端确认对话框
  │                                                  │             │
  │                                                  ▼             ▼
  │                                             MCP Server    用户确认/拒绝
  │                                             JSON-RPC 2.0      │
  │                                             stdio 通信        ▼
  │                                                  │        MCP Server 执行
  │                                                  ▼
  │                                             工具结果追加到消息历史
  │                                             → 循环直到 AI 返回纯文本
  │
  ◄─────────────── 流式推送渲染 ◄──── WebViewBridge.SendStreamChunk()
```

---

## 五、Bridge 消息协议

C# ↔ JS 通过 WebView2 交换 JSON 消息，格式：`{ "type": "xxx", "payload": {...} }`

### 已有消息类型

| 类型                                        | 方向  | 说明                               |
| ------------------------------------------- | ----- | ---------------------------------- |
| `send_message`                              | JS→C# | 用户发送消息（含可选 images 数组） |
| `regenerate`                                | JS→C# | 重新生成最后回复                   |
| `stream_chunk`                              | C#→JS | 流式文本块                         |
| `stream_end`                                | C#→JS | 流式结束                           |
| `tool_call`                                 | C#→JS | 工具调用通知（名称、参数、状态）   |
| `tool_confirm`                              | C#→JS | 需要用户确认的工具调用             |
| `tool_confirm_response`                     | JS→C# | 用户确认/拒绝                      |
| `error`                                     | C#→JS | 错误消息                           |
| `get_settings` / `save_settings`            | 双向  | 配置读写                           |
| `get_mcp_status` / `mcp_status`             | 双向  | MCP 状态查询/推送                  |
| `toggle_mcp` / `restart_mcp`                | JS→C# | MCP 启停/重启                      |
| `load_conversation` / `delete_conversation` | JS→C# | 对话管理                           |
| `conversations_list`                        | C#→JS | 对话列表推送                       |

### 新增消息类型（任务中将添加）

> 各任务文件中会标注需要新增的消息类型，确保不与现有类型冲突。

---

## 六、配置结构

### settings.json

```jsonc
{
  "ai": {
    "providers": [
      {
        "name": "",
        "baseUrl": "",
        "apiKey": "",
        "model": "",
        "isDefault": true,
      },
    ],
    "maxToolCallRounds": 40,
    "systemPromptOverride": null,
    "vision": {
      "providerName": "",
      "apiBase": "",
      "apiKey": "",
      "model": "",
      "apiPath": "",
    },
  },
  "sidebar": {
    "width": 400,
    "mode": "appbar", // "appbar" | "floating"
    "monitor": -1, // -1=主屏
    "theme": "light", // "light" | "dark" | "system"
    "startWithWindows": false,
    "startMinimized": false,
  },
  "searxng": {
    "url": "http://localhost:10280",
    "autoStartDocker": true,
  },
}
```

### mcp-servers.json

```jsonc
{
  "mcpServers": {
    "<name>": {
      "description": "...",
      "command": "node",
      "args": ["src/<name>/dist/index.mjs"],
      "env": {},
      "enabled": true,
      "autoStart": false, // AI 按需激活（select_tools 元工具）
    },
  },
}
```

---

## 七、NuGet / NPM 依赖

### C# (AIChat.App.csproj)

- `Microsoft.Web.WebView2` 1.0.2903.40
- `OpenAI` 2.2.0-beta.4
- _(计划新增)_ `Microsoft.Data.Sqlite` — 本地数据库
- _(计划新增)_ `Microsoft.Toolkit.Uwp.Notifications` — Toast 通知

### MCP 服务器 (各自 package.json)

- `@modelcontextprotocol/sdk` — MCP 协议 SDK
- `playwright` (mcp-browser) — 浏览器自动化
- `jszip` (mcp-office-automation) — DOCX 生成
- `xlsx` (mcp-office-automation) — Excel 读写
- 各 MCP 均使用 TypeScript + esbuild 构建

---

## 八、构建与运行

```batch
# 一键构建所有组件并启动
start-aichat.bat

# 单独构建前端
cd src/AIChat.ChatUI && npm run build

# 单独构建 MCP
cd src/mcp-<name> && npm run build

# C# 构建
dotnet build src/AIChat.App/AIChat.App/AIChat.App.csproj
```

---

## 九、已知技术债

1. `mcp-window-manager/src/index.ts` 单文件 3156 行，应按功能拆分
2. 虚拟滚动未实现，大量消息时可能卡顿
3. OpenAI SDK 使用 beta 版本，有 API 变更风险
4. PPT 自动分页逻辑紧耦合在 ChatOrchestrator
5. Office 路由守卫基于关键字硬编码匹配
6. Vision 配置通过 env 变量注入 MCP 进程而非工具参数
