using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using AIChat.App.Bridge;
using AIChat.App.Models;
using AIChat.App.Services.AIProvider;

namespace AIChat.App.Services;

/// <summary>
/// 聊天编排器——两阶段工具调用模式：
/// 
///   阶段1：AI 收到元工具 select_tools + 各服务的简要描述（无 schema）
///          AI 判断需要哪些工具服务后调用 select_tools 激活
///   
///   阶段2：激活后，编排器将完整工具 schema 注入并继续对话
///          AI 使用实际工具完成任务
/// 
/// 好处：AI 不需要一次性消化所有工具的参数定义，降低 token 消耗和推理负担。
/// </summary>
public class ChatOrchestrator
{
    private readonly IAIProvider _aiProvider;
    private readonly McpManagerService _mcpManager;
    private readonly ConversationManager _conversationManager;
    private readonly WebViewBridge _bridge;
    private readonly int _maxToolRounds;
    private CancellationTokenSource? _currentCts;

    /// <summary>元工具名称——AI 用它来选择想激活的 MCP 服务</summary>
    private const string MetaToolName = "select_tools";

    public ChatOrchestrator(
        IAIProvider aiProvider,
        McpManagerService mcpManager,
        ConversationManager conversationManager,
        WebViewBridge bridge,
        int maxToolRounds = 40)
    {
        _aiProvider = aiProvider;
        _mcpManager = mcpManager;
        _conversationManager = conversationManager;
        _bridge = bridge;
        _maxToolRounds = maxToolRounds;
    }

    /// <summary>
    /// 处理用户发送的消息
    /// </summary>
    public async Task ProcessUserMessageAsync(string userContent)
    {
        _currentCts?.Cancel();
        _currentCts = new CancellationTokenSource();
        var ct = _currentCts.Token;

        try
        {
            LocalLogger.Info($"Chat start. userContentLength={userContent?.Length ?? 0}");
            // 记录用户消息
            var userMessage = new ChatMessage { Role = "user", Content = userContent };
            _conversationManager.AddMessage(userMessage);

            int round = 0;
            var completed = false;
            while (round < _maxToolRounds)
            {
                round++;
                ct.ThrowIfCancellationRequested();
                LocalLogger.Info($"Chat round={round}/{_maxToolRounds}");

                // 构建工具列表：元工具 + 已激活的实际工具
                var tools = BuildToolList();
                LocalLogger.Info($"Round={round}: toolCount={tools.Count}");

                // 构建 API 消息
                var apiMessages = BuildApiMessages();
                LocalLogger.Info($"Round={round}: apiMessageCount={apiMessages.Count}");

                // 流式调用 AI
                var fullContent = "";
                var fullReasoning = "";
                var toolCalls = new List<ProviderToolCall>();
                string? finishReason = null;
                var pendingContent = new StringBuilder();
                var pendingReasoning = new StringBuilder();
                var flushWatch = Stopwatch.StartNew();

                void FlushBridgeChunks(bool force = false)
                {
                    if (!force && flushWatch.ElapsedMilliseconds < 40 &&
                        pendingContent.Length < 160 && pendingReasoning.Length < 160)
                    {
                        return;
                    }

                    if (pendingContent.Length > 0)
                    {
                        _bridge.SendChatChunk(pendingContent.ToString(), false);
                        pendingContent.Clear();
                    }

                    if (pendingReasoning.Length > 0)
                    {
                        _bridge.SendReasoningChunk(pendingReasoning.ToString(), false);
                        pendingReasoning.Clear();
                    }

                    flushWatch.Restart();
                }

                await foreach (var chunk in _aiProvider.StreamChatAsync(apiMessages, tools, ct))
                {
                    if (chunk.ContentDelta != null)
                    {
                        fullContent += chunk.ContentDelta;
                        pendingContent.Append(chunk.ContentDelta);
                    }

                    if (chunk.ReasoningDelta != null)
                    {
                        fullReasoning += chunk.ReasoningDelta;
                        pendingReasoning.Append(chunk.ReasoningDelta);
                    }

                    FlushBridgeChunks();

                    if (chunk.ToolCalls != null)
                    {
                        toolCalls = chunk.ToolCalls;
                        LocalLogger.Info($"Round={round}: toolCalls received count={toolCalls.Count}");
                    }

                    if (chunk.FinishReason != null)
                    {
                        finishReason = chunk.FinishReason;
                        LocalLogger.Info($"Round={round}: finishReason={finishReason}");
                    }
                }

                LocalLogger.Info($"Round={round}: stream end. contentLen={fullContent.Length}, reasoningLen={fullReasoning.Length}, toolCallCount={toolCalls.Count}, finishReason={finishReason ?? "<null>"}");
                FlushBridgeChunks(force: true);

                // ─── 有工具调用 ────────────────────────────
                if (toolCalls.Count > 0)
                {
                    if (!string.IsNullOrEmpty(fullReasoning))
                        _bridge.SendReasoningChunk("", true);

                    if (!string.IsNullOrEmpty(fullContent))
                        _bridge.SendChatChunk("", true);

                    // 记录 assistant 消息
                    var assistantMsg = new ChatMessage
                    {
                        Role = "assistant",
                        Content = string.IsNullOrEmpty(fullContent) ? null : fullContent,
                        ReasoningContent = string.IsNullOrEmpty(fullReasoning) ? null : fullReasoning,
                        ToolCalls = toolCalls.Select(tc => new ToolCallInfo
                        {
                            Id = tc.Id,
                            Name = tc.Function.Name,
                            Arguments = tc.Function.Arguments,
                            Status = "running"
                        }).ToList()
                    };
                    _conversationManager.AddMessage(assistantMsg);

                    // 逐个执行工具调用
                    foreach (var tc in toolCalls)
                    {
                        ct.ThrowIfCancellationRequested();
                        LocalLogger.Info($"Executing tool call id={tc.Id}, name={tc.Function.Name}");

                        // ─── 阶段1：元工具 select_tools ────
                        if (tc.Function.Name == MetaToolName)
                        {
                            _bridge.SendToolStart(tc.Id, MetaToolName, tc.Function.Arguments);
                            var result = await HandleSelectTools(tc);
                            var metaIsError = result.StartsWith("Error", StringComparison.OrdinalIgnoreCase);
                            LocalLogger.Info($"select_tools result. isError={metaIsError}, resultLen={result.Length}");

                            _bridge.SendToolResult(tc.Id, result, metaIsError);

                            UpdateToolCallStatus(assistantMsg, tc.Id, result, metaIsError);

                            _conversationManager.AddMessage(new ChatMessage
                            {
                                Role = "tool",
                                Content = result,
                                ToolCallId = tc.Id
                            });

                            continue;
                        }

                        // ─── 阶段2：实际工具调用 ────────────
                        _bridge.SendToolStart(tc.Id, tc.Function.Name, tc.Function.Arguments);

                        string toolResult;
                        bool isError = false;
                        try
                        {
                            toolResult = await _mcpManager.CallToolAsync(tc.Function.Name, tc.Function.Arguments, ct);
                            LocalLogger.Info($"Tool success name={tc.Function.Name}, resultLen={toolResult.Length}");
                        }
                        catch (Exception ex)
                        {
                            toolResult = $"Error: {ex.Message}";
                            isError = true;
                            LocalLogger.Error($"Tool failed name={tc.Function.Name}", ex);
                        }

                        _bridge.SendToolResult(tc.Id, toolResult, isError);
                        UpdateToolCallStatus(assistantMsg, tc.Id, toolResult, isError);

                        _conversationManager.AddMessage(new ChatMessage
                        {
                            Role = "tool",
                            Content = toolResult,
                            ToolCallId = tc.Id
                        });
                    }

                    continue; // 继续循环——让 AI 处理工具结果
                }

                // ─── 无工具调用——最终回复 ────────────────────
                if (!string.IsNullOrEmpty(fullReasoning))
                    _bridge.SendReasoningChunk("", true);

                _bridge.SendChatChunk("", true);

                if (!string.IsNullOrEmpty(fullContent))
                {
                    _conversationManager.AddMessage(new ChatMessage
                    {
                        Role = "assistant",
                        Content = fullContent,
                        ReasoningContent = string.IsNullOrEmpty(fullReasoning) ? null : fullReasoning
                    });
                }

                var msgId = _conversationManager.Current.Messages.LastOrDefault()?.Id ?? "";
                _bridge.SendChatDone(msgId);
                LocalLogger.Info($"Chat done. messageId={msgId}");
                completed = true;
                break;
            }

            if (!completed)
            {
                var limitMsg = $"已达到最大工具调用轮数（{_maxToolRounds}），为避免循环已停止。请缩小任务范围，或在设置中提高“最大工具调用轮数”后重试。";
                var finalMsg = new ChatMessage
                {
                    Role = "assistant",
                    Content = limitMsg
                };
                _conversationManager.AddMessage(finalMsg);

                _bridge.SendChatChunk("", true);
                _bridge.SendReasoningChunk("", true);
                _bridge.SendChatDone(finalMsg.Id ?? "");
                LocalLogger.Warn($"Chat stopped by max tool rounds limit={_maxToolRounds}.");
            }

            await _conversationManager.SaveCurrentAsync();
            LocalLogger.Info("Conversation saved.");

            await TryGenerateConversationTitleAsync(ct);
        }
        catch (OperationCanceledException)
        {
            LocalLogger.Warn("Chat cancelled.");
            _bridge.Send("chat_cancelled", null);
        }
        catch (Exception ex)
        {
            LocalLogger.Error("Chat orchestration error.", ex);
            _bridge.SendError(ex.Message);
        }
    }

    public void Cancel()
    {
        LocalLogger.Warn("Cancel requested.");
        _currentCts?.Cancel();
    }

    /// <summary>
    /// 新对话时重置 MCP 激活状态
    /// </summary>
    public void ResetForNewChat()
    {
        LocalLogger.Info("ResetForNewChat called.");
        _mcpManager.ResetActivation();
    }

    // ─── 私有方法 ────────────────────────────────────────────

    /// <summary>
    /// 处理 select_tools 元工具调用：激活 AI 选择的 MCP 服务，返回工具详情
    /// </summary>
    private async Task<string> HandleSelectTools(ProviderToolCall tc)
    {
        try
        {
            LocalLogger.Info($"HandleSelectTools args={tc.Function.Arguments}");
            var argsJson = JsonSerializer.Deserialize<JsonElement>(tc.Function.Arguments);
            var servers = new List<string>();

            if (argsJson.TryGetProperty("servers", out var serversArr) && serversArr.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in serversArr.EnumerateArray())
                {
                    var name = item.GetString();
                    if (!string.IsNullOrEmpty(name)) servers.Add(name);
                }
            }

            if (servers.Count == 0)
            {
                LocalLogger.Warn("HandleSelectTools: no servers specified.");
                return "Error: No servers specified. Pass an array of server names.";
            }

            var activatedTools = await _mcpManager.ActivateServersAsync(servers);
            var activatedServers = servers.Where(_mcpManager.IsServerActivated).Distinct().ToList();
            var failedServers = servers.Except(activatedServers).Distinct().ToList();
            LocalLogger.Info($"HandleSelectTools activated={activatedServers.Count}, failed={failedServers.Count}, tools={activatedTools.Count}");

            var sb = new StringBuilder();
            sb.AppendLine($"请求激活 {servers.Distinct().Count()} 个服务，成功 {activatedServers.Count} 个，失败 {failedServers.Count} 个。共可用工具 {activatedTools.Count} 个：");
            sb.AppendLine();

            if (activatedServers.Count > 0)
            {
                sb.AppendLine("已激活服务:");
                foreach (var name in activatedServers)
                {
                    sb.AppendLine($"• {name}");
                }
                sb.AppendLine();
            }

            if (failedServers.Count > 0)
            {
                sb.AppendLine("激活失败服务:");
                foreach (var name in failedServers)
                {
                    sb.AppendLine($"• {name}");
                }
                sb.AppendLine();
            }

            foreach (var tool in activatedTools)
            {
                sb.AppendLine($"• {tool.Name}: {tool.Description}");
                if (tool.InputSchema != null)
                {
                    sb.AppendLine($"  参数 schema: {JsonSerializer.Serialize(tool.InputSchema)}");
                }
            }

            sb.AppendLine();
            sb.AppendLine("这些工具现在可以直接调用了。");

            return sb.ToString();
        }
        catch (Exception ex)
        {
            LocalLogger.Error("HandleSelectTools failed.", ex);
            return $"Error activating servers: {ex.Message}";
        }
    }

    private async Task TryGenerateConversationTitleAsync(CancellationToken ct)
    {
        try
        {
            if (!_conversationManager.ShouldGenerateAiTitle())
            {
                return;
            }

            var titleMessages = _conversationManager
                .GetMessagesForApi(6000)
                .Where(m => m.Role == "user" || m.Role == "assistant")
                .Take(8)
                .Select(m => new ProviderMessage
                {
                    Role = m.Role,
                    Content = m.Content
                })
                .ToList();

            using var titleCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            titleCts.CancelAfter(TimeSpan.FromSeconds(12));

            var title = await _aiProvider.GenerateTitleAsync(titleMessages, titleCts.Token);
            if (string.IsNullOrWhiteSpace(title))
            {
                var fallback = _conversationManager.Current.Messages
                    .FirstOrDefault(m => m.Role == "user" && !string.IsNullOrWhiteSpace(m.Content))
                    ?.Content;

                if (!string.IsNullOrWhiteSpace(fallback))
                {
                    title = fallback.Length > 18 ? fallback[..18].Trim() : fallback.Trim();
                }
                else
                {
                    return;
                }
            }

            _conversationManager.SetCurrentTitle(title);
            await _conversationManager.SaveCurrentAsync();

            _bridge.Send("conversation_title_updated", new
            {
                id = _conversationManager.Current.Id,
                title = _conversationManager.Current.Title
            });
        }
        catch (Exception ex)
        {
            LocalLogger.Warn($"TryGenerateConversationTitleAsync skipped: {ex.Message}");
        }
    }

    /// <summary>
    /// 构建工具列表：元工具 select_tools + 已激活的实际工具
    /// </summary>
    private List<ProviderTool> BuildToolList()
    {
        var tools = new List<ProviderTool>();

        // 获取可用服务摘要
        var summaries = _mcpManager.GetServerSummaries();
        var availableServers = summaries.Where(s => s.Enabled).ToList();

        // 未激活的服务列表——只有还有未激活的才展示 select_tools
        var nonActivated = availableServers.Where(s => !_mcpManager.IsServerActivated(s.Name)).ToList();
        if (nonActivated.Count > 0)
        {
            var serverNames = availableServers.Select(s => s.Name).ToArray();
            tools.Add(new ProviderTool
            {
                Type = "function",
                Function = new ProviderFunction
                {
                    Name = MetaToolName,
                    Description = $"激活 MCP 工具服务。使用工具前必须先激活对应服务。可用服务: {string.Join(", ", serverNames)}",
                    Parameters = new
                    {
                        type = "object",
                        properties = new
                        {
                            servers = new
                            {
                                type = "array",
                                items = new { type = "string", @enum = serverNames },
                                description = "要激活的服务名称列表"
                            }
                        },
                        required = new[] { "servers" }
                    }
                }
            });
        }

        // 已激活的实际工具
        foreach (var t in _mcpManager.GetActivatedTools())
        {
            tools.Add(new ProviderTool
            {
                Type = "function",
                Function = new ProviderFunction
                {
                    Name = t.Name,
                    Description = t.Description,
                    Parameters = t.InputSchema
                }
            });
        }

        LocalLogger.Info($"BuildToolList done. total={tools.Count}, activated={_mcpManager.GetActivatedTools().Count}");

        return tools;
    }

    private List<ProviderMessage> BuildApiMessages()
    {
        var messages = new List<ProviderMessage>();

        // 系统提示词 + MCP 服务概览
        var systemContent = SystemPrompt.Get() + "\n\n" + _mcpManager.GenerateToolSummaryPrompt();
        messages.Add(new ProviderMessage { Role = "system", Content = systemContent });

        // 对话历史
        foreach (var msg in _conversationManager.GetMessagesForApi())
        {
            var providerMsg = new ProviderMessage
            {
                Role = msg.Role,
                Content = msg.Content,
                ReasoningContent = msg.ReasoningContent,
                ToolCallId = msg.ToolCallId
            };

            if (msg.ToolCalls != null && msg.ToolCalls.Count > 0)
            {
                providerMsg.ToolCalls = msg.ToolCalls.Select(tc => new ProviderToolCall
                {
                    Id = tc.Id,
                    Type = "function",
                    Function = new ProviderFunctionCall
                    {
                        Name = tc.Name,
                        Arguments = tc.Arguments
                    }
                }).ToList();
            }

            messages.Add(providerMsg);
        }

        return messages;
    }

    private static void UpdateToolCallStatus(ChatMessage msg, string tcId, string result, bool isError)
    {
        var info = msg.ToolCalls?.FirstOrDefault(t => t.Id == tcId);
        if (info != null)
        {
            info.Result = result;
            info.IsError = isError;
            info.Status = isError ? "error" : "success";
        }
    }
}
