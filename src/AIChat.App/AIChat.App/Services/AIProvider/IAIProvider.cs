using System.Collections.Generic;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;

namespace AIChat.App.Services.AIProvider;

/// <summary>
/// Abstraction for AI chat providers (DeepSeek, OpenAI, etc.).
/// All providers use OpenAI-compatible API format.
/// </summary>
public interface IAIProvider
{
    /// <summary>
    /// Stream chat completions with tool support.
    /// </summary>
    IAsyncEnumerable<ChatChunk> StreamChatAsync(
        List<ProviderMessage> messages,
        List<ProviderTool>? tools,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Generate a concise conversation title for history display.
    /// </summary>
    Task<string?> GenerateTitleAsync(
        List<ProviderMessage> messages,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Provider display name.
    /// </summary>
    string Name { get; }
}

public class ChatChunk
{
    /// <summary>Text content delta</summary>
    public string? ContentDelta { get; set; }

    /// <summary>Reasoning/thinking content delta (for reasoning models)</summary>
    public string? ReasoningDelta { get; set; }

    /// <summary>Tool calls requested by the model</summary>
    public List<ProviderToolCall>? ToolCalls { get; set; }

    /// <summary>Finish reason: "stop", "tool_calls", etc.</summary>
    public string? FinishReason { get; set; }
}

public class ProviderMessage
{
    public string Role { get; set; } = "user";
    public string? Content { get; set; }

    [JsonPropertyName("reasoning_content")]
    public string? ReasoningContent { get; set; }

    [JsonPropertyName("tool_calls")]
    public List<ProviderToolCall>? ToolCalls { get; set; }

    [JsonPropertyName("tool_call_id")]
    public string? ToolCallId { get; set; }
}

public class ProviderTool
{
    public string Type { get; set; } = "function";
    public ProviderFunction Function { get; set; } = new();
}

public class ProviderFunction
{
    public string Name { get; set; } = "";
    public string Description { get; set; } = "";
    public object? Parameters { get; set; }
}

public class ProviderToolCall
{
    public string Id { get; set; } = "";
    public string Type { get; set; } = "function";
    public ProviderFunctionCall Function { get; set; } = new();
}

public class ProviderFunctionCall
{
    public string Name { get; set; } = "";
    public string Arguments { get; set; } = "";
}
