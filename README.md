# AIChat - Windows AI 侧边栏（MCP 工具调用）

AIChat 是一个基于 WPF + WebView2 的 Windows 侧边栏 AI 聊天应用，支持 MCP（Model Context Protocol）工具按需调用与集中管理。

## 功能概览

- 侧边栏与悬浮置顶两种窗口模式（AppBar / Floating）
- OpenAI 兼容协议模型接入（如 DeepSeek / OpenAI）
- MCP 两阶段工具激活（先选服务，再注入工具 schema）
- 内置 MCP 管理面板（启用、禁用、重启、状态查看）
- 一键启动脚本：自动构建 MCP、前端、主程序并准备运行时资源

## 当前 MCP 服务

- `filesystem`：文件搜索、读取、目录浏览、文件删除（回收站）
- `file-editor`：文件写入、替换、按区域替换
- `powershell`：PowerShell 命令执行
- `web-search`：SearXNG 搜索与网页抓取
- `window-manager`：窗口管理、截图、通知、UI 自动化
- `dev-tools`：代码片段运行、Git 操作、环境变量管理、API 测试

## 快速开始（推荐）

### 前置要求

- [.NET 8 SDK](https://dotnet.microsoft.com/download/dotnet/8.0)
- [Node.js 20+](https://nodejs.org/)
- [Docker](https://www.docker.com/)（用于 SearXNG）

### 1) 启动 SearXNG

```powershell
cd src/searxng
docker compose up -d
```

### 2) 配置模型密钥

复制 `config/settings.example.json` 为 `config/settings.json`，并填写 API Key。

### 3) 一键启动

```powershell
./start-aichat.bat
```

脚本会自动执行：

- 检查 Node.js / npm / dotnet
- 构建全部 MCP 服务（包含 `mcp-dev-tools`）
- 构建 `AIChat.ChatUI`
- 构建并启动 WPF 主程序
- 复制 MCP 和前端产物到运行目录

## 手动构建（可选）

```powershell
cd src/mcp-filesystem; npm install; npm run build
cd ../mcp-file-editor; npm install; npm run build
cd ../mcp-powershell; npm install; npm run build
cd ../mcp-web-search; npm install; npm run build
cd ../mcp-window-manager; npm install; npm run build
cd ../mcp-dev-tools; npm install; npm run build
cd ../AIChat.ChatUI; npm install; npm run build
cd ../AIChat.App; dotnet build AIChat.App/AIChat.App.csproj
```

## 项目结构

```text
AIChat/
├── config/
│   ├── settings.example.json
│   ├── settings.json
│   └── mcp-servers.json
├── prompts/                   # MCP 开发提示词与速查表
├── src/
│   ├── AIChat.App/            # WPF 主应用 (.NET 8)
│   ├── AIChat.ChatUI/         # Vue 3 + TypeScript
│   ├── mcp-filesystem/
│   ├── mcp-file-editor/
│   ├── mcp-powershell/
│   ├── mcp-web-search/
│   ├── mcp-window-manager/
│   ├── mcp-dev-tools/
│   └── searxng/
├── start-aichat.bat
├── PLAN.md
└── README.md
```

## MCP 配置说明

配置文件为 `config/mcp-servers.json`，当前使用 `mcpServers` 字典格式：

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

- `enabled`：是否可被选择和调用
- `autoStart`：是否应用启动即拉起（建议 `false`，按需启动）

## 技术栈

| 层       | 技术                           |
| -------- | ------------------------------ |
| 主应用   | WPF + WebView2 (.NET 8)        |
| 前端     | Vue 3 + TypeScript + Vite      |
| MCP 服务 | Node.js + TypeScript + MCP SDK |
| 搜索引擎 | SearXNG (Docker)               |
| AI 接口  | OpenAI 兼容 SSE                |

## 许可证

MIT
