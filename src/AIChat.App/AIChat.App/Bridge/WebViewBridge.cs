using System;
using System.Collections.Generic;
using System.Text.Json;
using System.Threading.Tasks;
using AIChat.App.Models;
using AIChat.App.Services;
using Microsoft.Web.WebView2.Wpf;

namespace AIChat.App.Bridge;

/// <summary>
/// Bidirectional communication bridge between WebView2 (Vue frontend) and C# backend.
/// Protocol: JSON messages with { type, payload } structure.
/// </summary>
public class WebViewBridge
{
    private readonly WebView2 _webView;
    private const int MaxToolResultForUi = 12000;
    private const int MaxToolArgsForUi = 4000;
    private static readonly JsonSerializerOptions _bridgeJsonOptions = new()
    {
        PropertyNameCaseInsensitive = true
    };

    public event EventHandler<BridgeMessage>? MessageReceived;

    public WebViewBridge(WebView2 webView)
    {
        _webView = webView;
    }

    /// <summary>
    /// Initialize the bridge after WebView2 CoreWebView2 is ready.
    /// </summary>
    public void Initialize()
    {
        _webView.CoreWebView2.WebMessageReceived += (sender, args) =>
        {
            try
            {
                var json = args.WebMessageAsJson;
                var message = JsonSerializer.Deserialize<BridgeMessage>(json, _bridgeJsonOptions);

                if (message == null || string.IsNullOrWhiteSpace(message.Type))
                {
                    using var doc = JsonDocument.Parse(json);
                    var root = doc.RootElement;
                    if (root.TryGetProperty("type", out var typeEl) && typeEl.ValueKind == JsonValueKind.String)
                    {
                        var payload = root.TryGetProperty("payload", out var payloadEl)
                            ? JsonSerializer.Deserialize<object>(payloadEl.GetRawText(), _bridgeJsonOptions)
                            : null;
                        message = new BridgeMessage
                        {
                            Type = typeEl.GetString() ?? "",
                            Payload = payload
                        };
                    }
                }

                if (message != null)
                {
                    LocalLogger.Info($"WebViewBridge received type={message.Type}");
                    LocalLogger.Debug($"WebViewBridge received payloadPreview type={message.Type}, payload={LocalLogger.Preview(JsonSerializer.Serialize(message.Payload), 600)}");
                    System.Diagnostics.Debug.WriteLine($"[Bridge] Received message type: {message.Type}");
                    MessageReceived?.Invoke(this, message);
                }
            }
            catch (Exception ex)
            {
                LocalLogger.Error("Bridge message parse error.", ex);
                System.Diagnostics.Debug.WriteLine($"Bridge message parse error: {ex.Message}");
            }
        };
    }

    /// <summary>
    /// Send a message from C# to the Vue frontend.
    /// </summary>
    public void Send(string type, object? payload = null)
    {
        var message = new BridgeMessage { Type = type, Payload = payload };
        var json = JsonSerializer.Serialize(message, new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase
        });

        if (!string.Equals(type, "chat_chunk", StringComparison.OrdinalIgnoreCase) &&
            !string.Equals(type, "reasoning_chunk", StringComparison.OrdinalIgnoreCase))
        {
            LocalLogger.Info($"WebViewBridge send type={type}, jsonLen={json.Length}");
            LocalLogger.Debug($"WebViewBridge send payloadPreview type={type}, payload={LocalLogger.Preview(json, 900)}");
        }
        else
        {
            LocalLogger.Debug($"WebViewBridge send streaming type={type}, contentLen={ExtractContentLength(payload)}, done={ExtractDoneFlag(payload)}");
        }

        _webView.Dispatcher.BeginInvoke(() =>
        {
            _webView.CoreWebView2?.PostWebMessageAsJson(json);
        });
    }

    /// <summary>
    /// Send a streaming chat chunk to the frontend.
    /// </summary>
    public void SendChatChunk(string content, bool done)
    {
        Send("chat_chunk", new { content, done });
    }

    /// <summary>
    /// Send a streaming reasoning/thinking chunk to the frontend.
    /// </summary>
    public void SendReasoningChunk(string content, bool done)
    {
        Send("reasoning_chunk", new { content, done });
    }

    /// <summary>
    /// Notify frontend that a tool call has started.
    /// </summary>
    public void SendToolStart(string id, string name, string args)
    {
        var uiArgs = args;
        var truncated = false;
        var originalLength = args?.Length ?? 0;

        if (!string.IsNullOrEmpty(args) && args.Length > MaxToolArgsForUi)
        {
            uiArgs = args[..MaxToolArgsForUi] + "\n...（参数较长，前端展示已截断）";
            truncated = true;
        }

        LocalLogger.Debug($"WebViewBridge tool_start id={id}, name={name}, argLen={originalLength}, uiArgLen={uiArgs?.Length ?? 0}, truncated={truncated}, argPreview={LocalLogger.Preview(args, 900)}");

        Send("tool_start", new { id, name, args = uiArgs, truncated, originalLength });
    }

    /// <summary>
    /// Request user confirmation before executing a dangerous tool.
    /// </summary>
    public void SendToolConfirm(string id, string name, string args, string riskLevel)
    {
        var uiArgs = args;
        if (!string.IsNullOrEmpty(args) && args.Length > MaxToolArgsForUi)
            uiArgs = args[..MaxToolArgsForUi] + "\n...(truncated)";
        LocalLogger.Info($"WebViewBridge tool_confirm id={id}, name={name}, risk={riskLevel}");
        Send("tool_confirm", new { id, name, args = uiArgs, riskLevel });
    }

    /// <summary>
    /// Send tool call result to frontend.
    /// </summary>
    public void SendToolResult(string id, string result, bool isError)
    {
        var uiResult = result;
        var truncated = false;
        var originalLength = result?.Length ?? 0;

        if (!string.IsNullOrEmpty(result) && result.Length > MaxToolResultForUi)
        {
            uiResult = result[..MaxToolResultForUi] + "\n...（前端展示已截断，完整结果已在后台会话中保留）";
            truncated = true;
        }

        LocalLogger.Debug($"WebViewBridge tool_result id={id}, isError={isError}, resultLen={originalLength}, uiResultLen={uiResult?.Length ?? 0}, truncated={truncated}, resultPreview={LocalLogger.Preview(result, 1200)}");

        Send("tool_result", new { id, result = uiResult, isError, truncated, originalLength });
    }

    private static int ExtractContentLength(object? payload)
    {
        if (payload == null) return 0;
        try
        {
            var json = JsonSerializer.Serialize(payload);
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.TryGetProperty("content", out var contentEl) && contentEl.ValueKind == JsonValueKind.String)
            {
                return contentEl.GetString()?.Length ?? 0;
            }
        }
        catch
        {
        }
        return 0;
    }

    private static bool ExtractDoneFlag(object? payload)
    {
        if (payload == null) return false;
        try
        {
            var json = JsonSerializer.Serialize(payload);
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.TryGetProperty("done", out var doneEl) &&
                (doneEl.ValueKind == JsonValueKind.True || doneEl.ValueKind == JsonValueKind.False))
            {
                return doneEl.GetBoolean();
            }
        }
        catch
        {
        }
        return false;
    }

    /// <summary>
    /// Notify frontend that chat is complete.
    /// </summary>
    public void SendChatDone(string messageId)
    {
        Send("chat_done", new { messageId });
    }

    /// <summary>
    /// Send error message to frontend.
    /// </summary>
    public void SendError(string message)
    {
        Send("error", new { message });
    }

    /// <summary>
    /// Send configuration update to frontend.
    /// </summary>
    public void SendConfigUpdate(object config)
    {
        Send("config_update", config);
    }

    /// <summary>
    /// Notify frontend that a global hotkey was triggered.
    /// </summary>
    public void SendHotkeyTriggered(string action, string? selectedText = null, string? screenshot = null)
    {
        LocalLogger.Info($"WebViewBridge hotkey_triggered action={action}, hasText={selectedText != null}, hasScreenshot={screenshot != null}");
        Send("hotkey_triggered", new { action, selectedText, screenshot });
    }

    /// <summary>
    /// Send clipboard history query result to frontend.
    /// </summary>
    public void SendClipboardHistoryResult(List<ClipboardEntry> entries, int total, int page)
    {
        LocalLogger.Info($"WebViewBridge clipboard_history_result count={entries.Count}, total={total}, page={page}");
        Send("clipboard_history_result", new { entries, total, page });
    }

    /// <summary>
    /// Notify frontend about a new clipboard entry (real-time push).
    /// </summary>
    public void SendClipboardNewEntry(ClipboardEntry entry, string? aiSuggestion = null)
    {
        LocalLogger.Debug($"WebViewBridge clipboard_new_entry id={entry.Id}, type={entry.ContentType}, suggestion={aiSuggestion != null}");
        Send("clipboard_new_entry", new { entry, aiSuggestion });
    }

    // ─── Memory/Preference Methods (TASK-0202) ────────────────

    /// <summary>
    /// Send memory/preference query result to frontend.
    /// </summary>
    public void SendMemoryResult(List<UserPreference> preferences)
    {
        LocalLogger.Info($"WebViewBridge memory_result count={preferences.Count}");
        Send("memory_result", new { preferences });
    }

    /// <summary>
    /// Send memory action result (edit/delete/clear_all) to frontend.
    /// </summary>
    public void SendMemoryActionResult(string action, bool success, string? message = null)
    {
        LocalLogger.Info($"WebViewBridge memory_action_result action={action}, success={success}");
        Send("memory_action_result", new { action, success, message });
    }

    // ─── Operation Log Methods (TASK-0203) ────────────────

    /// <summary>
    /// Send operation log query result to frontend.
    /// </summary>
    public void SendOperationLogResult(List<OperationLog> logs, int total, int page, object stats)
    {
        LocalLogger.Info($"WebViewBridge operation_log_result count={logs.Count}, total={total}, page={page}");
        Send("operation_log_result", new { logs, total, page, stats });
    }

    /// <summary>
    /// Send operation log CSV export result to frontend.
    /// </summary>
    public void SendOperationLogExportResult(string csv)
    {
        LocalLogger.Info($"WebViewBridge operation_log_export_result csvLen={csv.Length}");
        Send("operation_log_export_result", new { csv });
    }

    /// <summary>
    /// Send tool confirmation with impact preview for destructive operations.
    /// </summary>
    public void SendToolConfirmWithPreview(string id, string name, string args, string riskLevel, object impactPreview)
    {
        var uiArgs = args;
        if (!string.IsNullOrEmpty(args) && args.Length > MaxToolArgsForUi)
            uiArgs = args[..MaxToolArgsForUi] + "\n...(truncated)";
        LocalLogger.Info($"WebViewBridge tool_confirm (with preview) id={id}, name={name}, risk={riskLevel}");
        Send("tool_confirm", new { id, name, args = uiArgs, riskLevel, impactPreview });
    }

    // ─── Privacy Mode Methods (TASK-0303) ────────────────

    /// <summary>
    /// Send privacy mode status to frontend.
    /// </summary>
    public void SendPrivacyModeStatus(bool enabled, bool requirePassword, List<string> alwaysConfirmTools)
    {
        LocalLogger.Info($"WebViewBridge privacy_mode_status enabled={enabled}");
        Send("privacy_mode_status", new { enabled, requirePassword, alwaysConfirmTools });
    }

    // ─── Background Task Methods (TASK-0301) ────────────────

    /// <summary>
    /// Send background tasks update to frontend (list of all recent tasks).
    /// </summary>
    public void SendBackgroundTasksUpdate(List<object> tasks)
    {
        LocalLogger.Info($"WebViewBridge background_tasks_update count={tasks.Count}");
        Send("background_tasks_update", new { tasks });
    }
}

public class BridgeMessage
{
    public string Type { get; set; } = "";
    public object? Payload { get; set; }
}
