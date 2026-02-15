using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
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
    private bool _forceOfficeRouting;
    private HashSet<string> _temporaryToolBlocklist = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, TaskCompletionSource<bool>> _pendingConfirmations = new();

    /// <summary>是否启用高危操作确认（默认开启）</summary>
    public bool SafetyConfirmationEnabled { get; set; } = true;

    /// <summary>需要用户确认的高危工具列表</summary>
    private static readonly HashSet<string> DestructiveTools = new(StringComparer.OrdinalIgnoreCase)
    {
        "file_delete", "process_kill", "ui_click", "ui_click_relative",
        "ui_drag", "ui_element_action", "ui_type", "ui_hotkey",
    };

    /// <summary>系统级操作工具</summary>
    private static readonly HashSet<string> SystemTools = new(StringComparer.OrdinalIgnoreCase)
    {
        "powershell_execute", "code_run", "env_set", "path_cleanup",
        "git_commit", "git_branch",
    };

    /// <summary>元工具名称——AI 用它来选择想激活的 MCP 服务</summary>
    private const string MetaToolName = "select_tools";

    /// <summary>获取工具的风险等级</summary>
    private static string GetToolRiskLevel(string toolName)
    {
        if (DestructiveTools.Contains(toolName)) return "destructive";
        if (SystemTools.Contains(toolName)) return "system";
        return "safe";
    }

    /// <summary>处理前端返回的工具确认结果</summary>
    public void HandleToolConfirmResponse(string toolCallId, bool approved)
    {
        if (_pendingConfirmations.TryRemove(toolCallId, out var tcs))
        {
            tcs.TrySetResult(approved);
            LocalLogger.Info($"Tool confirm response: id={toolCallId}, approved={approved}");
        }
        else
        {
            LocalLogger.Warn($"No pending confirmation for tool call id={toolCallId}");
        }
    }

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
    public async Task ProcessUserMessageAsync(string userContent, List<ImageAttachment>? images = null)
    {
        _currentCts?.Cancel();
        _currentCts = new CancellationTokenSource();
        var ct = _currentCts.Token;

        _forceOfficeRouting = ShouldForceOfficeRouting(userContent);
        _temporaryToolBlocklist = _forceOfficeRouting
            ? new HashSet<string>(new[]
            {
                "file_preview",
                "file_extract",
                "powershell_execute"
            }, StringComparer.OrdinalIgnoreCase)
            : new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        try
        {
            LocalLogger.Info($"Chat start. userContentLength={userContent?.Length ?? 0}, images={images?.Count ?? 0}");
            LocalLogger.Debug($"Chat start userContentPreview={LocalLogger.Preview(userContent, 1000)}");

            int? lastFocusedPid = null;
            DateTime lastWindowFocusAt = DateTime.MinValue;
            (int width, int height)? lastActiveScreenshotSize = null;
            DateTime lastActiveScreenshotAt = DateTime.MinValue;

            // 记录用户消息
            var userMessage = new ChatMessage { Role = "user", Content = userContent };
            if (images != null && images.Count > 0)
            {
                userMessage.Images = images;
            }
            _conversationManager.AddMessage(userMessage);

            if (_forceOfficeRouting)
            {
                try
                {
                    await _mcpManager.ActivateServerAsync("office-automation");
                    LocalLogger.Info("Office routing guard enabled. office-automation pre-activated.");
                }
                catch (Exception ex)
                {
                    LocalLogger.Warn($"Office routing guard activation failed: {ex.Message}");
                }
            }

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
                var fullContent = new StringBuilder();
                var fullReasoning = new StringBuilder();
                var toolCalls = new List<ProviderToolCall>();
                string? finishReason = null;
                var pendingContent = new StringBuilder();
                var pendingReasoning = new StringBuilder();
                var flushWatch = Stopwatch.StartNew();
                var streamContentDeltaChars = 0;
                var streamReasoningDeltaChars = 0;
                var streamChunkCount = 0;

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
                    streamChunkCount++;
                    if (chunk.ContentDelta != null)
                    {
                        fullContent.Append(chunk.ContentDelta);
                        pendingContent.Append(chunk.ContentDelta);
                        streamContentDeltaChars += chunk.ContentDelta.Length;
                    }

                    if (chunk.ReasoningDelta != null)
                    {
                        fullReasoning.Append(chunk.ReasoningDelta);
                        pendingReasoning.Append(chunk.ReasoningDelta);
                        streamReasoningDeltaChars += chunk.ReasoningDelta.Length;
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
                LocalLogger.Debug($"Round={round}: stream stats chunkCount={streamChunkCount}, contentDeltaChars={streamContentDeltaChars}, reasoningDeltaChars={streamReasoningDeltaChars}, contentPreview={LocalLogger.Preview(fullContent.ToString(), 1000)}, reasoningPreview={LocalLogger.Preview(fullReasoning.ToString(), 1000)}");
                FlushBridgeChunks(force: true);

                // ─── 有工具调用 ────────────────────────────
                if (toolCalls.Count > 0)
                {
                    if (fullReasoning.Length > 0)
                        _bridge.SendReasoningChunk("", true);

                    if (fullContent.Length > 0)
                        _bridge.SendChatChunk("", true);

                    // 记录 assistant 消息
                    var assistantMsg = new ChatMessage
                    {
                        Role = "assistant",
                        Content = fullContent.Length == 0 ? null : fullContent.ToString(),
                        ReasoningContent = fullReasoning.Length == 0 ? null : fullReasoning.ToString(),
                        ToolCalls = toolCalls.Select(tc => new ToolCallInfo
                        {
                            Id = tc.Id,
                            Name = tc.Function.Name,
                            Arguments = tc.Function.Arguments,
                            Status = "running"
                        }).ToList()
                    };
                    _conversationManager.AddMessage(assistantMsg);

                    // 逐个执行元工具，收集需要实际执行的工具
                    var regularToolCalls = new List<ProviderToolCall>();
                    foreach (var tc in toolCalls)
                    {
                        ct.ThrowIfCancellationRequested();

                        // ─── 阶段1：元工具 select_tools ────
                        if (tc.Function.Name == MetaToolName)
                        {
                            LocalLogger.Info($"Executing meta tool call id={tc.Id}, name={tc.Function.Name}");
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
                        }
                        else
                        {
                            regularToolCalls.Add(tc);
                        }
                    }

                    // 决定是否可以并行执行
                    var allSafe = !SafetyConfirmationEnabled ||
                        regularToolCalls.All(tc => GetToolRiskLevel(tc.Function.Name) == "safe");
                    var hasUiAutomation = regularToolCalls.Any(tc =>
                        tc.Function.Name.StartsWith("ui_", StringComparison.OrdinalIgnoreCase));

                    if (allSafe && !hasUiAutomation && regularToolCalls.Count > 1)
                    {
                        // ─── 并行执行安全工具 ────────────
                        LocalLogger.Info($"Parallel execution of {regularToolCalls.Count} safe tool calls");
                        var tasks = regularToolCalls.Select(tc => ExecuteToolCallAsync(
                            tc, assistantMsg, ct
                        )).ToArray();
                        await Task.WhenAll(tasks);
                    }
                    else
                    {
                        // ─── 顺序执行（需确认/UI操作/单个工具）────
                        var ctx = new WindowAutomationCtx
                        {
                            LastFocusedPid = lastFocusedPid,
                            LastWindowFocusAt = lastWindowFocusAt,
                            LastActiveScreenshotSize = lastActiveScreenshotSize,
                            LastActiveScreenshotAt = lastActiveScreenshotAt
                        };
                        foreach (var tc in regularToolCalls)
                        {
                            ct.ThrowIfCancellationRequested();
                            await ExecuteToolCallSequentialAsync(
                                tc, assistantMsg, ct, ctx
                            );
                        }
                        // Sync context back
                        lastFocusedPid = ctx.LastFocusedPid;
                        lastWindowFocusAt = ctx.LastWindowFocusAt;
                        lastActiveScreenshotSize = ctx.LastActiveScreenshotSize;
                        lastActiveScreenshotAt = ctx.LastActiveScreenshotAt;
                    }

                    continue; // 继续循环——让 AI 处理工具结果
                }

                // ─── 无工具调用——最终回复 ────────────────────
                if (fullReasoning.Length > 0)
                    _bridge.SendReasoningChunk("", true);

                _bridge.SendChatChunk("", true);

                if (fullContent.Length > 0)
                {
                    _conversationManager.AddMessage(new ChatMessage
                    {
                        Role = "assistant",
                        Content = fullContent.ToString(),
                        ReasoningContent = fullReasoning.Length == 0 ? null : fullReasoning.ToString()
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
            if (_temporaryToolBlocklist.Contains(t.Name))
            {
                continue;
            }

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

        if (_forceOfficeRouting)
        {
            messages.Add(new ProviderMessage
            {
                Role = "system",
                Content = "本轮为文档正文提取任务（可能包含 PPT）。必须优先使用 office-automation（ppt_extract / document_convert）。禁止使用 file_preview、file_extract、powershell_execute 作为正文提取路径。"
            });
        }

        // 对话历史
        foreach (var msg in _conversationManager.GetMessagesForApi())
        {
            var providerMsg = new ProviderMessage
            {
                Role = msg.Role,
                ReasoningContent = msg.ReasoningContent,
                ToolCallId = msg.ToolCallId
            };

            // Build content: multimodal (text + images) or plain text
            if (msg.Images != null && msg.Images.Count > 0 && msg.Role == "user")
            {
                providerMsg.Content = ProviderMessage.BuildMultimodalContent(msg.Content ?? "", msg.Images);
            }
            else
            {
                providerMsg.Content = msg.Content;
            }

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

    /// <summary>
    /// Mutable context for tracking window automation state across tool calls.
    /// </summary>
    private class WindowAutomationCtx
    {
        public int? LastFocusedPid;
        public DateTime LastWindowFocusAt = DateTime.MinValue;
        public (int width, int height)? LastActiveScreenshotSize;
        public DateTime LastActiveScreenshotAt = DateTime.MinValue;
    }

    /// <summary>
    /// Execute a safe tool call (no confirmation needed). Used for parallel execution.
    /// </summary>
    private async Task ExecuteToolCallAsync(
        ProviderToolCall tc, ChatMessage assistantMsg, CancellationToken ct)
    {
        LocalLogger.Info($"Executing tool call (parallel) id={tc.Id}, name={tc.Function.Name}");
        _bridge.SendToolStart(tc.Id, tc.Function.Name, tc.Function.Arguments);

        string toolResult;
        bool isError = false;
        try
        {
            toolResult = await _mcpManager.CallToolAsync(tc.Function.Name, tc.Function.Arguments, ct);
            toolResult = await TryAutoContinuePptExtractAsync(tc.Function.Name, tc.Function.Arguments, toolResult, ct);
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

    /// <summary>
    /// Execute a tool call sequentially (supports confirmation, UI automation context tracking).
    /// </summary>
    private async Task ExecuteToolCallSequentialAsync(
        ProviderToolCall tc, ChatMessage assistantMsg, CancellationToken ct,
        WindowAutomationCtx ctx)
    {
        ct.ThrowIfCancellationRequested();
        LocalLogger.Info($"Executing tool call id={tc.Id}, name={tc.Function.Name}");
        LocalLogger.Debug($"Tool call args id={tc.Id}, name={tc.Function.Name}, argsPreview={LocalLogger.Preview(tc.Function.Arguments, 1200)}");

        // ─── 安全确认检查 ────────────
        if (SafetyConfirmationEnabled)
        {
            var riskLevel = GetToolRiskLevel(tc.Function.Name);
            if (riskLevel == "destructive" || riskLevel == "system")
            {
                var confirmTcs = new TaskCompletionSource<bool>();
                _pendingConfirmations[tc.Id] = confirmTcs;
                _bridge.SendToolConfirm(tc.Id, tc.Function.Name, tc.Function.Arguments, riskLevel);
                LocalLogger.Info($"Waiting for user confirmation: tool={tc.Function.Name}, risk={riskLevel}");

                using var confirmCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                confirmCts.CancelAfter(TimeSpan.FromMinutes(5));
                try
                {
                    var approved = await confirmTcs.Task.WaitAsync(confirmCts.Token);
                    if (!approved)
                    {
                        var denyResult = $"用户拒绝了此操作。工具 {tc.Function.Name} 未被执行。";
                        _bridge.SendToolStart(tc.Id, tc.Function.Name, tc.Function.Arguments);
                        _bridge.SendToolResult(tc.Id, denyResult, true);
                        UpdateToolCallStatus(assistantMsg, tc.Id, denyResult, true);
                        _conversationManager.AddMessage(new ChatMessage
                        {
                            Role = "tool",
                            Content = denyResult,
                            ToolCallId = tc.Id
                        });
                        _pendingConfirmations.TryRemove(tc.Id, out _);
                        return;
                    }
                }
                catch (OperationCanceledException)
                {
                    var timeoutResult = $"操作确认超时，工具 {tc.Function.Name} 未被执行。";
                    _bridge.SendToolStart(tc.Id, tc.Function.Name, tc.Function.Arguments);
                    _bridge.SendToolResult(tc.Id, timeoutResult, true);
                    UpdateToolCallStatus(assistantMsg, tc.Id, timeoutResult, true);
                    _conversationManager.AddMessage(new ChatMessage
                    {
                        Role = "tool",
                        Content = timeoutResult,
                        ToolCallId = tc.Id
                    });
                    _pendingConfirmations.TryRemove(tc.Id, out _);
                    return;
                }
                finally
                {
                    _pendingConfirmations.TryRemove(tc.Id, out _);
                }
            }
        }

        // ─── 实际工具调用 ────────────
        _bridge.SendToolStart(tc.Id, tc.Function.Name, tc.Function.Arguments);

        string toolResult;
        bool isError = false;
        try
        {
            if (string.Equals(tc.Function.Name, "ui_click_relative", StringComparison.OrdinalIgnoreCase))
            {
                if (!TryValidateRelativeClick(
                    tc.Function.Arguments,
                    ctx.LastFocusedPid,
                    ctx.LastWindowFocusAt,
                    ctx.LastActiveScreenshotSize,
                    ctx.LastActiveScreenshotAt,
                    out var relativeClickError))
                {
                    toolResult = $"Error: {relativeClickError}";
                    isError = true;
                    LocalLogger.Warn($"ui_click_relative blocked by guard. reason={relativeClickError}");
                    _bridge.SendToolResult(tc.Id, toolResult, isError);
                    UpdateToolCallStatus(assistantMsg, tc.Id, toolResult, isError);
                    _conversationManager.AddMessage(new ChatMessage
                    {
                        Role = "tool",
                        Content = toolResult,
                        ToolCallId = tc.Id
                    });
                    return;
                }
            }

            toolResult = await _mcpManager.CallToolAsync(tc.Function.Name, tc.Function.Arguments, ct);
            toolResult = await TryAutoContinuePptExtractAsync(tc.Function.Name, tc.Function.Arguments, toolResult, ct);
            LocalLogger.Info($"Tool success name={tc.Function.Name}, resultLen={toolResult.Length}");
            LocalLogger.Debug($"Tool success preview name={tc.Function.Name}, resultPreview={LocalLogger.Preview(toolResult, 1500)}");

            UpdateWindowAutomationContext(
                tc.Function.Name,
                tc.Function.Arguments,
                toolResult,
                ref ctx.LastFocusedPid,
                ref ctx.LastWindowFocusAt,
                ref ctx.LastActiveScreenshotSize,
                ref ctx.LastActiveScreenshotAt);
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

    private static bool ShouldForceOfficeRouting(string? userContent)
    {
        if (string.IsNullOrWhiteSpace(userContent)) return false;

        var text = userContent;
        var hasPptPathHint =
            text.Contains(".pptx", StringComparison.OrdinalIgnoreCase) ||
            text.Contains(".pptm", StringComparison.OrdinalIgnoreCase) ||
            text.Contains(".ppsx", StringComparison.OrdinalIgnoreCase) ||
            text.Contains(".ppsm", StringComparison.OrdinalIgnoreCase) ||
            text.Contains(".potx", StringComparison.OrdinalIgnoreCase) ||
            text.Contains(".potm", StringComparison.OrdinalIgnoreCase) ||
            text.Contains(".ppt", StringComparison.OrdinalIgnoreCase);

        var hasOfficeIntent =
            text.Contains("PPT", StringComparison.OrdinalIgnoreCase) ||
            text.Contains("幻灯片", StringComparison.OrdinalIgnoreCase) ||
            text.Contains("演示文稿", StringComparison.OrdinalIgnoreCase) ||
            text.Contains("读取", StringComparison.OrdinalIgnoreCase) ||
            text.Contains("提取", StringComparison.OrdinalIgnoreCase) ||
            text.Contains("内容", StringComparison.OrdinalIgnoreCase) ||
            text.Contains("转换", StringComparison.OrdinalIgnoreCase);

        return hasPptPathHint && hasOfficeIntent;
    }

    private async Task<string> TryAutoContinuePptExtractAsync(
        string toolName,
        string toolArgs,
        string firstResult,
        CancellationToken ct)
    {
        if (!string.Equals(toolName, "ppt_extract", StringComparison.OrdinalIgnoreCase))
        {
            return firstResult;
        }

        if (!TryParsePptExtractResult(firstResult, out var filePath, out var totalSlides, out var returnedSlides,
            out var hasMore, out var nextSlideStart, out var truncated, out var maxSlides, out var firstContent))
        {
            return firstResult;
        }

        var safeMaxSlides = Math.Clamp(maxSlides <= 0 ? 20 : maxSlides, 1, 200);
        var mergedContent = new StringBuilder();
        if (!string.IsNullOrEmpty(firstContent))
        {
            mergedContent.Append(firstContent);
        }

        var allSlides = new SortedSet<int>(returnedSlides);
        var chunkCount = 1;
        var mergedTruncated = truncated;

        while (hasMore && nextSlideStart.HasValue && chunkCount < 50)
        {
            ct.ThrowIfCancellationRequested();

            var start = Math.Max(1, nextSlideStart.Value);
            var end = totalSlides > 0
                ? Math.Min(totalSlides, start + safeMaxSlides - 1)
                : start + safeMaxSlides - 1;

            var nextArgsObj = new JsonObject
            {
                ["filePath"] = filePath,
                ["slideRange"] = $"{start}-{end}",
                ["maxSlides"] = safeMaxSlides
            };

            var nextArgs = nextArgsObj.ToJsonString();
            LocalLogger.Info($"ppt_extract auto-continue chunk={chunkCount + 1}, range={start}-{end}, maxSlides={safeMaxSlides}");
            var nextResult = await _mcpManager.CallToolAsync("ppt_extract", nextArgs, ct);

            if (!TryParsePptExtractResult(nextResult, out _, out var nextTotalSlides, out var nextReturnedSlides,
                out hasMore, out nextSlideStart, out var nextTruncated, out _, out var nextContent))
            {
                LocalLogger.Warn("ppt_extract auto-continue parse failed on follow-up chunk, stop auto-pagination.");
                break;
            }

            if (nextTotalSlides > 0)
            {
                totalSlides = nextTotalSlides;
            }

            foreach (var slide in nextReturnedSlides)
            {
                allSlides.Add(slide);
            }

            mergedTruncated = mergedTruncated || nextTruncated;

            if (!string.IsNullOrEmpty(nextContent))
            {
                if (mergedContent.Length > 0)
                {
                    mergedContent.Append("\n\n");
                }
                mergedContent.Append(nextContent);
            }

            chunkCount++;
        }

        if (chunkCount == 1)
        {
            return firstResult;
        }

        var merged = new JsonObject
        {
            ["metadata"] = new JsonObject
            {
                ["filePath"] = filePath,
                ["totalSlides"] = totalSlides,
                ["returnedSlides"] = new JsonArray(allSlides.Select(s => JsonValue.Create(s)).ToArray()),
                ["requestedSlideRange"] = "auto-full",
                ["maxSlides"] = safeMaxSlides,
                ["hasMore"] = hasMore,
                ["nextSlideStart"] = nextSlideStart.HasValue ? JsonValue.Create(nextSlideStart.Value) : null,
                ["truncated"] = mergedTruncated,
                ["autoContinued"] = true,
                ["autoChunkCount"] = chunkCount
            },
            ["content"] = mergedContent.ToString()
        };

        LocalLogger.Info($"ppt_extract auto-continue merged. chunkCount={chunkCount}, returnedSlides={allSlides.Count}, hasMore={hasMore}");
        return merged.ToJsonString(new JsonSerializerOptions { WriteIndented = true });
    }

    private static bool TryParsePptExtractResult(
        string toolResult,
        out string filePath,
        out int totalSlides,
        out List<int> returnedSlides,
        out bool hasMore,
        out int? nextSlideStart,
        out bool truncated,
        out int maxSlides,
        out string content)
    {
        filePath = string.Empty;
        totalSlides = 0;
        returnedSlides = new List<int>();
        hasMore = false;
        nextSlideStart = null;
        truncated = false;
        maxSlides = 20;
        content = string.Empty;

        try
        {
            using var doc = JsonDocument.Parse(toolResult);
            var root = doc.RootElement;

            if (!root.TryGetProperty("metadata", out var metadata))
            {
                return false;
            }

            if (metadata.TryGetProperty("filePath", out var filePathEl) && filePathEl.ValueKind == JsonValueKind.String)
            {
                filePath = filePathEl.GetString() ?? string.Empty;
            }

            if (metadata.TryGetProperty("totalSlides", out var totalSlidesEl) && totalSlidesEl.TryGetInt32(out var ts))
            {
                totalSlides = ts;
            }

            if (metadata.TryGetProperty("returnedSlides", out var returnedSlidesEl) && returnedSlidesEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in returnedSlidesEl.EnumerateArray())
                {
                    if (item.TryGetInt32(out var value))
                    {
                        returnedSlides.Add(value);
                    }
                }
            }

            if (metadata.TryGetProperty("hasMore", out var hasMoreEl) &&
                (hasMoreEl.ValueKind == JsonValueKind.True || hasMoreEl.ValueKind == JsonValueKind.False))
            {
                hasMore = hasMoreEl.GetBoolean();
            }

            if (metadata.TryGetProperty("nextSlideStart", out var nextEl) && nextEl.ValueKind == JsonValueKind.Number && nextEl.TryGetInt32(out var ns))
            {
                nextSlideStart = ns;
            }

            if (metadata.TryGetProperty("truncated", out var truncatedEl) &&
                (truncatedEl.ValueKind == JsonValueKind.True || truncatedEl.ValueKind == JsonValueKind.False))
            {
                truncated = truncatedEl.GetBoolean();
            }

            if (metadata.TryGetProperty("maxSlides", out var maxSlidesEl) && maxSlidesEl.TryGetInt32(out var ms))
            {
                maxSlides = ms;
            }

            if (root.TryGetProperty("content", out var contentEl) && contentEl.ValueKind == JsonValueKind.String)
            {
                content = contentEl.GetString() ?? string.Empty;
            }

            return !string.IsNullOrWhiteSpace(filePath);
        }
        catch
        {
            return false;
        }
    }

    private static bool TryValidateRelativeClick(
        string argsJson,
        int? lastFocusedPid,
        DateTime lastWindowFocusAt,
        (int width, int height)? lastActiveScreenshotSize,
        DateTime lastActiveScreenshotAt,
        out string error)
    {
        error = string.Empty;

        if (lastFocusedPid == null || lastWindowFocusAt == DateTime.MinValue)
        {
            error = "relative click blocked: missing focused window context. 请先 window_focus，再截图与点击。";
            return false;
        }

        if (DateTime.UtcNow - lastWindowFocusAt > TimeSpan.FromSeconds(20))
        {
            error = "relative click blocked: focused window context is stale (>20s). 请先重新 window_focus。";
            return false;
        }

        if (lastActiveScreenshotSize == null || lastActiveScreenshotAt == DateTime.MinValue)
        {
            error = "relative click blocked: missing active screenshot baseline. 请先 screenshot(mode=active)。";
            return false;
        }

        if (DateTime.UtcNow - lastActiveScreenshotAt > TimeSpan.FromSeconds(20))
        {
            error = "relative click blocked: active screenshot is stale (>20s). 请先重新 screenshot(mode=active)。";
            return false;
        }

        try
        {
            using var doc = JsonDocument.Parse(argsJson);
            var root = doc.RootElement;
            if (!root.TryGetProperty("x", out var xEl) || !xEl.TryGetInt32(out var x) ||
                !root.TryGetProperty("y", out var yEl) || !yEl.TryGetInt32(out var y))
            {
                error = "relative click blocked: invalid args, x/y missing or non-integer.";
                return false;
            }

            var (width, height) = lastActiveScreenshotSize.Value;
            if (x < 0 || y < 0 || x >= width || y >= height)
            {
                error = $"relative click blocked: ({x},{y}) out of active screenshot bounds {width}x{height}.";
                return false;
            }

            return true;
        }
        catch (Exception ex)
        {
            error = $"relative click blocked: invalid json args ({ex.Message}).";
            return false;
        }
    }

    private static void UpdateWindowAutomationContext(
        string toolName,
        string argsJson,
        string toolResult,
        ref int? lastFocusedPid,
        ref DateTime lastWindowFocusAt,
        ref (int width, int height)? lastActiveScreenshotSize,
        ref DateTime lastActiveScreenshotAt)
    {
        if (string.Equals(toolName, "window_focus", StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                using var doc = JsonDocument.Parse(argsJson);
                if (doc.RootElement.TryGetProperty("pid", out var pidEl) && pidEl.TryGetInt32(out var pid))
                {
                    lastFocusedPid = pid;
                    lastWindowFocusAt = DateTime.UtcNow;
                    LocalLogger.Debug($"Window context updated by focus. pid={pid}");
                }
            }
            catch
            {
            }

            return;
        }

        if (!string.Equals(toolName, "screenshot", StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        try
        {
            using var doc = JsonDocument.Parse(argsJson);
            var mode = doc.RootElement.TryGetProperty("mode", out var modeEl) && modeEl.ValueKind == JsonValueKind.String
                ? modeEl.GetString() ?? string.Empty
                : string.Empty;

            if (!string.Equals(mode, "active", StringComparison.OrdinalIgnoreCase))
            {
                return;
            }

            var match = Regex.Match(toolResult, @"dimensions:\s*(\d+)x(\d+)", RegexOptions.IgnoreCase);
            if (!match.Success) return;

            if (int.TryParse(match.Groups[1].Value, out var width) && int.TryParse(match.Groups[2].Value, out var height))
            {
                lastActiveScreenshotSize = (width, height);
                lastActiveScreenshotAt = DateTime.UtcNow;
                LocalLogger.Debug($"Window context updated by active screenshot. size={width}x{height}");
            }
        }
        catch
        {
        }
    }
}
