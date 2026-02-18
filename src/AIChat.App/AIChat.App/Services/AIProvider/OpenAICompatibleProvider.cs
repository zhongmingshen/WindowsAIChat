using System;
using System.Collections.Generic;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;
using AIChat.App.Models;

namespace AIChat.App.Services.AIProvider;

/// <summary>
/// OpenAI-compatible API provider. Works with DeepSeek, OpenAI, and any compatible endpoint.
/// Supports streaming (SSE) and function/tool calling.
/// </summary>
public class OpenAICompatibleProvider : IAIProvider, IDisposable
{
    private readonly HttpClient _httpClient;
    private readonly AIProviderConfig _config;

    public string Name => _config.Name;

    public OpenAICompatibleProvider(AIProviderConfig config)
    {
        _config = config;
        LocalLogger.Info($"OpenAICompatibleProvider init name={config.Name}, baseUrl={config.BaseUrl}, model={config.Model}");
        _httpClient = new HttpClient
        {
            BaseAddress = new Uri(config.BaseUrl.TrimEnd('/') + "/"),
            Timeout = TimeSpan.FromMinutes(5)
        };
        _httpClient.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", config.ApiKey);
    }

    public async IAsyncEnumerable<ChatChunk> StreamChatAsync(
        List<ProviderMessage> messages,
        List<ProviderTool>? tools,
        [EnumeratorCancellation] CancellationToken cancellationToken = default)
    {
        LocalLogger.Info($"StreamChatAsync start model={_config.Model}, messageCount={messages.Count}, toolCount={tools?.Count ?? 0}");
        var requestMessages = PrepareMessagesForRequest(messages);
        var requestBody = new Dictionary<string, object>
        {
            ["model"] = _config.Model,
            ["messages"] = requestMessages,
            ["stream"] = true
        };

        if (tools != null && tools.Count > 0)
        {
            requestBody["tools"] = tools;
        }

        var jsonContent = JsonSerializer.Serialize(requestBody, new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
        });

        var request = new HttpRequestMessage(HttpMethod.Post, "v1/chat/completions")
        {
            Content = new StringContent(jsonContent, Encoding.UTF8, "application/json")
        };

        var response = await _httpClient.SendAsync(request,
            HttpCompletionOption.ResponseHeadersRead, cancellationToken);

        LocalLogger.Info($"StreamChatAsync response status={(int)response.StatusCode} {response.StatusCode}");
        if (!response.IsSuccessStatusCode)
        {
            var errorBody = await response.Content.ReadAsStringAsync(cancellationToken);
            var snippet = errorBody.Length > 4000 ? errorBody[..4000] + "...<truncated>" : errorBody;
            LocalLogger.Error($"StreamChatAsync non-success status={(int)response.StatusCode} {response.StatusCode}; body={snippet}");
            throw new HttpRequestException($"Response status code does not indicate success: {(int)response.StatusCode} ({response.StatusCode}). Body: {snippet}");
        }

        using var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
        using var reader = new StreamReader(stream);

        // Track partial tool calls across chunks
        var toolCallAccumulator = new Dictionary<int, ProviderToolCall>();

        while (!reader.EndOfStream && !cancellationToken.IsCancellationRequested)
        {
            var line = await reader.ReadLineAsync(cancellationToken);

            if (string.IsNullOrWhiteSpace(line)) continue;
            if (!line.StartsWith("data: ")) continue;

            var data = line.Substring(6).Trim();
            if (data == "[DONE]")
            {
                LocalLogger.Info("StreamChatAsync got [DONE].");
                // Emit accumulated tool calls if any
                if (toolCallAccumulator.Count > 0)
                {
                    LocalLogger.Info($"StreamChatAsync emitting accumulated tool calls count={toolCallAccumulator.Count}");
                    yield return new ChatChunk
                    {
                        ToolCalls = new List<ProviderToolCall>(toolCallAccumulator.Values),
                        FinishReason = "tool_calls"
                    };
                    toolCallAccumulator.Clear();
                }
                yield break;
            }

            ChatChunk? chunk = null;
            try
            {
                using var doc = JsonDocument.Parse(data);
                var root = doc.RootElement;
                var choices = root.GetProperty("choices");

                if (choices.GetArrayLength() == 0) continue;

                var choice = choices[0];
                var delta = choice.GetProperty("delta");
                string? finishReason = null;

                if (choice.TryGetProperty("finish_reason", out var fr) && fr.ValueKind != JsonValueKind.Null)
                {
                    finishReason = fr.GetString();
                }

                // Content delta
                string? contentDelta = null;
                if (delta.TryGetProperty("content", out var content) && content.ValueKind != JsonValueKind.Null)
                {
                    contentDelta = content.GetString();
                }

                // Reasoning delta (provider-specific fields)
                string? reasoningDelta = null;
                if (delta.TryGetProperty("reasoning_content", out var reasoningContent) &&
                    reasoningContent.ValueKind != JsonValueKind.Null)
                {
                    reasoningDelta = reasoningContent.GetString();
                }
                else if (delta.TryGetProperty("reasoning", out var reasoning) &&
                         reasoning.ValueKind != JsonValueKind.Null)
                {
                    reasoningDelta = reasoning.GetString();
                }

                // Tool calls delta (streamed incrementally)
                if (delta.TryGetProperty("tool_calls", out var toolCalls))
                {
                    foreach (var tc in toolCalls.EnumerateArray())
                    {
                        int index = tc.GetProperty("index").GetInt32();

                        if (!toolCallAccumulator.ContainsKey(index))
                        {
                            toolCallAccumulator[index] = new ProviderToolCall
                            {
                                Id = tc.TryGetProperty("id", out var idProp) ? idProp.GetString() ?? "" : "",
                                Function = new ProviderFunctionCall()
                            };
                        }

                        var existing = toolCallAccumulator[index];

                        if (tc.TryGetProperty("id", out var idVal) && idVal.ValueKind != JsonValueKind.Null)
                        {
                            var id = idVal.GetString();
                            if (!string.IsNullOrEmpty(id)) existing.Id = id;
                        }

                        if (tc.TryGetProperty("function", out var fn))
                        {
                            if (fn.TryGetProperty("name", out var name) && name.ValueKind != JsonValueKind.Null)
                            {
                                existing.Function.Name += name.GetString();
                            }
                            if (fn.TryGetProperty("arguments", out var args) && args.ValueKind != JsonValueKind.Null)
                            {
                                existing.Function.Arguments += args.GetString();
                            }
                        }
                    }
                }

                if (finishReason == "tool_calls" && toolCallAccumulator.Count > 0)
                {
                    LocalLogger.Info($"StreamChatAsync finishReason=tool_calls, count={toolCallAccumulator.Count}");
                    chunk = new ChatChunk
                    {
                        ContentDelta = contentDelta,
                        ReasoningDelta = reasoningDelta,
                        ToolCalls = new List<ProviderToolCall>(toolCallAccumulator.Values),
                        FinishReason = finishReason
                    };
                    toolCallAccumulator.Clear();
                }
                else if (contentDelta != null || reasoningDelta != null || finishReason != null)
                {
                    if (finishReason != null)
                    {
                        LocalLogger.Info($"StreamChatAsync finishReason={finishReason}");
                    }
                    chunk = new ChatChunk
                    {
                        ContentDelta = contentDelta,
                        ReasoningDelta = reasoningDelta,
                        FinishReason = finishReason
                    };
                }
            }
            catch (JsonException ex)
            {
                LocalLogger.Error($"SSE parse error data={data}", ex);
                System.Diagnostics.Debug.WriteLine($"SSE parse error: {ex.Message} data={data}");
            }

            if (chunk != null)
            {
                yield return chunk;
            }
        }
    }

    private List<ProviderMessage> PrepareMessagesForRequest(List<ProviderMessage> messages)
    {
        var result = new List<ProviderMessage>(messages.Count);
        var enforceReasoningForToolCalls =
            !string.IsNullOrWhiteSpace(_config.Model) &&
            _config.Model.Contains("deepseek-reasoner", StringComparison.OrdinalIgnoreCase);

        var patchedCount = 0;

        foreach (var msg in messages)
        {
            var cloned = new ProviderMessage
            {
                Role = msg.Role,
                Content = msg.Content,
                ReasoningContent = msg.ReasoningContent,
                ToolCalls = msg.ToolCalls,
                ToolCallId = msg.ToolCallId
            };

            if (enforceReasoningForToolCalls &&
                string.Equals(cloned.Role, "assistant", StringComparison.OrdinalIgnoreCase) &&
                cloned.ToolCalls is { Count: > 0 } &&
                cloned.ReasoningContent == null)
            {
                cloned.ReasoningContent = string.Empty;
                patchedCount++;
            }

            result.Add(cloned);
        }

        if (patchedCount > 0)
        {
            LocalLogger.Info($"PrepareMessagesForRequest patched reasoning_content for assistant tool-calls. patched={patchedCount}");
        }

        return result;
    }

    public async Task<string?> GenerateTitleAsync(
        List<ProviderMessage> messages,
        CancellationToken cancellationToken = default)
    {
        if (messages == null || messages.Count == 0) return null;

        var promptParts = new List<string>();
        foreach (var msg in messages)
        {
            if (msg.Content == null) continue;
            if (msg.Role != "user" && msg.Role != "assistant") continue;

            // Content can be string or List<object> (multimodal); extract text only
            var contentStr = msg.Content is string s ? s : null;
            if (contentStr == null && msg.Content is System.Collections.IEnumerable parts)
            {
                // Multimodal content: extract text parts
                foreach (var part in parts)
                {
                    if (part is Dictionary<string, object> dict && dict.TryGetValue("text", out var textVal))
                    {
                        contentStr = textVal?.ToString();
                        break;
                    }
                }
            }

            if (string.IsNullOrWhiteSpace(contentStr)) continue;
            var content = contentStr.Trim();
            if (content.Length > 400) content = content[..400];
            promptParts.Add($"{msg.Role}: {content}");
            if (promptParts.Count >= 4) break;
        }

        if (promptParts.Count == 0) return null;

        var titleMessages = new List<Dictionary<string, string>>
        {
            new()
            {
                ["role"] = "system",
                ["content"] = "你是对话标题生成器。请基于对话内容返回一个简短中文标题，8到18个字，不要标点，不要引号，不要解释。"
            },
            new()
            {
                ["role"] = "user",
                ["content"] = string.Join("\n", promptParts)
            }
        };

        var requestBody = new Dictionary<string, object>
        {
            ["model"] = _config.Model,
            ["messages"] = titleMessages,
            ["stream"] = false,
            ["temperature"] = 0.2,
            ["max_tokens"] = 48
        };

        var jsonContent = JsonSerializer.Serialize(requestBody, new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
        });

        using var request = new HttpRequestMessage(HttpMethod.Post, "v1/chat/completions")
        {
            Content = new StringContent(jsonContent, Encoding.UTF8, "application/json")
        };

        using var response = await _httpClient.SendAsync(request, cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            var body = await response.Content.ReadAsStringAsync(cancellationToken);
            var snippet = body.Length > 1000 ? body[..1000] : body;
            LocalLogger.Warn($"GenerateTitleAsync failed status={(int)response.StatusCode}; body={snippet}");
            return null;
        }

        using var respStream = await response.Content.ReadAsStreamAsync(cancellationToken);
        using var doc = await JsonDocument.ParseAsync(respStream, cancellationToken: cancellationToken);
        var root = doc.RootElement;

        if (!root.TryGetProperty("choices", out var choices) || choices.GetArrayLength() == 0)
        {
            return null;
        }

        var message = choices[0].GetProperty("message");
        string? contentText = null;

        if (message.TryGetProperty("content", out var contentEl))
        {
            if (contentEl.ValueKind == JsonValueKind.String)
            {
                contentText = contentEl.GetString();
            }
            else if (contentEl.ValueKind == JsonValueKind.Array)
            {
                var sb = new StringBuilder();
                foreach (var part in contentEl.EnumerateArray())
                {
                    if (part.ValueKind == JsonValueKind.String)
                    {
                        sb.Append(part.GetString());
                    }
                    else if (part.ValueKind == JsonValueKind.Object &&
                             part.TryGetProperty("text", out var textEl) &&
                             textEl.ValueKind == JsonValueKind.String)
                    {
                        sb.Append(textEl.GetString());
                    }
                }
                contentText = sb.ToString();
            }
        }

        if (string.IsNullOrWhiteSpace(contentText)) return null;

        return contentText.Trim().Trim('"', '\'', '。', '！', '？', '.', ',', '，');
    }

    public void Dispose()
    {
        LocalLogger.Info("OpenAICompatibleProvider dispose.");
        _httpClient.Dispose();
    }
}
