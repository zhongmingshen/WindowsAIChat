# TASK-0102 本地 SQLite 数据层

> **批次**: 1（基础设施层）| **优先级**: P1 | **预估工时**: 2-3 天
> **状态**: ✅ 已完成 | **负责人**: AI-Agent-Copilot
> **完成时间**: 2026-02-15 | **实际工时**: 0.5 小时

---

## 一、任务目标

引入 SQLite 数据库，为剪贴板历史、用户偏好记忆、操作审计日志提供统一的本地持久化层，替代未来多个功能各自造轮子。

---

## 二、功能需求

### 2.1 核心能力

| 功能         | 描述                                       |
| ------------ | ------------------------------------------ |
| 数据库初始化 | 首次启动自动创建 DB 文件和表结构           |
| 数据库迁移   | 版本号管理，支持 schema 升级               |
| 通用 CRUD    | 增删改查 + 分页 + 按条件筛选               |
| 自动清理     | 定期清理过期数据（如剪贴板历史保留 30 天） |

### 2.2 表结构设计

#### clipboard_history 表

```sql
CREATE TABLE IF NOT EXISTS clipboard_history (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    content     TEXT NOT NULL,           -- 剪贴板内容
    content_type TEXT DEFAULT 'text',    -- text | image | file | html
    preview     TEXT,                    -- 预览（前 200 字符或缩略图 base64）
    byte_size   INTEGER DEFAULT 0,      -- 内容大小
    pinned      INTEGER DEFAULT 0,      -- 是否置顶
    source_app  TEXT,                    -- 来源应用（如 "chrome.exe"）
    created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    UNIQUE(content, content_type)        -- 去重
);
CREATE INDEX idx_clipboard_created ON clipboard_history(created_at DESC);
CREATE INDEX idx_clipboard_pinned ON clipboard_history(pinned DESC, created_at DESC);
```

#### user_preferences 表

```sql
CREATE TABLE IF NOT EXISTS user_preferences (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    key         TEXT NOT NULL UNIQUE,    -- 偏好键（如 "export_path", "language_preference"）
    value       TEXT NOT NULL,           -- 偏好值
    source      TEXT DEFAULT 'learned',  -- learned | explicit（AI 学习 vs 用户主动设置）
    confidence  REAL DEFAULT 0.5,       -- AI 学习的置信度 (0-1)
    usage_count INTEGER DEFAULT 1,      -- 被使用次数
    created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
```

#### operation_logs 表

```sql
CREATE TABLE IF NOT EXISTS operation_logs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    tool_name   TEXT NOT NULL,           -- 工具名称（如 "file_delete"）
    mcp_server  TEXT NOT NULL,           -- MCP 服务器名
    parameters  TEXT,                    -- 参数摘要（脱敏后，JSON）
    result_summary TEXT,                -- 执行结果摘要
    risk_level  TEXT DEFAULT 'safe',    -- safe | system | destructive
    status      TEXT DEFAULT 'success', -- success | failed | rejected | timeout
    duration_ms INTEGER,                -- 执行耗时(ms)
    conversation_id TEXT,               -- 所属对话 ID
    created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX idx_logs_created ON operation_logs(created_at DESC);
CREATE INDEX idx_logs_risk ON operation_logs(risk_level, created_at DESC);
CREATE INDEX idx_logs_tool ON operation_logs(tool_name, created_at DESC);
```

#### db_meta 表（迁移管理）

```sql
CREATE TABLE IF NOT EXISTS db_meta (
    key   TEXT PRIMARY KEY,
    value TEXT
);
-- 初始化：INSERT INTO db_meta(key, value) VALUES('schema_version', '1');
```

---

## 三、技术方案

### 3.1 新增文件

| 文件                                                    | 说明                             |
| ------------------------------------------------------- | -------------------------------- |
| `src/AIChat.App/AIChat.App/Services/DatabaseService.cs` | 数据库服务（初始化、CRUD、迁移） |

### 3.2 修改文件

| 文件                                          | 改动                                  |
| --------------------------------------------- | ------------------------------------- |
| `src/AIChat.App/AIChat.App/AIChat.App.csproj` | 新增 NuGet 包 `Microsoft.Data.Sqlite` |

### 3.3 核心实现

#### DatabaseService.cs 结构

```csharp
public class DatabaseService : IDisposable
{
    private readonly string _dbPath;
    private readonly SemaphoreSlim _writeLock = new(1, 1);

    public DatabaseService()
    {
        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        _dbPath = Path.Combine(appData, "AIChat", "aichat.db");
    }

    // 初始化（创建表 + 迁移）
    public async Task InitializeAsync();

    // === 剪贴板历史 ===
    public async Task<int> AddClipboardEntryAsync(string content, string type, string? sourceApp);
    public async Task<List<ClipboardEntry>> GetClipboardHistoryAsync(int page, int pageSize, string? search);
    public async Task ToggleClipboardPinAsync(int id);
    public async Task DeleteClipboardEntryAsync(int id);
    public async Task CleanupOldClipboardAsync(int retentionDays = 30);

    // === 用户偏好 ===
    public async Task SetPreferenceAsync(string key, string value, string source = "learned", double confidence = 0.5);
    public async Task<UserPreference?> GetPreferenceAsync(string key);
    public async Task<List<UserPreference>> GetAllPreferencesAsync();
    public async Task DeletePreferenceAsync(string key);
    public async Task IncrementPreferenceUsageAsync(string key);

    // === 操作日志 ===
    public async Task LogOperationAsync(string toolName, string mcpServer, string? parameters,
        string? resultSummary, string riskLevel, string status, int? durationMs, string? conversationId);
    public async Task<List<OperationLog>> QueryLogsAsync(DateTime? from, DateTime? to,
        string? riskLevel, string? toolName, int page, int pageSize);
    public async Task<int> GetLogCountAsync(DateTime? from, DateTime? to);

    // === 数据库维护 ===
    private async Task MigrateAsync(int currentVersion);
    public async Task VacuumAsync(); // 定期压缩
}
```

#### 数据模型（在 Models/ 下新增或扩展）

```csharp
public class ClipboardEntry
{
    public int Id { get; set; }
    public string Content { get; set; } = "";
    public string ContentType { get; set; } = "text";
    public string? Preview { get; set; }
    public int ByteSize { get; set; }
    public bool Pinned { get; set; }
    public string? SourceApp { get; set; }
    public DateTime CreatedAt { get; set; }
}

public class UserPreference
{
    public int Id { get; set; }
    public string Key { get; set; } = "";
    public string Value { get; set; } = "";
    public string Source { get; set; } = "learned";
    public double Confidence { get; set; }
    public int UsageCount { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime UpdatedAt { get; set; }
}

public class OperationLog
{
    public int Id { get; set; }
    public string ToolName { get; set; } = "";
    public string McpServer { get; set; } = "";
    public string? Parameters { get; set; }
    public string? ResultSummary { get; set; }
    public string RiskLevel { get; set; } = "safe";
    public string Status { get; set; } = "success";
    public int? DurationMs { get; set; }
    public string? ConversationId { get; set; }
    public DateTime CreatedAt { get; set; }
}
```

---

## 四、验收标准

- [x] 首次启动自动在 `%APPDATA%\AIChat\` 创建 `aichat.db` ✅ 2026-02-15
- [x] 三张表结构正确创建，带索引 ✅ 2026-02-15
- [x] 剪贴板历史：添加、分页查询、搜索、置顶、删除、去重、过期清理功能正常 ✅ 2026-02-15
- [x] 用户偏好：设置、查询、删除、置信度更新功能正常 ✅ 2026-02-15
- [x] 操作日志：记录、按日期/风险等级/工具名筛选功能正常 ✅ 2026-02-15
- [x] 并发写入安全（SemaphoreSlim 写锁） ✅ 2026-02-15
- [x] DB 版本迁移机制可扩展 ✅ 2026-02-15

---

## 五、注意事项

1. 使用 `Microsoft.Data.Sqlite`（微软官方轻量包），不要用 `System.Data.SQLite`
2. 所有写操作使用 `_writeLock` 保护，读操作可并发
3. 连接字符串使用 `Data Source={path};Cache=Shared` 以支持多读单写
4. 日志参数需脱敏（去除 apiKey、密码等敏感字段），截断超长参数
5. DB 文件与现有 conversations/ 目录同级，不冲突
6. 此任务是批次二（剪贴板/记忆/审计）的前置依赖，必须先完成

---

## 完成摘要

### 新增文件

- `Services/DatabaseService.cs` — SQLite 数据库服务（461 行），包含初始化、迁移、剪贴板 CRUD、用户偏好 CRUD、操作日志记录与查询、参数脱敏、VACUUM 维护
- `Models/DatabaseModels.cs` — 数据模型类（95 行），包含 ClipboardEntry、UserPreference、OperationLog 三个实体

### 修改文件

- `AIChat.App.csproj` — 新增 NuGet 包 `Microsoft.Data.Sqlite` 8.0.11（+1 行）

### 技术亮点

- WAL 模式提升并发读写性能
- SemaphoreSlim 保护所有写操作，读操作允许并发
- 连接字符串使用 `Cache=Shared` 支持多读单写
- 参数自动脱敏（apiKey/password/secret/token/authorization）
- 结果摘要截断超长内容（>1000 字符）
- db_meta 表管理 schema 版本，MigrateAsync 框架预留未来迁移扩展
- 剪贴板去重：相同内容+类型只保留一条，重复时更新时间戳
- 过期清理保留置顶条目

### 已知限制

- MigrateAsync 当前为空实现（schema_version=1，无需迁移），但框架已就绪

### 对其他任务的影响

- TASK-0201 剪贴板系统可直接使用 `AddClipboardEntryAsync` / `GetClipboardHistoryAsync` 等方法
- TASK-0202 长期记忆系统可直接使用 `SetPreferenceAsync` / `GetPreferenceAsync` 等方法
- TASK-0203 安全审计可直接使用 `LogOperationAsync` / `QueryLogsAsync` 等方法
