using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using AIChat.App.Models;

namespace AIChat.App.Services;

/// <summary>
/// 统一的 MCP 服务管理器。
/// 职责：
///   1. 管理所有 MCP 服务的生命周期（启动/停止/重启）
///   2. 懒加载：服务默认不启动，AI 选择使用时才按需拉起
///   3. 统一的请求代理：对外暴露 CallToolAsync，内部路由到正确的服务
///   4. 两阶段工具发现：先给 AI 服务摘要，AI 选择后再加载完整 schema
/// </summary>
public class McpManagerService : IDisposable
{
    private static readonly TimeSpan InitRequestTimeout = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan ToolListRequestTimeout = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan ToolCallRequestTimeout = TimeSpan.FromSeconds(180);
    private static readonly TimeSpan DefaultRequestTimeout = TimeSpan.FromSeconds(30);
    private readonly Dictionary<string, McpServerEntry> _configs = new();
    private readonly Dictionary<string, McpServerConnection> _connections = new();
    private readonly Dictionary<string, List<McpToolDefinition>> _serverTools = new();
    private readonly Dictionary<string, McpServerStatus> _serverStatus = new();
    private readonly SemaphoreSlim _startLock = new(1, 1);
    private readonly string _basePath;

    /// <summary>当前对话中已激活的服务名称（AI 选择后添加）</summary>
    private readonly HashSet<string> _activatedServers = new();

    /// <summary>每个服务器的连续崩溃次数（成功启动后重置）</summary>
    private readonly ConcurrentDictionary<string, int> _crashCounts = new();
    private const int MaxAutoRestartRetries = 3;
    private bool _disposed;

    public McpManagerService(string basePath)
    {
        _basePath = basePath;
    }

    // ─── 初始化 ─────────────────────────────────────────────

    /// <summary>
    /// 注册所有 MCP 服务配置（不启动进程）
    /// </summary>
    public async Task RegisterServersAsync(McpServerConfig config)
    {
        LocalLogger.Info($"RegisterServersAsync count={config.Servers.Count}");
        foreach (var entry in config.Servers)
        {
            _configs[entry.Name] = entry;
            _serverStatus[entry.Name] = entry.Enabled ? McpServerStatus.Idle : McpServerStatus.Disabled;
            LocalLogger.Info($"Registered MCP server name={entry.Name}, enabled={entry.Enabled}, autoStart={entry.AutoStart}");
        }

        // 自动启动标记了 autoStart 的服务
        foreach (var entry in config.Servers.Where(s => s.Enabled && s.AutoStart))
        {
            try
            {
                await EnsureServerRunningAsync(entry.Name);
            }
            catch (Exception ex)
            {
                LocalLogger.Error($"Auto-start failed for {entry.Name}", ex);
                Debug.WriteLine($"Auto-start failed for '{entry.Name}': {ex.Message}");
            }
        }
    }

    // ─── 服务生命周期 ───────────────────────────────────────

    /// <summary>
    /// 确保指定服务正在运行。如果未启动则懒加载启动。
    /// </summary>
    public async Task EnsureServerRunningAsync(string serverName)
    {
        LocalLogger.Info($"EnsureServerRunningAsync start server={serverName}");
        if (_connections.TryGetValue(serverName, out var existing) && !existing.Process.HasExited)
        {
            LocalLogger.Info($"Server already running: {serverName}");
            return;
        }

        await _startLock.WaitAsync();
        try
        {
            // Double-check after acquiring lock
            if (_connections.TryGetValue(serverName, out existing) && !existing.Process.HasExited)
                return;

            if (!_configs.TryGetValue(serverName, out var entry))
                throw new Exception($"MCP server '{serverName}' not found in config.");

            if (!entry.Enabled)
                throw new Exception($"MCP server '{serverName}' is disabled.");

            _serverStatus[serverName] = McpServerStatus.Starting;
            LocalLogger.Info($"Starting MCP server: {serverName}");
            Debug.WriteLine($"[McpManager] Starting server '{serverName}'...");

            var connection = await StartServerProcessAsync(entry);
            _connections[serverName] = connection;

            await InitializeProtocolAsync(connection);
            var tools = await FetchToolListAsync(connection);
            _serverTools[serverName] = tools;

            _serverStatus[serverName] = McpServerStatus.Running;
            _crashCounts[serverName] = 0; // reset on successful start
            LocalLogger.Info($"Server started: {serverName}, tools={tools.Count}");
            Debug.WriteLine($"[McpManager] Server '{serverName}' started with {tools.Count} tools.");
        }
        catch (Exception ex)
        {
            _serverStatus[serverName] = McpServerStatus.Error;
            LocalLogger.Error($"Failed to start server {serverName}", ex);
            Debug.WriteLine($"[McpManager] Failed to start '{serverName}': {ex.Message}");
            throw;
        }
        finally
        {
            _startLock.Release();
        }
    }

    /// <summary>
    /// 停止指定服务
    /// </summary>
    public void StopServer(string serverName)
    {
        LocalLogger.Warn($"StopServer called: {serverName}");
        if (_connections.TryGetValue(serverName, out var conn))
        {
            KillConnection(conn);
            _connections.Remove(serverName);
            _serverTools.Remove(serverName);
            _serverStatus[serverName] = McpServerStatus.Stopped;
            _activatedServers.Remove(serverName);
            Debug.WriteLine($"[McpManager] Server '{serverName}' stopped.");
        }
    }

    /// <summary>
    /// 重启指定服务
    /// </summary>
    public async Task RestartServerAsync(string serverName)
    {
        LocalLogger.Warn($"RestartServerAsync called: {serverName}");
        StopServer(serverName);
        await EnsureServerRunningAsync(serverName);
    }

    /// <summary>
    /// 启用/禁用服务
    /// </summary>
    public void SetServerEnabled(string serverName, bool enabled)
    {
        if (_configs.TryGetValue(serverName, out var entry))
        {
            entry.Enabled = enabled;
            if (!enabled)
            {
                StopServer(serverName);
                _serverStatus[serverName] = McpServerStatus.Disabled;
            }
            else
            {
                _serverStatus[serverName] = McpServerStatus.Idle;
            }
        }
    }

    // ─── 两阶段工具发现 ─────────────────────────────────────

    /// <summary>
    /// 获取所有已注册服务的摘要信息（用于系统提示词和前端展示）
    /// 不包含详细 schema，仅包含服务名和工具名列表
    /// </summary>
    public List<McpServerSummary> GetServerSummaries()
    {
        return _configs.Values.Select(entry =>
        {
            var status = _serverStatus.GetValueOrDefault(entry.Name, McpServerStatus.Idle);
            var tools = _serverTools.GetValueOrDefault(entry.Name, new List<McpToolDefinition>());
            return new McpServerSummary
            {
                Name = entry.Name,
                Description = entry.Description,
                Status = status,
                ToolCount = tools.Count,
                ToolNames = tools.Select(t => t.Name).ToList(),
                Enabled = entry.Enabled
            };
        }).ToList();
    }

    /// <summary>
    /// 激活指定服务（AI 选择后调用），启动进程并返回完整工具定义
    /// </summary>
    public async Task<List<McpToolDefinition>> ActivateServerAsync(string serverName)
    {
        LocalLogger.Info($"ActivateServerAsync: {serverName}");
        await EnsureServerRunningAsync(serverName);
        _activatedServers.Add(serverName);
        LocalLogger.Info($"Activated server: {serverName}");
        return _serverTools.GetValueOrDefault(serverName, new List<McpToolDefinition>());
    }

    /// <summary>
    /// 批量激活多个服务
    /// </summary>
    public async Task<List<McpToolDefinition>> ActivateServersAsync(IEnumerable<string> serverNames)
    {
        LocalLogger.Info($"ActivateServersAsync requested: {string.Join(",", serverNames)}");
        var allTools = new List<McpToolDefinition>();
        foreach (var name in serverNames)
        {
            try
            {
                var tools = await ActivateServerAsync(name);
                allTools.AddRange(tools);
            }
            catch (Exception ex)
            {
                LocalLogger.Error($"Failed to activate server {name}", ex);
                Debug.WriteLine($"[McpManager] Failed to activate '{name}': {ex.Message}");
            }
        }
        LocalLogger.Info($"ActivateServersAsync done. toolCount={allTools.Count}");
        return allTools;
    }

    /// <summary>
    /// 获取当前对话中已激活的所有工具定义
    /// </summary>
    public List<McpToolDefinition> GetActivatedTools()
    {
        return _activatedServers
            .SelectMany(name => _serverTools.GetValueOrDefault(name, new List<McpToolDefinition>()))
            .ToList();
    }

    /// <summary>
    /// 重置当前对话的激活状态（新对话时调用）
    /// </summary>
    public void ResetActivation()
    {
        _activatedServers.Clear();
    }

    /// <summary>
    /// 检查某个服务是否已激活
    /// </summary>
    public bool IsServerActivated(string serverName) => _activatedServers.Contains(serverName);

    /// <summary>
    /// 获取工具所属的 MCP 服务名称（用于审计日志）
    /// </summary>
    public string? GetServerNameForTool(string toolName)
    {
        return _activatedServers
            .FirstOrDefault(name => _serverTools.GetValueOrDefault(name, new List<McpToolDefinition>())
                .Any(t => t.Name == toolName));
    }

    // ─── 统一请求代理 ───────────────────────────────────────

    /// <summary>
    /// 调用工具。自动路由到拥有该工具的 MCP 服务。
    /// 仅允许调用当前对话已激活服务中的工具。
    /// </summary>
    public async Task<string> CallToolAsync(string toolName, string argumentsJson, CancellationToken ct = default)
    {
        LocalLogger.Info($"CallToolAsync name={toolName}, argsLen={argumentsJson?.Length ?? 0}");
        LocalLogger.Debug($"CallToolAsync argsPreview name={toolName}, args={LocalLogger.Preview(argumentsJson, 1200)}");
        // 只在当前对话已激活的服务中查找工具，保证两阶段激活策略
        string? serverName = _activatedServers
            .FirstOrDefault(name => _serverTools.GetValueOrDefault(name, new List<McpToolDefinition>())
                .Any(t => t.Name == toolName));

        if (serverName == null)
        {
            LocalLogger.Warn($"Tool not available in activated services: {toolName}");
            throw new Exception($"Tool '{toolName}' is not available in currently activated MCP services. Activate the required service with select_tools first.");
        }

        if (!_connections.TryGetValue(serverName, out var connection) || connection.Process.HasExited)
        {
            await EnsureServerRunningAsync(serverName);
            connection = _connections[serverName];
        }

        LocalLogger.Info($"Tool routed to server={serverName}");

        var arguments = JsonSerializer.Deserialize<Dictionary<string, object>>(argumentsJson)
                        ?? new Dictionary<string, object>();
        LocalLogger.Debug($"CallToolAsync parsedArgsKeys name={toolName}, keys=[{string.Join(",", arguments.Keys)}]");

        var request = new JsonRpcRequest
        {
            Method = "tools/call",
            Params = new Dictionary<string, object>
            {
                ["name"] = toolName,
                ["arguments"] = arguments
            }
        };

        var response = await SendRequestAsync(connection, request, ct);
        LocalLogger.Debug($"CallToolAsync rawResponsePreview name={toolName}, response={LocalLogger.Preview(response.GetRawText(), 1500)}");

        // Extract content
        if (response.TryGetProperty("content", out var content))
        {
            var sb = new StringBuilder();
            foreach (var item in content.EnumerateArray())
            {
                if (item.TryGetProperty("text", out var text))
                {
                    sb.AppendLine(text.GetString());
                }
            }

            var isError = response.TryGetProperty("isError", out var errVal) && errVal.GetBoolean();
            var result = sb.ToString().TrimEnd();
            LocalLogger.Debug($"CallToolAsync contentPreview name={toolName}, isError={isError}, resultPreview={LocalLogger.Preview(result, 1500)}");
            if (isError) throw new Exception(result);
            LocalLogger.Info($"CallToolAsync success name={toolName}, resultLen={result.Length}");
            return result;
        }

        LocalLogger.Info($"CallToolAsync raw result name={toolName}");
        return response.GetRawText();
    }

    // ─── 生成系统提示词片段 ─────────────────────────────────

    /// <summary>
    /// 生成描述可用 MCP 服务的系统提示词片段
    /// 只包含服务名和简要描述，不包含工具参数 schema
    /// </summary>
    public string GenerateToolSummaryPrompt()
    {
        var sb = new StringBuilder();
        sb.AppendLine("你可以使用以下工具服务来帮助用户。使用前需要先调用 select_tools 激活对应的工具服务。");
        sb.AppendLine();

        foreach (var entry in _configs.Values.Where(e => e.Enabled))
        {
            var status = _serverStatus.GetValueOrDefault(entry.Name, McpServerStatus.Idle);
            var tools = _serverTools.GetValueOrDefault(entry.Name, new List<McpToolDefinition>());
            var activated = _activatedServers.Contains(entry.Name);

            sb.AppendLine($"【{entry.Name}】{entry.Description}");
            if (tools.Count > 0)
            {
                sb.Append("  工具: ");
                sb.AppendLine(string.Join(", ", tools.Select(t => $"{t.Name}({t.Description})")));
            }
            if (activated) sb.AppendLine("  ✓ 已激活");
            sb.AppendLine();
        }

        sb.AppendLine("激活流程：");
        sb.AppendLine("1. 分析用户需求，决定需要使用哪些工具服务");
        sb.AppendLine("2. 调用 select_tools 激活对应服务（可一次激活多个）");
        sb.AppendLine("3. 激活后即可使用服务中的具体工具");
        sb.AppendLine("4. 已激活的服务无需重复激活");
        sb.AppendLine("5. 文档正文提取/转换任务（PDF、Word、Excel、PPT）优先使用 office-automation，不要先走 file_preview/file_attributes/powershell");
        sb.AppendLine("6. 优先使用非视觉工具（文件系统/文档处理/结构化工具）。图像识别、截图分析、OCR 仅在其他路径不可行时作为兜底");

        return sb.ToString();
    }

    // ─── 底层进程管理 & JSON-RPC ─────────────────────────────

    private Task<McpServerConnection> StartServerProcessAsync(McpServerEntry entry)
    {
        var args = entry.Args.Select(a => a.Replace("${basePath}", _basePath)).ToList();
        LocalLogger.Info($"StartServerProcessAsync name={entry.Name}, command={entry.Command}, args={string.Join(" ", args)}");

        var psi = new ProcessStartInfo
        {
            FileName = entry.Command,
            Arguments = string.Join(" ", args.Select(a => $"\"{a}\"")),
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
            WorkingDirectory = _basePath
        };

        if (entry.Env != null)
        {
            foreach (var kv in entry.Env)
                psi.EnvironmentVariables[kv.Key] = kv.Value;
        }

        var process = Process.Start(psi)
            ?? throw new Exception($"Failed to start process for MCP server '{entry.Name}'");

        var connection = new McpServerConnection
        {
            Name = entry.Name,
            Process = process,
            Entry = entry
        };

        // stderr reader for diagnostics
        _ = Task.Run(async () =>
        {
            try
            {
                while (!process.HasExited)
                {
                    var line = await process.StandardError.ReadLineAsync();
                    if (line != null)
                    {
                        LocalLogger.Warn($"[MCP:{entry.Name}:stderr] {line}");
                        Debug.WriteLine($"[MCP:{entry.Name}:stderr] {line}");
                    }
                }
            }
            catch { }
        });

        return Task.FromResult(connection);
    }

    private async Task InitializeProtocolAsync(McpServerConnection connection)
    {
        var request = new JsonRpcRequest
        {
            Method = "initialize",
            Params = new Dictionary<string, object>
            {
                ["protocolVersion"] = "2024-11-05",
                ["capabilities"] = new Dictionary<string, object>(),
                ["clientInfo"] = new Dictionary<string, object>
                {
                    ["name"] = "AIChat",
                    ["version"] = "1.0.0"
                }
            }
        };

        await SendRequestAsync(connection, request);

        var notification = new JsonRpcNotification { Method = "notifications/initialized" };
        await SendNotificationAsync(connection, notification);
    }

    private async Task<List<McpToolDefinition>> FetchToolListAsync(McpServerConnection connection)
    {
        var request = new JsonRpcRequest
        {
            Method = "tools/list",
            Params = new Dictionary<string, object>()
        };
        var response = await SendRequestAsync(connection, request);
        var tools = new List<McpToolDefinition>();

        if (response.TryGetProperty("tools", out var toolsArray))
        {
            foreach (var tool in toolsArray.EnumerateArray())
            {
                tools.Add(new McpToolDefinition
                {
                    Name = tool.GetProperty("name").GetString() ?? "",
                    Description = tool.TryGetProperty("description", out var desc) ? desc.GetString() ?? "" : "",
                    InputSchema = tool.TryGetProperty("inputSchema", out var schema)
                        ? JsonSerializer.Deserialize<object>(schema.GetRawText())
                        : null,
                    ServerName = connection.Name
                });
            }
        }

        LocalLogger.Info($"FetchToolListAsync server={connection.Name}, toolCount={tools.Count}");

        return tools;
    }

    private async Task<JsonElement> SendRequestAsync(McpServerConnection conn, JsonRpcRequest request,
        CancellationToken ct = default)
    {
        int id = Interlocked.Increment(ref conn.RequestId);
        var jsonRequest = new Dictionary<string, object?>
        {
            ["jsonrpc"] = "2.0",
            ["id"] = id,
            ["method"] = request.Method
        };

        if (request.Params != null)
        {
            jsonRequest["params"] = request.Params;
        }

        var json = JsonSerializer.Serialize(jsonRequest, new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase
        });
        LocalLogger.Debug($"SendRequestAsync requestPreview server={conn.Name}, method={request.Method}, id={id}, payload={LocalLogger.Preview(json, 1500)}");

        var tcs = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        conn.PendingRequests[id] = tcs;
        EnsureReaderStarted(conn);

        await conn.WriteSemaphore.WaitAsync(ct);
        try
        {
            await conn.Process.StandardInput.WriteLineAsync(json);
            await conn.Process.StandardInput.FlushAsync();
        }
        catch
        {
            conn.PendingRequests.TryRemove(id, out _);
            throw;
        }
        finally
        {
            conn.WriteSemaphore.Release();
        }

        var timeout = GetTimeoutForMethod(request.Method);
        LocalLogger.Info($"SendRequestAsync wait server={conn.Name}, method={request.Method}, id={id}, timeoutSec={timeout.TotalSeconds}");

        using var timeoutCts = new CancellationTokenSource(timeout);
        using var timeoutCtr = timeoutCts.Token.Register(() =>
        {
            if (conn.PendingRequests.TryRemove(id, out var pending))
            {
                pending.TrySetException(new TimeoutException($"MCP request timeout. server={conn.Name}, method={request.Method}, timeout={timeout.TotalSeconds}s"));
            }
        });
        using var cancelCtr = ct.Register(() =>
        {
            if (conn.PendingRequests.TryRemove(id, out var pending))
            {
                pending.TrySetCanceled(ct);
            }
        });

        var result = await tcs.Task;
        LocalLogger.Info($"SendRequestAsync done server={conn.Name}, method={request.Method}, id={id}");
        LocalLogger.Debug($"SendRequestAsync responsePreview server={conn.Name}, method={request.Method}, id={id}, payload={LocalLogger.Preview(result.GetRawText(), 1500)}");
        return result;
    }

    private static TimeSpan GetTimeoutForMethod(string? method)
    {
        return method switch
        {
            "initialize" => InitRequestTimeout,
            "tools/list" => ToolListRequestTimeout,
            "tools/call" => ToolCallRequestTimeout,
            _ => DefaultRequestTimeout
        };
    }

    private async Task SendNotificationAsync(McpServerConnection conn, JsonRpcNotification notification)
    {
        var jsonNotification = new Dictionary<string, object?>
        {
            ["jsonrpc"] = "2.0",
            ["method"] = notification.Method,
            ["params"] = notification.Params
        };

        var json = JsonSerializer.Serialize(jsonNotification, new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase
        });

        await conn.WriteSemaphore.WaitAsync();
        try
        {
            await conn.Process.StandardInput.WriteLineAsync(json);
            await conn.Process.StandardInput.FlushAsync();
        }
        finally
        {
            conn.WriteSemaphore.Release();
        }
    }

    private void EnsureReaderStarted(McpServerConnection conn)
    {
        if (conn.ReaderStarted) return;
        conn.ReaderStarted = true;

        _ = Task.Run(async () =>
        {
            try
            {
                while (!conn.Process.HasExited)
                {
                    var line = await conn.Process.StandardOutput.ReadLineAsync();
                    if (line == null) break;
                    LocalLogger.Debug($"[MCP:{conn.Name}:stdout] linePreview={LocalLogger.Preview(line, 1500)}");

                    try
                    {
                        using var doc = JsonDocument.Parse(line);
                        var root = doc.RootElement;

                        if (root.TryGetProperty("id", out var idProp) && idProp.ValueKind == JsonValueKind.Number)
                        {
                            int responseId = idProp.GetInt32();
                            if (conn.PendingRequests.TryRemove(responseId, out var tcs))
                            {
                                if (root.TryGetProperty("error", out var error))
                                {
                                    var errMsg = error.TryGetProperty("message", out var msg)
                                        ? msg.GetString() ?? "Unknown error"
                                        : "Unknown error";
                                    tcs.TrySetException(new Exception($"MCP error: {errMsg}"));
                                }
                                else if (root.TryGetProperty("result", out var result))
                                {
                                    tcs.TrySetResult(result.Clone());
                                }
                                else
                                {
                                    tcs.TrySetResult(default);
                                }
                            }
                        }
                    }
                    catch (JsonException ex)
                    {
                        LocalLogger.Warn($"[MCP:{conn.Name}] JSON parse error linePreview={LocalLogger.Preview(line, 400)}");
                        Debug.WriteLine($"[MCP:{conn.Name}] JSON parse error: {ex.Message}");
                    }
                }
            }
            catch (Exception ex)
            {
                Debug.WriteLine($"[MCP:{conn.Name}] Reader error: {ex.Message}");
            }
            finally
            {
                // Process exited — update status and fail pending requests
                _serverStatus[conn.Name] = McpServerStatus.Stopped;
                foreach (var pending in conn.PendingRequests)
                {
                    if (conn.PendingRequests.TryRemove(pending.Key, out var tcs))
                    {
                        tcs.TrySetException(new Exception($"MCP server '{conn.Name}' process exited before responding."));
                    }
                }
                LocalLogger.Warn($"MCP reader ended. server={conn.Name}, processExited={conn.Process.HasExited}");

                // Auto-reconnect if server was activated and not intentionally disposed
                if (!_disposed && _activatedServers.Contains(conn.Name))
                {
                    _ = Task.Run(() => TryAutoReconnectAsync(conn.Name));
                }
            }
        });
    }

    private static void KillConnection(McpServerConnection conn)
    {
        try
        {
            if (!conn.Process.HasExited)
            {
                try { conn.Process.StandardInput.Close(); } catch { }
                conn.Process.Kill(entireProcessTree: true);
                conn.Process.WaitForExit(500);
            }
            conn.Process.Dispose();
            conn.WriteSemaphore.Dispose();
        }
        catch { }
    }

    /// <summary>
    /// Attempt to auto-reconnect a crashed MCP server with exponential backoff.
    /// </summary>
    private async Task TryAutoReconnectAsync(string serverName)
    {
        if (_disposed) return;

        var count = _crashCounts.AddOrUpdate(serverName, 1, (_, old) => old + 1);

        if (count > MaxAutoRestartRetries)
        {
            LocalLogger.Error($"Auto-reconnect: {serverName} crashed {count} times, giving up.");
            _serverStatus[serverName] = McpServerStatus.Error;
            return;
        }

        var delayMs = (int)Math.Pow(2, count) * 1000; // 2s, 4s, 8s
        LocalLogger.Warn($"Auto-reconnect: {serverName} crashed (attempt {count}/{MaxAutoRestartRetries}), retrying in {delayMs}ms...");
        _serverStatus[serverName] = McpServerStatus.Starting;

        await Task.Delay(delayMs);
        if (_disposed) return;

        try
        {
            // Clean up old connection first
            if (_connections.TryGetValue(serverName, out var oldConn))
            {
                _connections.Remove(serverName);
                KillConnection(oldConn);
            }

            await EnsureServerRunningAsync(serverName);
            LocalLogger.Info($"Auto-reconnect: {serverName} successfully restarted.");
        }
        catch (Exception ex)
        {
            LocalLogger.Error($"Auto-reconnect: {serverName} restart failed.", ex);
            _serverStatus[serverName] = McpServerStatus.Error;
        }
    }

    public void Dispose()
    {
        _disposed = true;
        LocalLogger.Warn("McpManagerService Dispose start.");
        foreach (var conn in _connections.Values)
            KillConnection(conn);
        _connections.Clear();
        _serverTools.Clear();
        _activatedServers.Clear();
        _startLock.Dispose();
        LocalLogger.Warn("McpManagerService Dispose done.");
    }

    // ─── 内部类型 ────────────────────────────────────────────

    private class McpServerConnection
    {
        public string Name { get; set; } = "";
        public Process Process { get; set; } = null!;
        public McpServerEntry Entry { get; set; } = null!;
        public int RequestId;
        public ConcurrentDictionary<int, TaskCompletionSource<JsonElement>> PendingRequests = new();
        public SemaphoreSlim WriteSemaphore = new(1, 1);
        public bool ReaderStarted;
    }

    private class JsonRpcRequest
    {
        public string Method { get; set; } = "";
        public object? Params { get; set; }
    }

    private class JsonRpcNotification
    {
        public string Method { get; set; } = "";
        public object? Params { get; set; }
    }
}
