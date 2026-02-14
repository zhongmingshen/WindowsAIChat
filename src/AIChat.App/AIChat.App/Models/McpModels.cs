using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace AIChat.App.Models;

public class McpServerConfig
{
    [JsonPropertyName("servers")]
    public List<McpServerEntry> Servers { get; set; } = new();
}

public class McpServerEntry
{
    [JsonPropertyName("name")]
    public string Name { get; set; } = "";

    [JsonPropertyName("description")]
    public string Description { get; set; } = "";

    [JsonPropertyName("command")]
    public string Command { get; set; } = "node";

    [JsonPropertyName("args")]
    public List<string> Args { get; set; } = new();

    [JsonPropertyName("env")]
    public Dictionary<string, string>? Env { get; set; }

    [JsonPropertyName("enabled")]
    public bool Enabled { get; set; } = true;

    /// <summary>
    /// 是否在启动时自动连接（false = 懒加载，用到时才启动）
    /// </summary>
    [JsonPropertyName("autoStart")]
    public bool AutoStart { get; set; } = false;
}

public class McpToolDefinition
{
    [JsonPropertyName("name")]
    public string Name { get; set; } = "";

    [JsonPropertyName("description")]
    public string Description { get; set; } = "";

    [JsonPropertyName("inputSchema")]
    public object? InputSchema { get; set; }

    /// <summary>Which MCP server provides this tool</summary>
    [JsonIgnore]
    public string ServerName { get; set; } = "";
}

/// <summary>
/// MCP 服务的运行时状态
/// </summary>
[JsonConverter(typeof(JsonStringEnumConverter))]
public enum McpServerStatus
{
    /// <summary>已配置但未启动</summary>
    Idle,
    /// <summary>正在启动</summary>
    Starting,
    /// <summary>运行中</summary>
    Running,
    /// <summary>已停止</summary>
    Stopped,
    /// <summary>启动失败</summary>
    Error,
    /// <summary>已禁用</summary>
    Disabled
}

/// <summary>
/// MCP 服务摘要信息（用于 AI 选择和前端展示）
/// </summary>
public class McpServerSummary
{
    public string Name { get; set; } = "";
    public string Description { get; set; } = "";
    public McpServerStatus Status { get; set; }
    public int ToolCount { get; set; }
    public List<string> ToolNames { get; set; } = new();
    public bool Enabled { get; set; }
}
