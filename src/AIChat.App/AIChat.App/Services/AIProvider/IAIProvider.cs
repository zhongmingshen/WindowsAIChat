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

    /// <summary>
    /// Message content. Can be a string (text only) or a List&lt;object&gt; (multimodal content parts).
    /// When multimodal, each element is a Dictionary with {type, text} or {type, image_url: {url}}.
    /// </summary>
    public object? Content { get; set; }

    [JsonPropertyName("reasoning_content")]
    public string? ReasoningContent { get; set; }

    [JsonPropertyName("tool_calls")]
    public List<ProviderToolCall>? ToolCalls { get; set; }

    [JsonPropertyName("tool_call_id")]
    public string? ToolCallId { get; set; }

    /// <summary>
    /// Helper to build multimodal content with text and images.
    /// </summary>
    public static object BuildMultimodalContent(string text, List<ImageAttachment> images)
    {
        var parts = new List<object>();
        if (!string.IsNullOrEmpty(text))
        {
            parts.Add(new Dictionary<string, object> { ["type"] = "text", ["text"] = text });
        }
        foreach (var img in images)
        {
            var dataUrl = img.Data.StartsWith("data:")
                ? img.Data
                : $"data:{img.MimeType};base64,{img.Data}";
            parts.Add(new Dictionary<string, object>
            {
                ["type"] = "image_url",
                ["image_url"] = new Dictionary<string, string> { ["url"] = dataUrl }
            });
        }
        return parts;
    }
}

/// <summary>
/// Image attachment for multimodal messages.
/// </summary>
public class ImageAttachment
{
    [JsonPropertyName("data")]
    public string Data { get; set; } = ""; // base64 data (without data: prefix)

    [JsonPropertyName("mimeType")]
    public string MimeType { get; set; } = "image/png";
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
