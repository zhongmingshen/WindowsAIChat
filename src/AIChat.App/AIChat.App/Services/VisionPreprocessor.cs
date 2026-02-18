using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;
using AIChat.App.Models;
using AIChat.App.Services.AIProvider;

namespace AIChat.App.Services;

public sealed class VisionPreprocessor
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    public async Task<string> AnalyzeAsync(
        VisionSettings vision,
        string userContent,
        List<ImageAttachment> images,
        CancellationToken cancellationToken = default)
    {
        if (images == null || images.Count == 0)
        {
            return string.Empty;
        }

        if (string.IsNullOrWhiteSpace(vision.ApiBase) ||
            string.IsNullOrWhiteSpace(vision.ApiKey) ||
            string.IsNullOrWhiteSpace(vision.Model))
        {
            throw new InvalidOperationException("视觉模型配置不完整，请检查 visionApiBase / visionApiKey / visionModel。");
        }

        var content = ProviderMessage.BuildMultimodalContent(userContent ?? string.Empty, images);
        var requestBody = new Dictionary<string, object>
        {
            ["model"] = vision.Model,
            ["messages"] = new object[]
            {
                new Dictionary<string, object>
                {
                    ["role"] = "user",
                    ["content"] = content
                }
            },
            ["stream"] = false
        };

        var endpoint = BuildEndpoint(vision.ApiBase, vision.ApiPath);
        var payload = JsonSerializer.Serialize(requestBody, JsonOptions);

        using var httpClient = new HttpClient { Timeout = TimeSpan.FromMinutes(2) };
        using var request = new HttpRequestMessage(HttpMethod.Post, endpoint)
        {
            Content = new StringContent(payload, Encoding.UTF8, "application/json")
        };

        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", vision.ApiKey);

        var response = await httpClient.SendAsync(request, cancellationToken);
        var responseBody = await response.Content.ReadAsStringAsync(cancellationToken);

        if (!response.IsSuccessStatusCode)
        {
            var snippet = responseBody.Length > 4000 ? responseBody[..4000] + "...<truncated>" : responseBody;
            throw new HttpRequestException($"Vision preprocess failed: {(int)response.StatusCode} {response.StatusCode}. Body: {snippet}");
        }

        var result = ExtractAssistantContent(responseBody);
        if (string.IsNullOrWhiteSpace(result))
        {
            throw new InvalidOperationException("视觉模型返回为空，无法生成图像上下文。");
        }

        return result;
    }

    private static string BuildEndpoint(string apiBase, string? apiPath)
    {
        if (!Uri.TryCreate(apiBase.Trim(), UriKind.Absolute, out var baseUri))
        {
            throw new InvalidOperationException($"visionApiBase 非法: {apiBase}");
        }

        if (!string.IsNullOrWhiteSpace(apiPath) &&
            Uri.TryCreate(apiPath.Trim(), UriKind.Absolute, out var absolutePathUri))
        {
            return absolutePathUri.ToString();
        }

        var normalizedBase = baseUri.ToString().TrimEnd('/');
        var normalizedPath = string.IsNullOrWhiteSpace(apiPath)
            ? "chat/completions"
            : apiPath.Trim().TrimStart('/');

        return $"{normalizedBase}/{normalizedPath}";
    }

    private static string ExtractAssistantContent(string responseBody)
    {
        using var doc = JsonDocument.Parse(responseBody);
        var root = doc.RootElement;

        if (!root.TryGetProperty("choices", out var choices) || choices.ValueKind != JsonValueKind.Array || choices.GetArrayLength() == 0)
        {
            return string.Empty;
        }

        var firstChoice = choices[0];
        if (!firstChoice.TryGetProperty("message", out var message))
        {
            return string.Empty;
        }

        if (!message.TryGetProperty("content", out var contentElement))
        {
            return string.Empty;
        }

        if (contentElement.ValueKind == JsonValueKind.String)
        {
            return contentElement.GetString() ?? string.Empty;
        }

        if (contentElement.ValueKind == JsonValueKind.Array)
        {
            var parts = new List<string>();
            foreach (var part in contentElement.EnumerateArray())
            {
                if (part.ValueKind != JsonValueKind.Object) continue;
                if (!part.TryGetProperty("type", out var typeEl)) continue;

                var type = typeEl.GetString();
                if (string.Equals(type, "text", StringComparison.OrdinalIgnoreCase) &&
                    part.TryGetProperty("text", out var textEl) &&
                    textEl.ValueKind == JsonValueKind.String)
                {
                    var text = textEl.GetString();
                    if (!string.IsNullOrWhiteSpace(text))
                    {
                        parts.Add(text);
                    }
                }
            }

            return string.Join("\n", parts.Where(p => !string.IsNullOrWhiteSpace(p)));
        }

        return string.Empty;
    }
}
