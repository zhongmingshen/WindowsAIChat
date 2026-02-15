using System;
using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace AIChat.App.Models;

/// <summary>剪贴板历史条目</summary>
public class ClipboardEntry
{
    [JsonPropertyName("id")]
    public int Id { get; set; }

    [JsonPropertyName("content")]
    public string Content { get; set; } = "";

    [JsonPropertyName("contentType")]
    public string ContentType { get; set; } = "text"; // text | image | file | html

    [JsonPropertyName("preview")]
    public string? Preview { get; set; }

    [JsonPropertyName("byteSize")]
    public int ByteSize { get; set; }

    [JsonPropertyName("pinned")]
    public bool Pinned { get; set; }

    [JsonPropertyName("sourceApp")]
    public string? SourceApp { get; set; }

    [JsonPropertyName("createdAt")]
    public DateTime CreatedAt { get; set; }
}

/// <summary>用户偏好记录</summary>
public class UserPreference
{
    [JsonPropertyName("id")]
    public int Id { get; set; }

    [JsonPropertyName("key")]
    public string Key { get; set; } = "";

    [JsonPropertyName("value")]
    public string Value { get; set; } = "";

    [JsonPropertyName("source")]
    public string Source { get; set; } = "learned"; // learned | explicit

    [JsonPropertyName("confidence")]
    public double Confidence { get; set; }

    [JsonPropertyName("usageCount")]
    public int UsageCount { get; set; }

    [JsonPropertyName("createdAt")]
    public DateTime CreatedAt { get; set; }

    [JsonPropertyName("updatedAt")]
    public DateTime UpdatedAt { get; set; }
}

/// <summary>操作日志记录</summary>
public class OperationLog
{
    [JsonPropertyName("id")]
    public int Id { get; set; }

    [JsonPropertyName("toolName")]
    public string ToolName { get; set; } = "";

    [JsonPropertyName("mcpServer")]
    public string McpServer { get; set; } = "";

    [JsonPropertyName("parameters")]
    public string? Parameters { get; set; }

    [JsonPropertyName("resultSummary")]
    public string? ResultSummary { get; set; }

    [JsonPropertyName("riskLevel")]
    public string RiskLevel { get; set; } = "safe"; // safe | system | destructive

    [JsonPropertyName("status")]
    public string Status { get; set; } = "success"; // success | failed | rejected | timeout

    [JsonPropertyName("durationMs")]
    public int? DurationMs { get; set; }

    [JsonPropertyName("conversationId")]
    public string? ConversationId { get; set; }

    [JsonPropertyName("createdAt")]
    public DateTime CreatedAt { get; set; }
}

/// <summary>操作日志统计摘要</summary>
public class LogStats
{
    [JsonPropertyName("todayCount")]
    public int TodayCount { get; set; }

    [JsonPropertyName("weekCount")]
    public int WeekCount { get; set; }

    [JsonPropertyName("riskDistribution")]
    public Dictionary<string, int> RiskDistribution => new()
    {
        ["safe"] = SafeCount,
        ["system"] = SystemCount,
        ["destructive"] = DestructiveCount
    };

    [JsonIgnore]
    public int SafeCount { get; set; }

    [JsonIgnore]
    public int SystemCount { get; set; }

    [JsonIgnore]
    public int DestructiveCount { get; set; }
}
