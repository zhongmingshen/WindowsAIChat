using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using AIChat.App.Models;
using Microsoft.Data.Sqlite;

namespace AIChat.App.Services;

/// <summary>
/// SQLite 本地数据层服务。
/// 提供剪贴板历史、用户偏好、操作日志的统一持久化。
/// 线程安全：写操作使用 SemaphoreSlim 保护，读操作可并发。
/// </summary>
public class DatabaseService : IDisposable
{
    private readonly string _dbPath;
    private readonly string _connectionString;
    private readonly SemaphoreSlim _writeLock = new(1, 1);
    private bool _disposed;

    /// <summary>当前 schema 版本号，用于数据库迁移</summary>
    private const int CurrentSchemaVersion = 1;

    public DatabaseService()
    {
        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        var appDir = Path.Combine(appData, "AIChat");
        Directory.CreateDirectory(appDir);
        _dbPath = Path.Combine(appDir, "aichat.db");
        _connectionString = $"Data Source={_dbPath};Cache=Shared";
    }

    /// <summary>数据库文件完整路径</summary>
    public string DbPath => _dbPath;

    #region 初始化与迁移

    /// <summary>初始化数据库：创建表、索引，执行迁移</summary>
    public async Task InitializeAsync()
    {
        await _writeLock.WaitAsync();
        try
        {
            using var connection = new SqliteConnection(_connectionString);
            await connection.OpenAsync();

            // 启用 WAL 模式以提升并发性能
            using (var cmd = connection.CreateCommand())
            {
                cmd.CommandText = "PRAGMA journal_mode=WAL;";
                await cmd.ExecuteNonQueryAsync();
            }

            // 创建 db_meta 表（迁移管理）
            await ExecuteNonQueryAsync(connection, @"
                CREATE TABLE IF NOT EXISTS db_meta (
                    key   TEXT PRIMARY KEY,
                    value TEXT
                );");

            // 获取当前 schema 版本
            int currentVersion = 0;
            using (var cmd = connection.CreateCommand())
            {
                cmd.CommandText = "SELECT value FROM db_meta WHERE key = 'schema_version';";
                var result = await cmd.ExecuteScalarAsync();
                if (result != null && int.TryParse(result.ToString(), out var ver))
                {
                    currentVersion = ver;
                }
            }

            if (currentVersion < 1)
            {
                // 初始建表
                await CreateTablesV1Async(connection);

                // 设置版本号
                await ExecuteNonQueryAsync(connection, @"
                    INSERT OR REPLACE INTO db_meta(key, value) VALUES('schema_version', '1');");
            }

            // 未来版本迁移
            if (currentVersion > 0 && currentVersion < CurrentSchemaVersion)
            {
                await MigrateAsync(connection, currentVersion);
            }

            LocalLogger.Info($"DatabaseService 初始化完成，DB 路径: {_dbPath}，schema 版本: {CurrentSchemaVersion}");
        }
        finally
        {
            _writeLock.Release();
        }
    }

    /// <summary>创建 V1 版本表结构</summary>
    private static async Task CreateTablesV1Async(SqliteConnection connection)
    {
        // clipboard_history 表
        await ExecuteNonQueryAsync(connection, @"
            CREATE TABLE IF NOT EXISTS clipboard_history (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                content     TEXT NOT NULL,
                content_type TEXT DEFAULT 'text',
                preview     TEXT,
                byte_size   INTEGER DEFAULT 0,
                pinned      INTEGER DEFAULT 0,
                source_app  TEXT,
                created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
                UNIQUE(content, content_type)
            );");

        await ExecuteNonQueryAsync(connection, @"
            CREATE INDEX IF NOT EXISTS idx_clipboard_created ON clipboard_history(created_at DESC);");
        await ExecuteNonQueryAsync(connection, @"
            CREATE INDEX IF NOT EXISTS idx_clipboard_pinned ON clipboard_history(pinned DESC, created_at DESC);");

        // user_preferences 表
        await ExecuteNonQueryAsync(connection, @"
            CREATE TABLE IF NOT EXISTS user_preferences (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                key         TEXT NOT NULL UNIQUE,
                value       TEXT NOT NULL,
                source      TEXT DEFAULT 'learned',
                confidence  REAL DEFAULT 0.5,
                usage_count INTEGER DEFAULT 1,
                created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
                updated_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
            );");

        // operation_logs 表
        await ExecuteNonQueryAsync(connection, @"
            CREATE TABLE IF NOT EXISTS operation_logs (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                tool_name       TEXT NOT NULL,
                mcp_server      TEXT NOT NULL,
                parameters      TEXT,
                result_summary  TEXT,
                risk_level      TEXT DEFAULT 'safe',
                status          TEXT DEFAULT 'success',
                duration_ms     INTEGER,
                conversation_id TEXT,
                created_at      TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
            );");

        await ExecuteNonQueryAsync(connection, @"
            CREATE INDEX IF NOT EXISTS idx_logs_created ON operation_logs(created_at DESC);");
        await ExecuteNonQueryAsync(connection, @"
            CREATE INDEX IF NOT EXISTS idx_logs_risk ON operation_logs(risk_level, created_at DESC);");
        await ExecuteNonQueryAsync(connection, @"
            CREATE INDEX IF NOT EXISTS idx_logs_tool ON operation_logs(tool_name, created_at DESC);");
    }

    /// <summary>执行增量迁移（从 currentVersion 升级到 CurrentSchemaVersion）</summary>
    private static Task MigrateAsync(SqliteConnection connection, int currentVersion)
    {
        // 未来迁移示例:
        // if (currentVersion < 2)
        // {
        //     await ExecuteNonQueryAsync(connection, "ALTER TABLE ...");
        //     await ExecuteNonQueryAsync(connection,
        //         "UPDATE db_meta SET value = '2' WHERE key = 'schema_version';");
        // }

        LocalLogger.Info($"数据库迁移完成: v{currentVersion} -> v{CurrentSchemaVersion}");
        return Task.CompletedTask;
    }

    #endregion

    #region 剪贴板历史

    /// <summary>添加剪贴板条目（自动去重，重复则更新时间）</summary>
    public async Task<int> AddClipboardEntryAsync(string content, string type, string? sourceApp)
    {
        await _writeLock.WaitAsync();
        try
        {
            using var connection = new SqliteConnection(_connectionString);
            await connection.OpenAsync();

            var preview = content.Length > 200 ? content[..200] : content;
            var byteSize = System.Text.Encoding.UTF8.GetByteCount(content);

            // 使用 INSERT OR REPLACE 实现去重
            // 首先检查是否存在
            using var checkCmd = connection.CreateCommand();
            checkCmd.CommandText = @"
                SELECT id FROM clipboard_history 
                WHERE content = @content AND content_type = @type;";
            checkCmd.Parameters.AddWithValue("@content", content);
            checkCmd.Parameters.AddWithValue("@type", type);
            var existingId = await checkCmd.ExecuteScalarAsync();

            if (existingId != null)
            {
                // 已存在，更新时间戳
                using var updateCmd = connection.CreateCommand();
                updateCmd.CommandText = @"
                    UPDATE clipboard_history 
                    SET created_at = datetime('now', 'localtime'), 
                        source_app = @sourceApp
                    WHERE id = @id;";
                updateCmd.Parameters.AddWithValue("@id", existingId);
                updateCmd.Parameters.AddWithValue("@sourceApp", (object?)sourceApp ?? DBNull.Value);
                await updateCmd.ExecuteNonQueryAsync();
                return Convert.ToInt32(existingId);
            }
            else
            {
                // 新条目
                using var insertCmd = connection.CreateCommand();
                insertCmd.CommandText = @"
                    INSERT INTO clipboard_history (content, content_type, preview, byte_size, source_app)
                    VALUES (@content, @type, @preview, @byteSize, @sourceApp);
                    SELECT last_insert_rowid();";
                insertCmd.Parameters.AddWithValue("@content", content);
                insertCmd.Parameters.AddWithValue("@type", type);
                insertCmd.Parameters.AddWithValue("@preview", preview);
                insertCmd.Parameters.AddWithValue("@byteSize", byteSize);
                insertCmd.Parameters.AddWithValue("@sourceApp", (object?)sourceApp ?? DBNull.Value);
                var result = await insertCmd.ExecuteScalarAsync();
                return Convert.ToInt32(result);
            }
        }
        finally
        {
            _writeLock.Release();
        }
    }

    /// <summary>分页查询剪贴板历史（支持搜索）</summary>
    public async Task<List<ClipboardEntry>> GetClipboardHistoryAsync(int page, int pageSize, string? search = null)
    {
        using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync();

        using var cmd = connection.CreateCommand();
        var whereClause = string.IsNullOrWhiteSpace(search) ? "" : "WHERE content LIKE @search ";
        cmd.CommandText = $@"
            SELECT id, content, content_type, preview, byte_size, pinned, source_app, created_at
            FROM clipboard_history
            {whereClause}
            ORDER BY pinned DESC, created_at DESC
            LIMIT @pageSize OFFSET @offset;";

        if (!string.IsNullOrWhiteSpace(search))
        {
            cmd.Parameters.AddWithValue("@search", $"%{search}%");
        }
        cmd.Parameters.AddWithValue("@pageSize", pageSize);
        cmd.Parameters.AddWithValue("@offset", (page - 1) * pageSize);

        var entries = new List<ClipboardEntry>();
        using var reader = await cmd.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            entries.Add(ReadClipboardEntry(reader));
        }
        return entries;
    }

    /// <summary>切换剪贴板条目的置顶状态</summary>
    public async Task ToggleClipboardPinAsync(int id)
    {
        await _writeLock.WaitAsync();
        try
        {
            using var connection = new SqliteConnection(_connectionString);
            await connection.OpenAsync();

            using var cmd = connection.CreateCommand();
            cmd.CommandText = @"
                UPDATE clipboard_history 
                SET pinned = CASE WHEN pinned = 0 THEN 1 ELSE 0 END 
                WHERE id = @id;";
            cmd.Parameters.AddWithValue("@id", id);
            await cmd.ExecuteNonQueryAsync();
        }
        finally
        {
            _writeLock.Release();
        }
    }

    /// <summary>删除剪贴板条目</summary>
    public async Task DeleteClipboardEntryAsync(int id)
    {
        await _writeLock.WaitAsync();
        try
        {
            using var connection = new SqliteConnection(_connectionString);
            await connection.OpenAsync();

            using var cmd = connection.CreateCommand();
            cmd.CommandText = "DELETE FROM clipboard_history WHERE id = @id;";
            cmd.Parameters.AddWithValue("@id", id);
            await cmd.ExecuteNonQueryAsync();
        }
        finally
        {
            _writeLock.Release();
        }
    }

    /// <summary>清理过期剪贴板历史（保留置顶条目）</summary>
    public async Task CleanupOldClipboardAsync(int retentionDays = 30)
    {
        await _writeLock.WaitAsync();
        try
        {
            using var connection = new SqliteConnection(_connectionString);
            await connection.OpenAsync();

            using var cmd = connection.CreateCommand();
            cmd.CommandText = @"
                DELETE FROM clipboard_history 
                WHERE pinned = 0 
                AND created_at < datetime('now', 'localtime', @days);";
            cmd.Parameters.AddWithValue("@days", $"-{retentionDays} days");
            var deleted = await cmd.ExecuteNonQueryAsync();
            if (deleted > 0)
            {
                LocalLogger.Info($"清理了 {deleted} 条过期剪贴板记录（保留 {retentionDays} 天）");
            }
        }
        finally
        {
            _writeLock.Release();
        }
    }

    /// <summary>获取剪贴板历史总条数（支持搜索）</summary>
    public async Task<int> GetClipboardCountAsync(string? search = null)
    {
        using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync();

        using var cmd = connection.CreateCommand();
        var whereClause = string.IsNullOrWhiteSpace(search) ? "" : "WHERE content LIKE @search ";
        cmd.CommandText = $"SELECT COUNT(*) FROM clipboard_history {whereClause};";

        if (!string.IsNullOrWhiteSpace(search))
        {
            cmd.Parameters.AddWithValue("@search", $"%{search}%");
        }

        var result = await cmd.ExecuteScalarAsync();
        return Convert.ToInt32(result);
    }

    /// <summary>清空所有剪贴板历史（保留置顶条目）</summary>
    public async Task ClearAllClipboardAsync(bool includePinned = false)
    {
        await _writeLock.WaitAsync();
        try
        {
            using var connection = new SqliteConnection(_connectionString);
            await connection.OpenAsync();

            using var cmd = connection.CreateCommand();
            cmd.CommandText = includePinned
                ? "DELETE FROM clipboard_history;"
                : "DELETE FROM clipboard_history WHERE pinned = 0;";
            var deleted = await cmd.ExecuteNonQueryAsync();
            LocalLogger.Info($"清空剪贴板历史: 删除 {deleted} 条记录 (includePinned={includePinned})");
        }
        finally
        {
            _writeLock.Release();
        }
    }

    /// <summary>限制剪贴板历史条数（超过上限时删除最旧非置顶条目）</summary>
    public async Task EnforceClipboardLimitAsync(int maxEntries = 500)
    {
        await _writeLock.WaitAsync();
        try
        {
            using var connection = new SqliteConnection(_connectionString);
            await connection.OpenAsync();

            using var cmd = connection.CreateCommand();
            cmd.CommandText = @"
                DELETE FROM clipboard_history
                WHERE pinned = 0 AND id NOT IN (
                    SELECT id FROM clipboard_history
                    ORDER BY pinned DESC, created_at DESC
                    LIMIT @maxEntries
                );";
            cmd.Parameters.AddWithValue("@maxEntries", maxEntries);
            var deleted = await cmd.ExecuteNonQueryAsync();
            if (deleted > 0)
            {
                LocalLogger.Info($"剪贴板条数限制: 删除 {deleted} 条超出上限({maxEntries})的记录");
            }
        }
        finally
        {
            _writeLock.Release();
        }
    }

    private static ClipboardEntry ReadClipboardEntry(SqliteDataReader reader)
    {
        return new ClipboardEntry
        {
            Id = reader.GetInt32(0),
            Content = reader.GetString(1),
            ContentType = reader.GetString(2),
            Preview = reader.IsDBNull(3) ? null : reader.GetString(3),
            ByteSize = reader.GetInt32(4),
            Pinned = reader.GetInt32(5) != 0,
            SourceApp = reader.IsDBNull(6) ? null : reader.GetString(6),
            CreatedAt = DateTime.Parse(reader.GetString(7))
        };
    }

    #endregion

    #region 用户偏好

    /// <summary>设置用户偏好（不存在则创建，存在则更新）</summary>
    public async Task SetPreferenceAsync(string key, string value, string source = "learned", double confidence = 0.5)
    {
        await _writeLock.WaitAsync();
        try
        {
            using var connection = new SqliteConnection(_connectionString);
            await connection.OpenAsync();

            using var cmd = connection.CreateCommand();
            cmd.CommandText = @"
                INSERT INTO user_preferences (key, value, source, confidence)
                VALUES (@key, @value, @source, @confidence)
                ON CONFLICT(key) DO UPDATE SET
                    value = @value,
                    source = @source,
                    confidence = @confidence,
                    updated_at = datetime('now', 'localtime');";
            cmd.Parameters.AddWithValue("@key", key);
            cmd.Parameters.AddWithValue("@value", value);
            cmd.Parameters.AddWithValue("@source", source);
            cmd.Parameters.AddWithValue("@confidence", confidence);
            await cmd.ExecuteNonQueryAsync();
        }
        finally
        {
            _writeLock.Release();
        }
    }

    /// <summary>获取单个偏好</summary>
    public async Task<UserPreference?> GetPreferenceAsync(string key)
    {
        using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync();

        using var cmd = connection.CreateCommand();
        cmd.CommandText = @"
            SELECT id, key, value, source, confidence, usage_count, created_at, updated_at
            FROM user_preferences
            WHERE key = @key;";
        cmd.Parameters.AddWithValue("@key", key);

        using var reader = await cmd.ExecuteReaderAsync();
        if (await reader.ReadAsync())
        {
            return ReadUserPreference(reader);
        }
        return null;
    }

    /// <summary>获取所有偏好</summary>
    public async Task<List<UserPreference>> GetAllPreferencesAsync()
    {
        using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync();

        using var cmd = connection.CreateCommand();
        cmd.CommandText = @"
            SELECT id, key, value, source, confidence, usage_count, created_at, updated_at
            FROM user_preferences
            ORDER BY updated_at DESC;";

        var preferences = new List<UserPreference>();
        using var reader = await cmd.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            preferences.Add(ReadUserPreference(reader));
        }
        return preferences;
    }

    /// <summary>删除偏好</summary>
    public async Task DeletePreferenceAsync(string key)
    {
        await _writeLock.WaitAsync();
        try
        {
            using var connection = new SqliteConnection(_connectionString);
            await connection.OpenAsync();

            using var cmd = connection.CreateCommand();
            cmd.CommandText = "DELETE FROM user_preferences WHERE key = @key;";
            cmd.Parameters.AddWithValue("@key", key);
            await cmd.ExecuteNonQueryAsync();
        }
        finally
        {
            _writeLock.Release();
        }
    }

    /// <summary>递增偏好使用次数</summary>
    public async Task IncrementPreferenceUsageAsync(string key)
    {
        await _writeLock.WaitAsync();
        try
        {
            using var connection = new SqliteConnection(_connectionString);
            await connection.OpenAsync();

            using var cmd = connection.CreateCommand();
            cmd.CommandText = @"
                UPDATE user_preferences 
                SET usage_count = usage_count + 1,
                    updated_at = datetime('now', 'localtime')
                WHERE key = @key;";
            cmd.Parameters.AddWithValue("@key", key);
            await cmd.ExecuteNonQueryAsync();
        }
        finally
        {
            _writeLock.Release();
        }
    }

    private static UserPreference ReadUserPreference(SqliteDataReader reader)
    {
        return new UserPreference
        {
            Id = reader.GetInt32(0),
            Key = reader.GetString(1),
            Value = reader.GetString(2),
            Source = reader.GetString(3),
            Confidence = reader.GetDouble(4),
            UsageCount = reader.GetInt32(5),
            CreatedAt = DateTime.Parse(reader.GetString(6)),
            UpdatedAt = DateTime.Parse(reader.GetString(7))
        };
    }

    #endregion

    #region 操作日志

    /// <summary>记录工具操作日志（参数自动脱敏）</summary>
    public async Task LogOperationAsync(
        string toolName,
        string mcpServer,
        string? parameters,
        string? resultSummary,
        string riskLevel,
        string status,
        int? durationMs,
        string? conversationId)
    {
        await _writeLock.WaitAsync();
        try
        {
            using var connection = new SqliteConnection(_connectionString);
            await connection.OpenAsync();

            // 脱敏参数
            var sanitizedParams = SanitizeParameters(parameters);
            // 截断超长结果摘要
            var truncatedResult = resultSummary != null && resultSummary.Length > 1000
                ? resultSummary[..1000] + "...(truncated)"
                : resultSummary;

            using var cmd = connection.CreateCommand();
            cmd.CommandText = @"
                INSERT INTO operation_logs 
                    (tool_name, mcp_server, parameters, result_summary, risk_level, status, duration_ms, conversation_id)
                VALUES 
                    (@toolName, @mcpServer, @parameters, @resultSummary, @riskLevel, @status, @durationMs, @conversationId);";
            cmd.Parameters.AddWithValue("@toolName", toolName);
            cmd.Parameters.AddWithValue("@mcpServer", mcpServer);
            cmd.Parameters.AddWithValue("@parameters", (object?)sanitizedParams ?? DBNull.Value);
            cmd.Parameters.AddWithValue("@resultSummary", (object?)truncatedResult ?? DBNull.Value);
            cmd.Parameters.AddWithValue("@riskLevel", riskLevel);
            cmd.Parameters.AddWithValue("@status", status);
            cmd.Parameters.AddWithValue("@durationMs", (object?)durationMs ?? DBNull.Value);
            cmd.Parameters.AddWithValue("@conversationId", (object?)conversationId ?? DBNull.Value);
            await cmd.ExecuteNonQueryAsync();
        }
        finally
        {
            _writeLock.Release();
        }
    }

    /// <summary>按条件查询操作日志（支持分页）</summary>
    public async Task<List<OperationLog>> QueryLogsAsync(
        DateTime? from = null,
        DateTime? to = null,
        string? riskLevel = null,
        string? toolName = null,
        int page = 1,
        int pageSize = 50,
        string? status = null)
    {
        using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync();

        using var cmd = connection.CreateCommand();
        var conditions = new List<string>();

        if (from.HasValue)
        {
            conditions.Add("created_at >= @from");
            cmd.Parameters.AddWithValue("@from", from.Value.ToString("yyyy-MM-dd HH:mm:ss"));
        }
        if (to.HasValue)
        {
            conditions.Add("created_at <= @to");
            cmd.Parameters.AddWithValue("@to", to.Value.ToString("yyyy-MM-dd HH:mm:ss"));
        }
        if (!string.IsNullOrWhiteSpace(riskLevel))
        {
            conditions.Add("risk_level = @riskLevel");
            cmd.Parameters.AddWithValue("@riskLevel", riskLevel);
        }
        if (!string.IsNullOrWhiteSpace(toolName))
        {
            conditions.Add("tool_name LIKE @toolName");
            cmd.Parameters.AddWithValue("@toolName", $"%{toolName}%");
        }
        if (!string.IsNullOrWhiteSpace(status))
        {
            conditions.Add("status = @status");
            cmd.Parameters.AddWithValue("@status", status);
        }

        var whereClause = conditions.Count > 0 ? "WHERE " + string.Join(" AND ", conditions) : "";
        cmd.CommandText = $@"
            SELECT id, tool_name, mcp_server, parameters, result_summary, 
                   risk_level, status, duration_ms, conversation_id, created_at
            FROM operation_logs
            {whereClause}
            ORDER BY created_at DESC
            LIMIT @pageSize OFFSET @offset;";
        cmd.Parameters.AddWithValue("@pageSize", pageSize);
        cmd.Parameters.AddWithValue("@offset", (page - 1) * pageSize);

        var logs = new List<OperationLog>();
        using var reader = await cmd.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            logs.Add(ReadOperationLog(reader));
        }
        return logs;
    }

    /// <summary>获取日志总数（支持筛选条件）</summary>
    public async Task<int> GetLogCountAsync(
        DateTime? from = null,
        DateTime? to = null,
        string? riskLevel = null,
        string? toolName = null,
        string? status = null)
    {
        using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync();

        using var cmd = connection.CreateCommand();
        var conditions = new List<string>();

        if (from.HasValue)
        {
            conditions.Add("created_at >= @from");
            cmd.Parameters.AddWithValue("@from", from.Value.ToString("yyyy-MM-dd HH:mm:ss"));
        }
        if (to.HasValue)
        {
            conditions.Add("created_at <= @to");
            cmd.Parameters.AddWithValue("@to", to.Value.ToString("yyyy-MM-dd HH:mm:ss"));
        }
        if (!string.IsNullOrWhiteSpace(riskLevel))
        {
            conditions.Add("risk_level = @riskLevel");
            cmd.Parameters.AddWithValue("@riskLevel", riskLevel);
        }
        if (!string.IsNullOrWhiteSpace(toolName))
        {
            conditions.Add("tool_name LIKE @toolName");
            cmd.Parameters.AddWithValue("@toolName", $"%{toolName}%");
        }
        if (!string.IsNullOrWhiteSpace(status))
        {
            conditions.Add("status = @status");
            cmd.Parameters.AddWithValue("@status", status);
        }

        var whereClause = conditions.Count > 0 ? "WHERE " + string.Join(" AND ", conditions) : "";
        cmd.CommandText = $"SELECT COUNT(*) FROM operation_logs {whereClause};";

        var result = await cmd.ExecuteScalarAsync();
        return Convert.ToInt32(result);
    }

    private static OperationLog ReadOperationLog(SqliteDataReader reader)
    {
        return new OperationLog
        {
            Id = reader.GetInt32(0),
            ToolName = reader.GetString(1),
            McpServer = reader.GetString(2),
            Parameters = reader.IsDBNull(3) ? null : reader.GetString(3),
            ResultSummary = reader.IsDBNull(4) ? null : reader.GetString(4),
            RiskLevel = reader.GetString(5),
            Status = reader.GetString(6),
            DurationMs = reader.IsDBNull(7) ? null : reader.GetInt32(7),
            ConversationId = reader.IsDBNull(8) ? null : reader.GetString(8),
            CreatedAt = DateTime.Parse(reader.GetString(9))
        };
    }

    #endregion

    #region 操作日志统计与导出 (TASK-0203)

    /// <summary>获取操作日志统计摘要</summary>
    public async Task<LogStats> GetLogStatsAsync()
    {
        using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync();

        var stats = new LogStats();

        // 今日调用数
        using (var cmd = connection.CreateCommand())
        {
            cmd.CommandText = "SELECT COUNT(*) FROM operation_logs WHERE created_at >= @today;";
            cmd.Parameters.AddWithValue("@today", DateTime.Today.ToString("yyyy-MM-dd"));
            stats.TodayCount = Convert.ToInt32(await cmd.ExecuteScalarAsync());
        }

        // 本周调用数（周一起算）
        using (var cmd = connection.CreateCommand())
        {
            var weekStart = DateTime.Today.AddDays(-(int)DateTime.Today.DayOfWeek + (int)DayOfWeek.Monday);
            if (DateTime.Today.DayOfWeek == DayOfWeek.Sunday) weekStart = weekStart.AddDays(-7);
            cmd.CommandText = "SELECT COUNT(*) FROM operation_logs WHERE created_at >= @weekStart;";
            cmd.Parameters.AddWithValue("@weekStart", weekStart.ToString("yyyy-MM-dd"));
            stats.WeekCount = Convert.ToInt32(await cmd.ExecuteScalarAsync());
        }

        // 各风险等级占比
        using (var cmd = connection.CreateCommand())
        {
            cmd.CommandText = @"
                SELECT risk_level, COUNT(*) as cnt 
                FROM operation_logs 
                GROUP BY risk_level;";
            using var reader = await cmd.ExecuteReaderAsync();
            while (await reader.ReadAsync())
            {
                var level = reader.GetString(0);
                var count = reader.GetInt32(1);
                switch (level)
                {
                    case "safe": stats.SafeCount = count; break;
                    case "system": stats.SystemCount = count; break;
                    case "destructive": stats.DestructiveCount = count; break;
                }
            }
        }

        return stats;
    }

    /// <summary>导出操作日志为 CSV 字符串（UTF-8 BOM）</summary>
    public async Task<string> ExportLogsCsvAsync(
        DateTime? from = null,
        DateTime? to = null,
        string? riskLevel = null,
        string? toolName = null,
        string? status = null)
    {
        var logs = await QueryLogsAsync(from, to, riskLevel, toolName, 1, 100000, status); // 导出筛选结果
        var sb = new StringBuilder();
        // UTF-8 BOM header
        sb.Append('\uFEFF');
        sb.AppendLine("时间,工具名称,MCP服务器,风险等级,状态,耗时(ms),参数,结果摘要,对话ID");

        foreach (var log in logs)
        {
            sb.AppendLine(string.Join(",",
                CsvEscape(log.CreatedAt.ToString("yyyy-MM-dd HH:mm:ss")),
                CsvEscape(log.ToolName),
                CsvEscape(log.McpServer),
                CsvEscape(log.RiskLevel),
                CsvEscape(log.Status),
                log.DurationMs?.ToString() ?? "",
                CsvEscape(log.Parameters ?? ""),
                CsvEscape(log.ResultSummary ?? ""),
                CsvEscape(log.ConversationId ?? "")
            ));
        }

        return sb.ToString();
    }

    private static string CsvEscape(string value)
    {
        if (value.Contains(',') || value.Contains('"') || value.Contains('\n') || value.Contains('\r'))
        {
            return "\"" + value.Replace("\"", "\"\"") + "\"";
        }
        return value;
    }

    #endregion

    #region 数据库维护

    /// <summary>压缩数据库（回收已删除空间）</summary>
    public async Task VacuumAsync()
    {
        await _writeLock.WaitAsync();
        try
        {
            using var connection = new SqliteConnection(_connectionString);
            await connection.OpenAsync();

            using var cmd = connection.CreateCommand();
            cmd.CommandText = "VACUUM;";
            await cmd.ExecuteNonQueryAsync();
            LocalLogger.Info("数据库 VACUUM 完成");
        }
        finally
        {
            _writeLock.Release();
        }
    }

    #endregion

    #region 工具方法

    /// <summary>敏感参数脱敏</summary>
    private static string? SanitizeParameters(string? parameters)
    {
        if (string.IsNullOrWhiteSpace(parameters)) return parameters;

        // 截断超长参数
        if (parameters.Length > 2000)
        {
            parameters = parameters[..2000] + "...(truncated)";
        }

        // 脱敏：替换常见敏感字段值为 ***
        var sensitiveKeys = new[] { "apiKey", "api_key", "password", "secret", "token", "authorization" };
        foreach (var key in sensitiveKeys)
        {
            // 匹配 JSON 格式: "apiKey": "xxx" 或 "apiKey":"xxx"
            var pattern = $@"(""{key}""\s*:\s*"")[^""]*("")";
            parameters = Regex.Replace(parameters, pattern, "$1***$2", RegexOptions.IgnoreCase);
        }

        return parameters;
    }

    /// <summary>执行非查询 SQL</summary>
    private static async Task ExecuteNonQueryAsync(SqliteConnection connection, string sql)
    {
        using var cmd = connection.CreateCommand();
        cmd.CommandText = sql;
        await cmd.ExecuteNonQueryAsync();
    }

    #endregion

    #region IDisposable

    public void Dispose()
    {
        if (!_disposed)
        {
            _writeLock.Dispose();
            _disposed = true;
        }
    }

    #endregion
}
