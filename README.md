# AIChat - Windows AI 侧边栏（MCP 工具调用）

AIChat 是一个基于 WPF + WebView2 的 Windows 侧边栏 AI 聊天应用，支持 MCP（Model Context Protocol）工具按需调用与集中管理。内置 10 个 MCP 服务覆盖文件操作、浏览器自动化、办公文档处理、系统诊断等场景，配合工作流引擎与隐私模式打造一站式 AI 桌面助手。

## ✨ 功能概览

### 窗口与交互

- **侧边栏模式（AppBar）**：贴靠桌面右侧，不遮挡其他窗口
- **悬浮模式（Floating）**：自由拖动、置顶显示
- **气泡窗口（Bubble）**：桌面悬浮球，一键唤出/隐藏主窗口
- **系统托盘**：最小化到托盘，全局快捷键快速呼出
- **开机自启动**：可配置随 Windows 启动

### AI 能力

- OpenAI 兼容协议模型接入（DeepSeek / OpenAI / 智谱 等）
- 多 AI 供应商管理，支持动态切换
- 视觉预处理（图片先经视觉模型分析，再交主模型推理）
- 自定义系统提示词覆盖
- 可配置最大工具调用轮次（1–100）

### MCP 工具系统

- **两阶段激活**：先选服务 → 再注入工具 schema，按需启动，节省资源
- **管理面板**：启用/禁用/重启/状态查看
- **10 个内置 MCP 服务**（详见下方列表）

### 高级功能

- **工作流引擎**：录制/回放操作流程，支持 UI 自动化
- **剪贴板监控**：历史记录查询与管理
- **记忆服务**：SQLite 驱动的用户偏好持久化
- **隐私模式**：敏感工具需确认后执行，可密码保护
- **后台任务管理**：定时/异步任务统一调度
- **操作日志**：完整审计日志，支持查询与导出
- **会话管理**：多轮对话历史保存与切换

## 🔧 MCP 服务列表

| 服务 | 说明 |
| --- | --- |
| `filesystem` | 文件搜索、读取、目录浏览、获取文件信息 |
| `file-editor` | 文件创建、写入、按行/按区域替换 |
| `powershell` | PowerShell 命令执行、进程管理 |
| `web-search` | SearXNG 搜索引擎查询、网页内容抓取 |
| `window-manager` | 窗口管理、截图、通知、UI 自动化、OCR 文本定位 |
| `dev-tools` | 代码片段运行、Git 操作、环境变量管理、API 测试 |
| `office-automation` | PDF 提取/合并/分割、Excel 读取/筛选、Word/PPT 提取、格式转换 |
| `browser` | 浏览器自动化：导航、点击、输入、截图、内容提取（基于 Playwright） |
| `system-tools` | 定时任务管理、系统音量控制、文字转语音、媒体播放控制 |
| `diagnostics` | 引导式 Windows 故障排查、诊断决策树、事件日志查询 |

## 🚀 快速开始

### 前置要求

- [.NET 8 SDK](https://dotnet.microsoft.com/download/dotnet/8.0)
- [Node.js 20+](https://nodejs.org/)
- [Docker](https://www.docker.com/)（用于 SearXNG 搜索引擎）

### 1) 启动 SearXNG

```powershell
cd src/searxng
docker compose up -d
```

### 2) 配置模型密钥

复制 `config/settings.example.json` 为 `config/settings.json`，并填写 API Key：

```jsonc
{
  "ai": {
    "providers": [
      {
        "name": "DeepSeek",
        "baseUrl": "https://api.deepseek.com",
        "apiKey": "YOUR_API_KEY_HERE",
        "model": "deepseek-chat",
        "isDefault": true
      }
    ],
    "vision": {
      "providerName": "GLM Vision",
      "apiBase": "https://open.bigmodel.cn/api/paas/v4",
      "apiKey": "YOUR_GLM_VISION_API_KEY_HERE",
      "model": "glm-4.5v"
    }
  }
}
```

### 3) 一键启动（开发模式）

```powershell
./start-aichat.bat
```

脚本会自动执行：

- 检查 Node.js / npm / dotnet 环境
- 构建全部 MCP 服务（10 个）
- 构建前端 `AIChat.ChatUI`
- 构建并启动 WPF 主程序
- 复制 MCP 和前端产物到运行目录

### 4) 一键打包（发布模式）

```powershell
./package-aichat.bat
```

打包脚本的特性：

- Release 模式构建所有组件
- 自动下载 Playwright Chromium 运行时
- 代理检测（环境变量 / npm / 系统代理自动发现）
- 输出到 `dist/AIChat/` 目录，可直接分发
- 完整日志记录到 `logs/` 目录

## 🔨 手动构建（可选）

```powershell
# MCP 服务（逐个构建）
cd src/mcp-filesystem;        npm install; npm run build
cd ../mcp-file-editor;        npm install; npm run build
cd ../mcp-powershell;         npm install; npm run build
cd ../mcp-web-search;         npm install; npm run build
cd ../mcp-window-manager;     npm install; npm run build
cd ../mcp-dev-tools;          npm install; npm run build
cd ../mcp-office-automation;  npm install; npm run build
cd ../mcp-browser;            npm install; npm run build
cd ../mcp-system-tools;       npm install; npm run build
cd ../mcp-diagnostics;        npm install; npm run build

# 前端
cd ../AIChat.ChatUI; npm install; npm run build

# 主程序
cd ../AIChat.App; dotnet build AIChat.App/AIChat.App.csproj
```

## 📁 项目结构

```text
AIChat/
├── config/
│   ├── settings.example.json    # 配置模板
│   └── mcp-servers.json         # MCP 服务注册配置
├── docs/                        # 项目文档与规划
│   ├── PLAN.md
│   ├── ROADMAP.md
│   └── ...
├── prompts/                     # MCP 开发提示词与速查表
├── tasks/                       # 任务管理与贡献指南
│   ├── PROJECT.md
│   └── CONTRIBUTING.md
├── src/
│   ├── AIChat.App/              # WPF 主应用 (.NET 8)
│   │   └── AIChat.App/
│   │       ├── MainWindow.xaml  # 主窗口界面
│   │       ├── BubbleWindow.xaml# 悬浮气泡球
│   │       ├── Models/          # 数据模型
│   │       ├── Services/        # 业务服务层
│   │       └── Bridge/          # WebView2 通信桥
│   ├── AIChat.ChatUI/           # Vue 3 + TypeScript 前端
│   ├── mcp-filesystem/          # 文件系统 MCP
│   ├── mcp-file-editor/         # 文件编辑 MCP
│   ├── mcp-powershell/          # PowerShell MCP
│   ├── mcp-web-search/          # 网络搜索 MCP
│   ├── mcp-window-manager/      # 窗口管理 MCP
│   ├── mcp-dev-tools/           # 开发工具 MCP
│   ├── mcp-office-automation/   # 办公文档 MCP
│   ├── mcp-browser/             # 浏览器自动化 MCP
│   ├── mcp-system-tools/        # 系统工具 MCP
│   ├── mcp-diagnostics/         # 故障诊断 MCP
│   └── searxng/                 # SearXNG Docker 配置
├── start-aichat.bat             # 一键启动脚本（开发）
├── package-aichat.bat           # 一键打包脚本（发布）
├── AIChat.sln                   # .NET 解决方案文件
└── README.md
```

## ⚙️ MCP 配置说明

配置文件为 `config/mcp-servers.json`，使用 `mcpServers` 字典格式：

```json
{
  "mcpServers": {
    "dev-tools": {
      "description": "开发工具：运行代码片段、Git版本控制、环境变量管理、API接口测试",
      "command": "node",
      "args": ["src/mcp-dev-tools/dist/index.mjs"],
      "env": {},
      "enabled": true,
      "autoStart": false
    }
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `description` | 服务描述，显示在管理面板中供用户选择 |
| `command` | 启动命令（通常为 `node`） |
| `args` | 启动参数（入口文件路径） |
| `env` | 环境变量（如 `SEARXNG_URL`） |
| `enabled` | 是否可被选择和调用 |
| `autoStart` | 应用启动时是否立即拉起（建议 `false`，按需启动） |

## 🛠️ 技术栈

| 层 | 技术 |
| --- | --- |
| 主应用 | WPF + WebView2 (.NET 8) |
| 前端 | Vue 3 + TypeScript + Vite |
| MCP 服务 | Node.js + TypeScript + MCP SDK |
| 浏览器自动化 | Playwright (Chromium) |
| 办公文档 | pdf-lib / ExcelJS / mammoth 等 |
| 搜索引擎 | SearXNG (Docker) |
| 本地数据库 | SQLite |
| AI 接口 | OpenAI 兼容 SSE |

## 📄 许可证

MIT
