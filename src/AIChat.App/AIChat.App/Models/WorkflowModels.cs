using System;
using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace AIChat.App.Models;

/// <summary>
/// 工作流定义 — 包含名称、描述和操作步骤序列。
/// 持久化为 JSON 文件，存放在 %APPDATA%\AIChat\workflows\ 目录。
/// </summary>
public class Workflow
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..8];

    [JsonPropertyName("name")]
    public string Name { get; set; } = "";

    [JsonPropertyName("description")]
    public string Description { get; set; } = "";

    [JsonPropertyName("steps")]
    public List<WorkflowStep> Steps { get; set; } = new();

    [JsonPropertyName("createdAt")]
    public DateTime CreatedAt { get; set; } = DateTime.Now;

    [JsonPropertyName("lastRunAt")]
    public DateTime? LastRunAt { get; set; }

    [JsonPropertyName("runCount")]
    public int RunCount { get; set; }
}

/// <summary>
/// 工作流中的单个操作步骤。
/// Type 枚举:
///   mouse_click / mouse_dblclick / key_press / key_combo / text_input /
///   wait_window / wait_element / delay
/// </summary>
public class WorkflowStep
{
    /// <summary>步骤类型</summary>
    [JsonPropertyName("type")]
    public string Type { get; set; } = "";

    /// <summary>与上一步的时间间隔（毫秒）</summary>
    [JsonPropertyName("delayMs")]
    public int DelayMs { get; set; }

    // ─── 鼠标操作 ────────────────────────
    [JsonPropertyName("x")]
    public int? X { get; set; }

    [JsonPropertyName("y")]
    public int? Y { get; set; }

    [JsonPropertyName("button")]
    public string? Button { get; set; } // "left" | "right" | "middle"

    // ─── 键盘操作 ────────────────────────
    [JsonPropertyName("key")]
    public string? Key { get; set; }

    [JsonPropertyName("modifiers")]
    public string? Modifiers { get; set; } // "Ctrl+Shift" 等

    [JsonPropertyName("text")]
    public string? Text { get; set; } // 连续文本输入

    // ─── 上下文（用于智能重放）────────────
    [JsonPropertyName("windowTitle")]
    public string? WindowTitle { get; set; }

    [JsonPropertyName("processName")]
    public string? ProcessName { get; set; }

    [JsonPropertyName("uiaElementId")]
    public string? UiaElementId { get; set; }

    // ─── 等待条件 ────────────────────────
    [JsonPropertyName("waitCondition")]
    public string? WaitCondition { get; set; }

    [JsonPropertyName("waitTimeoutMs")]
    public int WaitTimeoutMs { get; set; } = 10000;
}
