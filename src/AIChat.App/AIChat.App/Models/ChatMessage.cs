using System;
using System.Collections.Generic;
using System.Text.Json.Serialization;
using AIChat.App.Services.AIProvider;

namespace AIChat.App.Models;

public class ChatMessage
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = Guid.NewGuid().ToString();

    [JsonPropertyName("role")]
    public string Role { get; set; } = "user"; // "system" | "user" | "assistant" | "tool"

    [JsonPropertyName("content")]
    public string? Content { get; set; }

    [JsonPropertyName("reasoningContent")]
    public string? ReasoningContent { get; set; }

    [JsonPropertyName("toolCalls")]
    public List<ToolCallInfo>? ToolCalls { get; set; }

    [JsonPropertyName("toolCallId")]
    public string? ToolCallId { get; set; }

    [JsonPropertyName("images")]
    public List<ImageAttachment>? Images { get; set; }

    [JsonPropertyName("timestamp")]
    public DateTime Timestamp { get; set; } = DateTime.UtcNow;
}

public class ToolCallInfo
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = "";

    [JsonPropertyName("name")]
    public string Name { get; set; } = "";

    [JsonPropertyName("arguments")]
    public string Arguments { get; set; } = "{}";

    [JsonPropertyName("result")]
    public string? Result { get; set; }

    [JsonPropertyName("isError")]
    public bool IsError { get; set; }

    [JsonPropertyName("status")]
    public string Status { get; set; } = "pending"; // "pending" | "running" | "success" | "error"
}

public class Conversation
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = Guid.NewGuid().ToString();

    [JsonPropertyName("title")]
    public string Title { get; set; } = "新对话";

    [JsonPropertyName("messages")]
    public List<ChatMessage> Messages { get; set; } = new();

    [JsonPropertyName("createdAt")]
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    [JsonPropertyName("updatedAt")]
    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
}
