# AIChat — Windows AI 聊天侧边栏应用 实施计划

> **TL;DR**：构建 Windows 右侧停靠的 AI 聊天侧边栏。WPF + WebView2 (.NET 8) 主程序负责 AppBar 停靠与 MCP 编排；Vue 3 聊天界面嵌入 WebView2，遵循 Claude Code frontend-design 规范（Swiss 原型 + 三层 Token）；4 个独立 Node.js MCP Server（文件系统、文件编辑、PowerShell、Web搜索）通过 stdio 通信；AI 默认 DeepSeek，可切换 OpenAI 等兼容平台；Web 搜索基于 Docker 自部署 SearXNG。

---

## 一、项目结构

```text
d:\Projects\AIChat\
├── AIChat.sln                              # .NET 解决方案
├── PLAN.md                                 # 本文档
├── README.md
│
├── src/
│   ├── AIChat.App/                         # WPF 主程序 (C# .NET 8)
│   │   ├── AIChat.App.csproj
│   │   ├── App.xaml / App.xaml.cs
│   │   ├── MainWindow.xaml / .cs
│   │   ├── AppBar/
│   │   │   ├── AppBarManager.cs            # Win32 AppBar 停靠
│   │   │   └── FloatingManager.cs          # 浮动置顶模式
│   │   ├── Bridge/
│   │   │   └── WebViewBridge.cs            # WebView2 ↔ C# 通信
│   │   ├── Services/
│   │   │   ├── AIProvider/
│   │   │   │   ├── IAIProvider.cs
│   │   │   │   └── OpenAICompatibleProvider.cs
│   │   │   ├── McpManagerService.cs        # MCP 生命周期管理 + 两阶段激活
│   │   │   ├── ChatOrchestrator.cs         # 聊天+工具调用循环
│   │   │   ├── ConversationManager.cs      # 对话历史管理
│   │   │   └── SystemPrompt.cs             # 系统提示词
│   │   ├── Models/
│   │   │   ├── ChatMessage.cs
│   │   │   ├── ToolCall.cs
│   │   │   └── AppSettings.cs
│   │   └── wwwroot/                        # Vue 构建产物（git ignored）
│   │
│   ├── AIChat.ChatUI/                      # Vue 3 前端 (Vite)
│   │   ├── package.json
│   │   ├── vite.config.ts
│   │   ├── tsconfig.json
│   │   ├── index.html
│   │   ├── src/
│   │   │   ├── App.vue
│   │   │   ├── main.ts
│   │   │   ├── assets/
│   │   │   │   ├── tokens.css              # 三层 Design Token
│   │   │   │   └── global.css
│   │   │   ├── components/
│   │   │   │   ├── ChatView.vue            # 主视图
│   │   │   │   ├── MessageList.vue
│   │   │   │   ├── MessageBubble.vue
│   │   │   │   ├── ToolCallCard.vue        # 工具调用折叠卡片
│   │   │   │   ├── ChatInput.vue
│   │   │   │   └── SettingsPanel.vue
│   │   │   ├── composables/
│   │   │   │   ├── useBridge.ts            # WebView2 通信
│   │   │   │   └── useChat.ts              # 聊天状态管理
│   │   │   └── types/
│   │   │       └── index.ts
│   │   └── public/
│   │
│   ├── mcp-servers/                        # 4 个独立 Node.js MCP Server
│   │   ├── mcp-filesystem/
│   │   │   ├── package.json
│   │   │   ├── tsconfig.json
│   │   │   └── src/index.ts
│   │   ├── mcp-file-editor/
│   │   │   ├── package.json
│   │   │   ├── tsconfig.json
│   │   │   └── src/index.ts
│   │   ├── mcp-powershell/
│   │   │   ├── package.json
│   │   │   ├── tsconfig.json
│   │   │   └── src/index.ts
│   │   └── mcp-web-search/
│   │       ├── package.json
│   │       ├── tsconfig.json
│   │       └── src/index.ts
│   │
│   └── docker/
│       └── searxng/
│           ├── docker-compose.yml
│           └── settings.yml
│
└── config/
    ├── settings.json                       # AI 提供商 + 侧边栏配置
    └── mcp-servers.json                    # MCP Server 注册表
```

---

## 二、UI 设计规范（基于 Claude Code frontend-design）

### 2.1 美学原型：Swiss

选用 **Swiss（瑞士风格）** 原型作为基底——网格精度、系统化间距、几何无衬线字体。这最适合 **工具类/SaaS/仪表板** 应用场景。

**Design DNA Profile**：

| 维度     | 选择     | 说明                 |
| -------- | -------- | -------------------- |
| RHYTHM   | steady   | 均匀一致的节奏感     |
| EDGE     | sharp    | 锐利边缘，精确感     |
| MOTION   | subtle   | 微妙动效，不喧宾夺主 |
| DENSITY  | balanced | 信息密度适中         |
| CONTRAST | high     | 高对比度，可读性优先 |
| TEXTURE  | flat     | 扁平化，干净利落     |

### 2.2 三层 Token 系统

#### Layer 1：Option Tokens（原始值）

**颜色**：

```css
:root {
  /* Neutrals (Slate) */
  --color-slate-50: #f8fafc;
  --color-slate-100: #f1f5f9;
  --color-slate-200: #e2e8f0;
  --color-slate-300: #cbd5e1;
  --color-slate-400: #94a3b8;
  --color-slate-500: #64748b;
  --color-slate-600: #475569;
  --color-slate-700: #334155;
  --color-slate-800: #1e293b;
  --color-slate-900: #0f172a;
  --color-slate-950: #020617;

  /* Accent — Sky (主色调) */
  --color-sky-400: #38bdf8;
  --color-sky-500: #0ea5e9;
  --color-sky-600: #0284c7;
  --color-sky-700: #0369a1;
  --color-sky-800: #075985;

  /* Feedback */
  --color-emerald-500: #10b981;
  --color-emerald-50: #ecfdf5;
  --color-amber-500: #f59e0b;
  --color-amber-50: #fffbeb;
  --color-red-500: #ef4444;
  --color-red-50: #fef2f2;

  --color-white: #ffffff;
  --color-black: #000000;
}
```

**间距**（4px 基准）：

```css
:root {
  --space-0: 0;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-8: 32px;
  --space-10: 40px;
  --space-12: 48px;
  --space-16: 64px;
}
```

**排版**：

```css
:root {
  --font-family-display: "DM Sans", sans-serif; /* 标题 */
  --font-family-body: "DM Sans", sans-serif; /* 正文 */
  --font-family-mono: "JetBrains Mono", monospace; /* 代码 */

  --font-size-xs: 0.75rem;
  --font-size-sm: 0.875rem;
  --font-size-base: 1rem;
  --font-size-lg: 1.125rem;
  --font-size-xl: 1.25rem;
  --font-size-2xl: 1.5rem;
  --font-size-3xl: 1.875rem;

  --font-weight-normal: 400;
  --font-weight-medium: 500;
  --font-weight-semibold: 600;
  --font-weight-bold: 700;

  --line-height-tight: 1.25;
  --line-height-normal: 1.5;
  --line-height-relaxed: 1.625;

  --letter-spacing-tight: -0.025em;
  --letter-spacing-wide: 0.025em;
}
```

**圆角、阴影、动画**：

```css
:root {
  --radius-sm: 2px;
  --radius-md: 4px;
  --radius-lg: 8px;
  --radius-xl: 12px;
  --radius-2xl: 16px;
  --radius-full: 9999px;

  --shadow-sm: 0 1px 2px 0 rgb(0 0 0 / 0.05);
  --shadow-md: 0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1);
  --shadow-lg:
    0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1);
  --shadow-inner: inset 0 2px 4px 0 rgb(0 0 0 / 0.05);

  --duration-instant: 100ms;
  --duration-fast: 200ms;
  --duration-normal: 300ms;
  --duration-slow: 500ms;

  --ease-out: cubic-bezier(0, 0, 0.2, 1);
  --ease-in-out: cubic-bezier(0.4, 0, 0.2, 1);
  --ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
}
```

#### Layer 2：Decision Tokens（语义化）

```css
/* ===== Light Theme ===== */
:root {
  /* 表面色 */
  --surface-primary: var(--color-slate-50);
  --surface-secondary: var(--color-white);
  --surface-elevated: var(--color-white);
  --surface-inverse: var(--color-slate-900);

  /* 文本色 */
  --text-primary: var(--color-slate-900);
  --text-secondary: var(--color-slate-600);
  --text-tertiary: var(--color-slate-500);
  --text-muted: var(--color-slate-400);
  --text-inverse: var(--color-white);
  --text-link: var(--color-sky-600);

  /* 交互色 */
  --interactive-primary: var(--color-sky-600);
  --interactive-primary-hover: var(--color-sky-700);
  --interactive-primary-active: var(--color-sky-800);

  /* 边框色 */
  --border-primary: var(--color-slate-200);
  --border-secondary: var(--color-slate-100);
  --border-focus: var(--color-sky-500);
  --border-error: var(--color-red-500);

  /* 反馈色 */
  --success-bg: var(--color-emerald-50);
  --success-text: #065f46;
  --warning-bg: var(--color-amber-50);
  --warning-text: #92400e;
  --error-bg: var(--color-red-50);
  --error-text: #991b1b;
}

/* ===== Dark Theme ===== */
[data-theme="dark"] {
  --surface-primary: var(--color-slate-950);
  --surface-secondary: var(--color-slate-900);
  --surface-elevated: var(--color-slate-800);
  --surface-inverse: var(--color-slate-50);

  --text-primary: var(--color-slate-50);
  --text-secondary: var(--color-slate-300);
  --text-tertiary: var(--color-slate-400);
  --text-muted: var(--color-slate-500);
  --text-inverse: var(--color-slate-900);
  --text-link: var(--color-sky-400);

  --interactive-primary: var(--color-sky-500);
  --interactive-primary-hover: var(--color-sky-400);
  --interactive-primary-active: var(--color-sky-600);

  --border-primary: var(--color-slate-700);
  --border-secondary: var(--color-slate-800);

  --shadow-md: 0 4px 6px -1px rgb(0 0 0 / 0.3), 0 2px 4px -2px rgb(0 0 0 / 0.3);
}
```

#### Layer 3：Component Tokens

```css
:root {
  /* Button */
  --btn-primary-bg: var(--interactive-primary);
  --btn-primary-text: var(--text-inverse);
  --btn-primary-hover-bg: var(--interactive-primary-hover);
  --btn-radius: var(--radius-lg);
  --btn-padding-x: var(--space-4);
  --btn-padding-y: var(--space-2);
  --btn-font-weight: var(--font-weight-medium);

  /* Input */
  --input-bg: var(--surface-secondary);
  --input-border: var(--border-primary);
  --input-border-focus: var(--border-focus);
  --input-radius: var(--radius-lg);
  --input-padding-x: var(--space-3);
  --input-padding-y: var(--space-2);
  --input-font-size: var(--font-size-sm);

  /* Message Bubble — User */
  --msg-user-bg: var(--interactive-primary);
  --msg-user-text: var(--text-inverse);
  --msg-user-radius: var(--radius-xl) var(--radius-xl) var(--radius-sm)
    var(--radius-xl);

  /* Message Bubble — AI */
  --msg-ai-bg: var(--surface-elevated);
  --msg-ai-text: var(--text-primary);
  --msg-ai-border: var(--border-secondary);
  --msg-ai-radius: var(--radius-xl) var(--radius-xl) var(--radius-xl)
    var(--radius-sm);

  /* Tool Call Card */
  --tool-card-bg: var(--surface-primary);
  --tool-card-border: var(--border-primary);
  --tool-card-radius: var(--radius-lg);
  --tool-card-padding: var(--space-3);

  /* Scrollbar */
  --scrollbar-width: 4px;
  --scrollbar-thumb: var(--color-slate-300);
  --scrollbar-track: transparent;
}
```

### 2.3 配色规则 — 60-30-10

| 比例 | 用途        | Light 值           | Dark 值             |
| ---- | ----------- | ------------------ | ------------------- |
| 60%  | 主表面      | `--color-slate-50` | `--color-slate-950` |
| 30%  | 次表面/卡片 | `--color-white`    | `--color-slate-900` |
| 10%  | 强调/CTA    | `--color-sky-600`  | `--color-sky-500`   |

### 2.4 交互状态

每个可交互元素定义 5 种状态：

| 状态             | 视觉变化                                                           |
| ---------------- | ------------------------------------------------------------------ |
| `default`        | 基础样式                                                           |
| `:hover`         | 背景/边框微变 + `transition: var(--duration-fast) var(--ease-out)` |
| `:focus-visible` | `outline: 2px solid var(--border-focus); outline-offset: 2px`      |
| `:active`        | 缩放 `scale(0.98)` + 更深色                                        |
| `:disabled`      | `opacity: 0.5; cursor: not-allowed`                                |

### 2.5 动效规范

| 场景                | 时长                           | 缓动            |
| ------------------- | ------------------------------ | --------------- |
| 按钮悬停/聚焦       | `--duration-fast` (200ms)      | `--ease-out`    |
| 面板展开/折叠       | `--duration-normal` (300ms)    | `--ease-in-out` |
| 消息出现（stagger） | `--duration-normal` (300ms)    | `--ease-spring` |
| 工具调用卡片展开    | `--duration-fast` (200ms)      | `--ease-out`    |
| 加载骨架屏脉冲      | `--duration-slow` (500ms) 循环 | `ease-in-out`   |

### 2.6 组件布局细节

**整体布局**（400px 宽侧边栏，从上到下）：

```text
┌─────────────────────────────────┐  ← WPF 标题栏 (36px)
│ ☰  AIChat          ⚙  □  ✕    │     拖拽区域 + 操作按钮
├─────────────────────────────────┤
│                                 │  ← MessageList 区域
│  ┌─ AI ─────────────────────┐  │     占满剩余空间，可滚动
│  │ 你好！有什么需要帮助的？    │  │
│  └──────────────────────────┘  │
│                                 │
│         ┌── User ──────────┐   │
│         │ 帮我查一下桌面文件 │   │
│         └──────────────────┘   │
│                                 │
│  ┌─ AI ─────────────────────┐  │
│  │ ▼ 🔧 file_search         │  │  ← ToolCallCard (可折叠)
│  │   path: Desktop           │  │
│  │   status: ✓ 完成           │  │
│  │                           │  │
│  │ 我在桌面找到了以下文件：    │  │
│  │ - report.docx             │  │
│  │ - notes.txt               │  │
│  └──────────────────────────┘  │
│                                 │
├─────────────────────────────────┤
│ ┌───────────────────────┐ ┌──┐ │  ← ChatInput 区域
│ │ 输入消息...             │ │➤│ │     多行输入 + 发送按钮
│ └───────────────────────┘ └──┘ │     Shift+Enter 换行
└─────────────────────────────────┘     Enter 发送
```

**消息气泡**：

- **用户消息**：右对齐，使用 `--msg-user-bg` (sky-600)，白色文字，左下圆角小
- **AI 消息**：左对齐，使用 `--msg-ai-bg` (white/slate-800)，正常文字色，右下圆角小
- AI 消息内支持 Markdown 渲染（`marked` 库）+ 代码语法高亮（`highlight.js`，基色跟随主题）
- 消息间距 `--space-3` (12px)

**工具调用卡片**（ToolCallCard）：

- 嵌入在 AI 消息内部
- 默认折叠，仅显示工具图标 + 名称 + 状态（调用中 ⏳ / 成功 ✓ / 失败 ✕）
- 展开后显示参数（JSON）和返回结果（折叠过长内容）
- 背景 `--tool-card-bg`，1px `--tool-card-border` 边框

**输入区域**：

- 固定在底部，`--space-3` 内边距
- 多行 textarea，最大高度 120px，超出滚动
- 发送按钮圆形，`--interactive-primary` 背景，内含箭头图标

---

## 三、技术方案详解

### 3.1 WPF 主程序 (AIChat.App)

**NuGet 依赖**：

| 包                       | 用途                            |
| ------------------------ | ------------------------------- |
| `Microsoft.Web.WebView2` | 嵌入 WebView2 渲染聊天 UI       |
| `OpenAI` (.NET SDK)      | 调用 DeepSeek/OpenAI 等兼容 API |
| `System.Text.Json`       | JSON 序列化                     |

#### 3.1.1 AppBar 停靠 — `AppBar/AppBarManager.cs`

- 通过 P/Invoke 调用 `shell32.dll!SHAppBarMessage`
- 注册为 `ABE_RIGHT`（右侧），宽度 400px
- **注册流程**：`ABM_NEW` → `ABM_QUERYPOS` → `ABM_SETPOS` → 定位窗口
- **事件处理**：`ABN_POSCHANGED` 重算位置、`ABN_FULLSCREENAPP` 处理 Z 序
- **注销**：窗口关闭前调用 `ABM_REMOVE`
- 窗口属性：`WindowStyle=None`, `ResizeMode=NoResize`, `ShowInTaskbar=False`, `Topmost=True`
- DPI 感知：使用物理像素计算 `RECT`

#### 3.1.2 浮动置顶 — `AppBar/FloatingManager.cs`

- 不调用 AppBar API
- 仅设置 `Topmost=True`，定位到屏幕最右 400px
- 不预留工作区空间，悬浮覆盖

#### 3.1.3 模式切换

- 设置中切换：先调用当前模式的卸载（如 `ABM_REMOVE`），再激活新模式
- 持久化到 `settings.json` 的 `sidebar.mode` 字段

#### 3.1.4 WebView2 通信桥 — `Bridge/WebViewBridge.cs`

**统一消息协议**（JSON）：

```json
// C# → JS（后端推送）
{ "type": "chat_chunk",   "payload": { "content": "...", "done": false } }
{ "type": "tool_start",   "payload": { "id": "xxx", "name": "file_search", "args": {} } }
{ "type": "tool_result",  "payload": { "id": "xxx", "result": "...", "isError": false } }
{ "type": "chat_done",    "payload": { "messageId": "..." } }
{ "type": "config_update", "payload": { "theme": "dark" } }

// JS → C#（前端发送）
{ "type": "send_message", "payload": { "content": "用户消息" } }
{ "type": "new_chat",     "payload": {} }
{ "type": "update_config", "payload": { "ai": {}, "sidebar": {} } }
{ "type": "cancel",       "payload": {} }
```

- **C# 端**：`CoreWebView2.PostWebMessageAsJson()` 推送，`CoreWebView2.WebMessageReceived` 接收
- **JS 端**：`window.chrome.webview.postMessage()` 发送，`window.chrome.webview.addEventListener('message')` 监听

#### 3.1.5 AI Provider — `Services/AIProvider/`

- `IAIProvider` 接口：
  - `StreamChatAsync(messages, tools, cancellationToken)` → `IAsyncEnumerable<ChatChunk>`
  - `ListModelsAsync()` → 获取可用模型列表
- `OpenAICompatibleProvider`：通用实现
  - 使用 `OpenAI` .NET SDK，仅需切换 `Endpoint` + `ApiKey`
  - 默认 DeepSeek：`baseUrl: "https://api.deepseek.com"`, `model: "deepseek-chat"`
  - 支持流式 SSE 输出

#### 3.1.6 MCP Manager Service — `Services/McpManagerService.cs`

- 读取 `config/mcp-servers.json`，注册所有 Server 配置
- 默认懒加载：仅在 AI 调用 `select_tools` 后按需启动对应服务
- 通过 stdin/stdout JSON-RPC 2.0 通信
- 生命周期：
  1. 按需启动进程 + 发送 `initialize` 请求
  2. 接收 `initialize` 响应（确认能力）
  3. 发送 `notifications/initialized`
  4. 调用 `tools/list` 获取工具定义
  5. 按需调用 `tools/call`
  6. 停止时终止进程并清理连接状态
- 统一管理：启用/禁用、重启、状态查询、前端管理面板数据聚合

#### 3.1.7 聊天编排器 — `Services/ChatOrchestrator.cs`

**工具调用循环**：

```text
1. 用户消息 → 先附带 `select_tools` 元工具 + MCP 服务摘要（无完整 schema）
2. LLM 如需工具，先调用 `select_tools(servers: [...])` 激活服务
3. 编排器注入已激活服务的完整工具定义（含参数 schema）
4. LLM 再发起实际 tool calls，逐个路由到对应 MCP Server 执行
5. 收集工具结果，以 role:"tool" + tool_call_id 追加到消息历史并继续循环
6. 若为纯文本回复则流式推送前端并结束
7. 最大循环 20 次防止无限工具调用
```

#### 3.1.8 系统提示词 — `Services/SystemPrompt.cs`

```text
你是一个 Windows 桌面 AI 助手，运行在用户电脑的侧边栏中。
你可以通过 MCP 工具服务帮助用户完成任务。
工作流程：
1) 先分析是否需要工具
2) 需要时先调用 select_tools 激活服务
3) 激活后再调用具体工具
4) 先执行再回答，最后基于工具结果给出简洁结论
5) 执行危险操作（删除文件、修改系统配置）前先征求确认
```

### 3.2 Vue 3 前端 (AIChat.ChatUI)

**npm 依赖**：

| 包             | 用途            |
| -------------- | --------------- |
| `vue` (3.x)    | UI 框架         |
| `vite`         | 构建工具        |
| `typescript`   | 类型安全        |
| `marked`       | Markdown → HTML |
| `highlight.js` | 代码语法高亮    |
| `dompurify`    | XSS 防护        |

**核心组件**：

| 组件                | 职责                                            |
| ------------------- | ----------------------------------------------- |
| `ChatView.vue`      | 主容器，组合消息区、输入区、设置面板与 MCP 面板 |
| `MessageList.vue`   | 消息列表渲染与滚动管理                          |
| `MessageBubble.vue` | 单条消息渲染（支持 Markdown）                   |
| `ToolCallCard.vue`  | 工具调用状态展示                                |
| `SettingsPanel.vue` | 应用设置面板                                    |
| `McpPanel.vue`      | MCP 服务管理（状态/启停/重启）                  |

### 3.3 MCP Server — 文件系统 (mcp-filesystem)

**npm 依赖**：`@modelcontextprotocol/sdk`, `glob`, `trash`

**工具定义**：

| 工具          | 参数                                                                              | 返回                     |
| ------------- | --------------------------------------------------------------------------------- | ------------------------ |
| `file_search` | `pattern: string`, `directory: string`, `maxResults?: number`                     | 匹配文件路径数组         |
| `file_read`   | `filePath: string`, `startLine?: number`, `endLine?: number`, `encoding?: string` | 文件内容字符串           |
| `folder_list` | `directory: string`, `recursive?: boolean`, `maxDepth?: number`                   | 目录项数组               |
| `file_delete` | `targetPath: string`                                                              | 确认信息（已移至回收站） |

### 3.4 MCP Server — 文件编辑 (mcp-file-editor)

**npm 依赖**：`@modelcontextprotocol/sdk`

| 工具                     | 参数                                                                                 | 返回     |
| ------------------------ | ------------------------------------------------------------------------------------ | -------- |
| `file_write`             | `filePath: string`, `content: string`, `encoding?: string`                           | 确认信息 |
| `file_replace`           | `filePath: string`, `oldString: string`, `newString: string`, `replaceAll?: boolean` | 替换数量 |
| `content_region_replace` | `filePath: string`, `startLine: number`, `endLine: number`, `newContent: string`     | 确认信息 |

### 3.5 MCP Server — PowerShell (mcp-powershell)

**npm 依赖**：`@modelcontextprotocol/sdk`

| 工具                 | 参数                                                               | 返回                           |
| -------------------- | ------------------------------------------------------------------ | ------------------------------ |
| `powershell_execute` | `command: string`, `workingDirectory?: string`, `timeout?: number` | `{ stdout, stderr, exitCode }` |

### 3.6 MCP Server — Web 搜索 (mcp-web-search)

**npm 依赖**：`@modelcontextprotocol/sdk`, `node-fetch`

| 工具         | 参数                                                                               | 返回                                |
| ------------ | ---------------------------------------------------------------------------------- | ----------------------------------- |
| `web_search` | `query: string`, `categories?: string`, `language?: string`, `maxResults?: number` | `{ title, url, snippet, engine }[]` |
| `web_fetch`  | `url: string`, `maxLength?: number`                                                | 网页正文（纯文本）                  |

### 3.7 SearXNG Docker 部署

- `docker-compose.yml`：基于 `searxng/searxng:latest`
- `settings.yml`：启用 JSON 格式输出、配置 Google/Bing/DuckDuckGo 引擎
- 暴露端口 `10280`

---

## 四、配置文件

### 4.1 settings.json

```json
{
  "ai": {
    "providers": [
      {
        "name": "DeepSeek",
        "baseUrl": "https://api.deepseek.com",
        "apiKey": "",
        "model": "deepseek-chat",
        "isDefault": true
      }
    ],
    "maxToolCallRounds": 20,
    "systemPromptOverride": null
  },
  "sidebar": {
    "width": 400,
    "mode": "appbar",
    "theme": "system",
    "startWithWindows": false,
    "startMinimized": false
  },
  "searxng": {
    "url": "http://localhost:10280",
    "autoStartDocker": true
  }
}
```

### 4.2 mcp-servers.json

```json
{
  "servers": [
    {
      "name": "filesystem",
      "description": "文件搜索、读取、列目录、删除（回收站）",
      "command": "node",
      "args": ["src/mcp-servers/mcp-filesystem/dist/index.js"],
      "enabled": true
    },
    {
      "name": "file-editor",
      "description": "文件写入、文本替换、区域替换",
      "command": "node",
      "args": ["src/mcp-servers/mcp-file-editor/dist/index.js"],
      "enabled": true
    },
    {
      "name": "powershell",
      "description": "执行 PowerShell 脚本",
      "command": "node",
      "args": ["src/mcp-servers/mcp-powershell/dist/index.js"],
      "enabled": true
    },
    {
      "name": "web-search",
      "description": "Web 搜索和网页内容获取",
      "command": "node",
      "args": ["src/mcp-servers/mcp-web-search/dist/index.js"],
      "env": { "SEARXNG_URL": "http://localhost:10280" },
      "enabled": true
    }
  ]
}
```

---

## 五、决策记录

| 决策            | 选择                              | 理由                               |
| --------------- | --------------------------------- | ---------------------------------- |
| 主程序框架      | WPF + WebView2 (.NET 8)           | AppBar 原生支持最佳                |
| 前端框架        | Vue 3 + Vite                      | 轻量、上手快                       |
| MCP Server 语言 | Node.js (TypeScript)              | 用户选择，各 Server 独立项目       |
| AI API 格式     | OpenAI 兼容                       | DeepSeek 完全兼容，切换仅需改 URL  |
| Web 搜索        | 自建 SearXNG (Docker)             | 不依赖第三方 API Key               |
| 设计规范        | Claude frontend-design Swiss 原型 | 网格精度、高对比度、适合工具类应用 |
| 侧边栏模式      | AppBar + 浮动双模式               | 用户要求都支持                     |
| 默认宽度        | 400px                             | 用户确认                           |
| 文件删除        | 发送至回收站                      | 安全优先                           |
