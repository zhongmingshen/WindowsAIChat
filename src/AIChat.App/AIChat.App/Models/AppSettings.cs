using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace AIChat.App.Models;

public class AppSettings
{
    [JsonPropertyName("ai")]
    public AISettings AI { get; set; } = new();

    [JsonPropertyName("sidebar")]
    public SidebarSettings Sidebar { get; set; } = new();

    [JsonPropertyName("searxng")]
    public SearxngSettings Searxng { get; set; } = new();
}

public class AISettings
{
    [JsonPropertyName("providers")]
    public List<AIProviderConfig> Providers { get; set; } = new()
    {
        new AIProviderConfig
        {
            Name = "DeepSeek",
            BaseUrl = "https://api.deepseek.com",
            ApiKey = "",
            Model = "deepseek-chat",
            IsDefault = true
        }
    };

    [JsonPropertyName("maxToolCallRounds")]
    public int MaxToolCallRounds { get; set; } = 40;

    [JsonPropertyName("systemPromptOverride")]
    public string? SystemPromptOverride { get; set; }

    [JsonPropertyName("vision")]
    public VisionSettings Vision { get; set; } = new();
}

public class VisionSettings
{
    [JsonPropertyName("providerName")]
    public string ProviderName { get; set; } = "GLM Vision";

    [JsonPropertyName("apiBase")]
    public string ApiBase { get; set; } = "https://open.bigmodel.cn/api/paas/v4";

    [JsonPropertyName("apiKey")]
    public string ApiKey { get; set; } = "";

    [JsonPropertyName("model")]
    public string Model { get; set; } = "glm-4.5v";

    [JsonPropertyName("apiPath")]
    public string ApiPath { get; set; } = "/chat/completions";
}

public class AIProviderConfig
{
    [JsonPropertyName("name")]
    public string Name { get; set; } = "";

    [JsonPropertyName("baseUrl")]
    public string BaseUrl { get; set; } = "";

    [JsonPropertyName("apiKey")]
    public string ApiKey { get; set; } = "";

    [JsonPropertyName("model")]
    public string Model { get; set; } = "";

    [JsonPropertyName("isDefault")]
    public bool IsDefault { get; set; }
}

public class SidebarSettings
{
    [JsonPropertyName("width")]
    public int Width { get; set; } = 400;

    [JsonPropertyName("mode")]
    public string Mode { get; set; } = "appbar"; // "appbar" | "floating"

    [JsonPropertyName("monitor")]
    public int Monitor { get; set; } = -1; // -1 = primary, 0-based index

    [JsonPropertyName("theme")]
    public string Theme { get; set; } = "system"; // "light" | "dark" | "system"

    [JsonPropertyName("startWithWindows")]
    public bool StartWithWindows { get; set; }

    [JsonPropertyName("startMinimized")]
    public bool StartMinimized { get; set; }
}

public class SearxngSettings
{
    [JsonPropertyName("url")]
    public string Url { get; set; } = "http://localhost:8888";

    [JsonPropertyName("autoStartDocker")]
    public bool AutoStartDocker { get; set; } = true;
}
