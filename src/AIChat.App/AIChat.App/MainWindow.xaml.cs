using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Windows;
using System.Windows.Input;
using System.Windows.Threading;
using Microsoft.Win32;
using AIChat.App.AppBar;
using AIChat.App.Bridge;
using AIChat.App.Models;
using AIChat.App.Services;
using AIChat.App.Services.AIProvider;
using Microsoft.Toolkit.Uwp.Notifications;
using Forms = System.Windows.Forms;

namespace AIChat.App;

/// <summary>
/// Main window — WPF AppBar shell with embedded WebView2 chat UI.
/// </summary>
public partial class MainWindow : Window
{
    private AppBarManager? _appBarManager;
    private FloatingManager? _floatingManager;
    private WebViewBridge? _bridge;
    private ChatOrchestrator? _orchestrator;
    private McpManagerService? _mcpManager;
    private ConversationManager? _conversationManager;
    private SettingsManager? _settingsManager;
    private OpenAICompatibleProvider? _aiProvider;
    private HotkeyManager? _hotkeyManager;
    private DatabaseService? _databaseService;
    private ClipboardMonitorService? _clipboardMonitor;
    private MemoryService? _memoryService;
    private BackgroundTaskManager? _backgroundTaskManager;
    private WorkflowManager? _workflowManager;
    private WorkflowRecorder? _workflowRecorder;
    private WorkflowPlayer? _workflowPlayer;
    private WorkflowMiniControlWindow? _workflowMiniControlWindow;
    private DispatcherTimer? _workflowMiniKeepAliveTimer;
    private readonly VisionPreprocessor _visionPreprocessor = new();
    private bool _workflowUiHiddenByAutomation;
    private string _currentMode = "appbar";
    private bool _isShuttingDown;
    private bool _reallyClosing;
    private Forms.NotifyIcon? _notifyIcon;
    private BubbleWindow? _bubbleWindow;

    private readonly string _runtimeBasePath;
    private readonly string _configBasePath;

    public MainWindow()
    {
        InitializeComponent();

        _runtimeBasePath = ResolveBasePath(AppDomain.CurrentDomain.BaseDirectory);
        _configBasePath = AppDomain.CurrentDomain.BaseDirectory;
        LocalLogger.Initialize(_configBasePath);
        LocalLogger.Info($"MainWindow ctor. RuntimeBase={_runtimeBasePath}; ConfigBase={_configBasePath}");
        System.Diagnostics.Debug.WriteLine($"[AIChat] Runtime base path: {_runtimeBasePath}");
        System.Diagnostics.Debug.WriteLine($"[AIChat] Config base path: {_configBasePath}");

        Loaded += MainWindow_Loaded;
        Closing += MainWindow_Closing;
    }

    private static string ResolveBasePath(string startPath)
    {
        var startDir = new DirectoryInfo(startPath);

        // 1) Prefer repository root marker (AIChat.sln)
        var dir = startDir;
        while (dir != null)
        {
            if (File.Exists(Path.Combine(dir.FullName, "AIChat.sln")))
            {
                return dir.FullName;
            }
            dir = dir.Parent;
        }

        // 2) Fallback: nearest folder containing config/settings.json
        dir = startDir;
        while (dir != null)
        {
            if (File.Exists(Path.Combine(dir.FullName, "config", "settings.json")))
            {
                return dir.FullName;
            }
            dir = dir.Parent;
        }

        // 3) Last resort: runtime base directory
        return startPath;
    }

    private async void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        try
        {
            LocalLogger.Info("MainWindow_Loaded start.");
            // Load settings
            _settingsManager = new SettingsManager(_runtimeBasePath, _configBasePath);
            await _settingsManager.LoadAsync();
            LocalLogger.Info("Settings loaded.");

            var settings = _settingsManager.Settings;
            var mcpConfigTouched = false;
            if (SyncSearxngUrlIntoMcpConfig(settings.Searxng.Url))
            {
                mcpConfigTouched = true;
            }
            if (SyncVisionConfigIntoMcpConfig(settings.AI.Vision))
            {
                mcpConfigTouched = true;
            }
            if (mcpConfigTouched)
            {
                await _settingsManager.SaveMcpConfigAsync();
            }
            _currentMode = settings.Sidebar.Mode;

            // Setup sidebar mode
            _appBarManager = new AppBarManager(this);
            _floatingManager = new FloatingManager(this);

            if (_currentMode == "appbar")
            {
                _appBarManager.Register(settings.Sidebar.Width, settings.Sidebar.Monitor);
            }
            else
            {
                _floatingManager.Activate(settings.Sidebar.Width, settings.Sidebar.Monitor);
            }

            // Initialize WebView2
            await webView.EnsureCoreWebView2Async();

            // Setup bridge
            _bridge = new WebViewBridge(webView);
            _bridge.Initialize();
            _bridge.MessageReceived += Bridge_MessageReceived;
            LocalLogger.Info("WebView bridge initialized.");

            // Load Chat UI (prefer exe-side copied assets, fallback to repo assets)
            var exeUiPath = Path.Combine(_configBasePath, "ui", "index.html");
            var repoUiPath = Path.Combine(_runtimeBasePath, "src", "AIChat.ChatUI", "dist", "index.html");
            string? chatUiRoot = null;

            if (File.Exists(exeUiPath))
            {
                chatUiRoot = Path.Combine(_configBasePath, "ui");
            }
            else if (File.Exists(repoUiPath))
            {
                chatUiRoot = Path.Combine(_runtimeBasePath, "src", "AIChat.ChatUI", "dist");
            }

            if (chatUiRoot != null)
            {
                webView.CoreWebView2.SetVirtualHostNameToFolderMapping(
                    "aichat.local",
                    chatUiRoot,
                    Microsoft.Web.WebView2.Core.CoreWebView2HostResourceAccessKind.Allow);
                webView.CoreWebView2.Navigate("https://aichat.local/index.html");
            }
            else
            {
                // Fallback: load embedded minimal UI
                var fallbackHtml = GetFallbackHtml();
                webView.CoreWebView2.NavigateToString(fallbackHtml);
            }

            // Initialize MCP Manager (register only, lazy start)
            _mcpManager = new McpManagerService(_configBasePath);
            await _mcpManager.RegisterServersAsync(_settingsManager.McpConfig);
            LocalLogger.Info("MCP manager registered servers.");

            // Initialize conversation manager
            _conversationManager = new ConversationManager();
            await _conversationManager.LoadConversationsAsync();

            if (_conversationManager.Current.Messages.Count > 0)
            {
                _conversationManager.NewConversation();
                LocalLogger.Info("Created fresh conversation for new session to avoid implicit history context.");
            }

            // Send initial config to frontend
            _bridge.SendConfigUpdate(BuildFrontendConfig());
            HandleGetConversations();
            LocalLogger.Info("Initial config pushed to frontend.");

            // ─── SQLite Database ────────────────────────
            _databaseService = new DatabaseService();
            await _databaseService.InitializeAsync();
            LocalLogger.Info("DatabaseService initialized.");

            // ─── Memory Service ────────────────────────
            _memoryService = new MemoryService(_databaseService);
            await _memoryService.DecayUnusedPreferencesAsync();
            LocalLogger.Info("MemoryService initialized, preference decay executed.");

            // ─── Background Task Manager (TASK-0301) ────────────────────────
            _backgroundTaskManager = new BackgroundTaskManager();
            LocalLogger.Info("BackgroundTaskManager initialized.");

            // Register Toast activation handler
            ToastNotificationManagerCompat.OnActivated += OnToastActivated;
            LocalLogger.Info("Toast activation handler registered.");

            // ─── Workflow Engine (TASK-0401) ────────────────────────
            _workflowManager = new WorkflowManager();
            _workflowRecorder = new WorkflowRecorder();
            _workflowPlayer = new WorkflowPlayer();
            _workflowRecorder.RecordingStateChanged += (recording) =>
            {
                _bridge?.Send("workflow_recording_status", new { recording, steps = _workflowRecorder.CurrentStepCount });
            };
            _workflowRecorder.StepRecorded += (count) =>
            {
                _bridge?.Send("workflow_recording_status", new { recording = true, steps = count });
            };
            _workflowPlayer.PlaybackStateChanged += (playing) =>
            {
                _bridge?.Send("workflow_play_status", new { playing, progress = 0, total = 0 });
            };
            _workflowPlayer.PlaybackProgress += (current, total) =>
            {
                _bridge?.Send("workflow_play_status", new { playing = true, progress = current, total });
            };
            _workflowPlayer.PlaybackError += (error) =>
            {
                _bridge?.Send("workflow_play_status", new { playing = false, error });
            };
            LocalLogger.Info("Workflow engine initialized.");

            // Initialize AI provider + orchestrator after dependent services are ready
            RebuildOrchestratorFromSettings();

            // ─── Clipboard Monitor ────────────────────────
            InitializeClipboardMonitor();

            // ─── Global Hotkeys ────────────────────────
            InitializeHotkeys(settings.Hotkeys);

            // ─── System Tray Icon ────────────────────────
            InitializeNotifyIcon();

            // ─── Bubble Window (悬浮气泡球) ────────────────────────
            InitializeBubbleWindow(settings.Bubble);

            // ─── Start Minimized ────────────────────────
            if (settings.Sidebar.StartMinimized)
            {
                LocalLogger.Info("StartMinimized enabled, hiding window to tray.");
                HideToTray();
            }

            // ─── Start With Windows (ensure registry matches setting) ────────────────────────
            ApplyStartWithWindows(settings.Sidebar.StartWithWindows);
        }
        catch (Exception ex)
        {
            LocalLogger.Error("MainWindow_Loaded failed.", ex);
            System.Diagnostics.Debug.WriteLine($"Initialization error: {ex}");
            System.Windows.MessageBox.Show($"初始化失败: {ex.Message}", "AIChat Error",
                MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    private async void Bridge_MessageReceived(object? sender, BridgeMessage e)
    {
        try
        {
            LocalLogger.Info($"Bridge message received: {e.Type}");
            System.Diagnostics.Debug.WriteLine($"[Bridge->MainWindow] Type: {e.Type}");
            switch (e.Type)
            {
                case "send_message":
                    var payload = JsonSerializer.Deserialize<JsonElement>(
                        JsonSerializer.Serialize(e.Payload));
                    var content = payload.GetProperty("content").GetString();
                    List<AIChat.App.Services.AIProvider.ImageAttachment>? images = null;
                    if (payload.TryGetProperty("images", out var imagesElement) && imagesElement.ValueKind == JsonValueKind.Array)
                    {
                        images = new();
                        foreach (var imgEl in imagesElement.EnumerateArray())
                        {
                            images.Add(new AIChat.App.Services.AIProvider.ImageAttachment
                            {
                                Data = imgEl.GetProperty("data").GetString() ?? "",
                                MimeType = imgEl.GetProperty("mimeType").GetString() ?? "image/png"
                            });
                        }
                    }
                    if (!string.IsNullOrEmpty(content) && _orchestrator != null)
                    {
                        var messageForLlm = content;
                        var imagesForLlm = images;

                        if (images != null && images.Count > 0 && _settingsManager != null)
                        {
                            LocalLogger.Info($"Vision preprocess start. imageCount={images.Count}");
                            _bridge?.Send("vision_preprocess_status", new
                            {
                                status = "running",
                                message = $"正在解析 {images.Count} 张图片...",
                                imageCount = images.Count
                            });
                            try
                            {
                                var visionResult = await _visionPreprocessor.AnalyzeAsync(
                                    _settingsManager.Settings.AI.Vision,
                                    content,
                                    images);

                                messageForLlm = BuildLlmMessageWithVisionContext(content, visionResult);
                                imagesForLlm = null;
                                LocalLogger.Info($"Vision preprocess done. resultLen={visionResult.Length}");
                                _bridge?.Send("vision_preprocess_status", new
                                {
                                    status = "success",
                                    message = "图片解析完成，正在交给主模型推理。",
                                    imageCount = images.Count,
                                    resultLength = visionResult.Length
                                });
                            }
                            catch (Exception ex)
                            {
                                LocalLogger.Error("Vision preprocess failed. Falling back to text-only context.", ex);
                                messageForLlm = BuildLlmMessageWithVisionFailure(content, ex.Message);
                                imagesForLlm = null;
                                _bridge?.Send("vision_preprocess_status", new
                                {
                                    status = "error",
                                    message = "图片解析失败，已降级为文本处理。",
                                    imageCount = images.Count,
                                    error = ex.Message
                                });
                            }
                        }

                        await RunChatProcessingAsync(messageForLlm, imagesForLlm);
                    }
                    break;

                case "new_chat":
                    _conversationManager?.NewConversation();
                    _orchestrator?.ResetForNewChat();
                    _bridge?.Send("chat_cleared", null);
                    HandleGetConversations();
                    break;

                case "get_conversations":
                    HandleGetConversations();
                    break;

                case "load_conversation":
                    HandleLoadConversation(e.Payload);
                    break;

                case "delete_conversation":
                    await HandleDeleteConversation(e.Payload);
                    break;

                case "cancel":
                    _orchestrator?.Cancel();
                    break;

                case "regenerate":
                    await HandleRegenerate(e.Payload);
                    break;

                case "tool_confirm_response":
                    HandleToolConfirmResponse(e.Payload);
                    break;

                case "update_config":
                    await HandleConfigUpdate(e.Payload);
                    break;

                case "get_config":
                    _bridge?.SendConfigUpdate(BuildFrontendConfig());
                    break;

                case "get_mcp_status":
                    HandleGetMcpStatus();
                    break;

                case "toggle_mcp_server":
                    await HandleToggleMcpServer(e.Payload);
                    break;

                case "restart_mcp_server":
                    await HandleRestartMcpServer(e.Payload);
                    break;

                case "update_hotkeys":
                    await HandleUpdateHotkeys(e.Payload);
                    break;

                case "get_hotkey_settings":
                    HandleGetHotkeySettings();
                    break;

                case "clipboard_history_query":
                    await HandleClipboardHistoryQuery(e.Payload);
                    break;

                case "clipboard_action":
                    await HandleClipboardAction(e.Payload);
                    break;

                case "memory_query":
                    await HandleMemoryQuery(e.Payload);
                    break;

                case "memory_action":
                    await HandleMemoryAction(e.Payload);
                    break;

                case "operation_log_query":
                    await HandleOperationLogQuery(e.Payload);
                    break;

                case "operation_log_export":
                    await HandleOperationLogExport(e.Payload);
                    break;

                case "privacy_mode_toggle":
                    await HandlePrivacyModeToggle(e.Payload);
                    break;

                case "privacy_mode_query":
                    HandlePrivacyModeQuery();
                    break;

                case "background_tasks_query":
                    HandleBackgroundTasksQuery();
                    break;

                // ─── Workflow messages (TASK-0401) ────────────────────────
                case "workflow_list_query":
                    await HandleWorkflowListQuery();
                    break;

                case "workflow_start_recording":
                    HandleWorkflowStartRecording();
                    break;

                case "workflow_stop_recording":
                    await HandleWorkflowStopRecording(e.Payload);
                    break;

                case "workflow_preview_query":
                    await HandleWorkflowPreviewQuery(e.Payload);
                    break;

                case "workflow_play":
                    await HandleWorkflowPlay(e.Payload);
                    break;

                case "workflow_cancel_play":
                    HandleWorkflowCancelPlay();
                    break;

                case "workflow_delete":
                    await HandleWorkflowDelete(e.Payload);
                    break;

                case "workflow_rename":
                    await HandleWorkflowRename(e.Payload);
                    break;

                default:
                    LocalLogger.Warn($"Unknown bridge message type: {e.Type}");
                    System.Diagnostics.Debug.WriteLine($"[Bridge->MainWindow] Unknown message type: {e.Type}");
                    break;
            }
        }
        catch (Exception ex)
        {
            LocalLogger.Error("Bridge_MessageReceived error.", ex);
            _bridge?.SendError(ex.Message);
        }
    }

    private async Task HandleConfigUpdate(object? payload)
    {
        if (payload == null || _settingsManager == null) return;

        LocalLogger.Info("HandleConfigUpdate start.");

        var json = JsonSerializer.Serialize(payload);
        var update = JsonSerializer.Deserialize<JsonElement>(json);
        var settings = _settingsManager.Settings;

        var requiresAiRebuild = false;
        var searxngUrlChanged = false;
        var visionConfigChanged = false;
        var mcpConfigChanged = false;
        var startWithWindowsChanged = false;

        if (update.TryGetProperty("settingsJson", out var settingsJsonEl) &&
            settingsJsonEl.ValueKind == JsonValueKind.String)
        {
            var settingsJson = settingsJsonEl.GetString();
            if (!string.IsNullOrWhiteSpace(settingsJson))
            {
                var parsed = JsonSerializer.Deserialize<AppSettings>(settingsJson)
                    ?? throw new Exception("Invalid settings.json content.");
                _settingsManager.SetSettings(parsed);
                settings = _settingsManager.Settings;
                requiresAiRebuild = true;
            }
        }

        if (update.TryGetProperty("mcpServersJson", out var mcpJsonEl) &&
            mcpJsonEl.ValueKind == JsonValueKind.String)
        {
            var mcpJson = mcpJsonEl.GetString();
            if (!string.IsNullOrWhiteSpace(mcpJson))
            {
                var parsedMcp = SettingsManager.ParseMcpConfig(mcpJson);
                _settingsManager.SetMcpConfig(parsedMcp);
                mcpConfigChanged = true;
            }
        }

        var provider = _settingsManager.GetDefaultProvider();

        if (update.TryGetProperty("providerName", out var providerNameEl))
        {
            var providerName = providerNameEl.GetString()?.Trim();
            if (!string.IsNullOrWhiteSpace(providerName))
            {
                var matched = settings.AI.Providers.FirstOrDefault(p =>
                    string.Equals(p.Name, providerName, StringComparison.OrdinalIgnoreCase));
                if (matched != null)
                {
                    foreach (var p in settings.AI.Providers) p.IsDefault = false;
                    matched.IsDefault = true;
                    provider = matched;
                    requiresAiRebuild = true;
                }
                else
                {
                    foreach (var p in settings.AI.Providers) p.IsDefault = false;

                    var created = new AIProviderConfig
                    {
                        Name = providerName,
                        BaseUrl = provider.BaseUrl,
                        ApiKey = provider.ApiKey,
                        Model = provider.Model,
                        IsDefault = true
                    };

                    settings.AI.Providers.Add(created);
                    provider = created;
                    requiresAiRebuild = true;
                }
            }
        }

        if (update.TryGetProperty("apiBase", out var apiBaseEl))
        {
            var apiBase = apiBaseEl.GetString();
            if (!string.IsNullOrWhiteSpace(apiBase))
            {
                provider.BaseUrl = apiBase.Trim();
                requiresAiRebuild = true;
            }
        }

        if (update.TryGetProperty("apiKey", out var apiKeyEl))
        {
            provider.ApiKey = apiKeyEl.GetString() ?? "";
            requiresAiRebuild = true;
            LocalLogger.Info($"Config update: apiKey updated for provider={provider.Name}");
        }

        if (update.TryGetProperty("model", out var modelEl))
        {
            var model = modelEl.GetString();
            if (!string.IsNullOrWhiteSpace(model))
            {
                provider.Model = model.Trim();
                requiresAiRebuild = true;
            }
        }

        if (update.TryGetProperty("visionProviderName", out var visionProviderNameEl))
        {
            var providerName = visionProviderNameEl.GetString();
            if (!string.IsNullOrWhiteSpace(providerName))
            {
                settings.AI.Vision.ProviderName = providerName.Trim();
                visionConfigChanged = true;
            }
        }

        if (update.TryGetProperty("visionApiBase", out var visionApiBaseEl))
        {
            var baseUrl = visionApiBaseEl.GetString();
            if (!string.IsNullOrWhiteSpace(baseUrl))
            {
                settings.AI.Vision.ApiBase = baseUrl.Trim();
                visionConfigChanged = true;
            }
        }

        if (update.TryGetProperty("visionApiKey", out var visionApiKeyEl))
        {
            settings.AI.Vision.ApiKey = visionApiKeyEl.GetString() ?? "";
            visionConfigChanged = true;
        }

        if (update.TryGetProperty("visionModel", out var visionModelEl))
        {
            var visionModel = visionModelEl.GetString();
            if (!string.IsNullOrWhiteSpace(visionModel))
            {
                settings.AI.Vision.Model = visionModel.Trim();
                visionConfigChanged = true;
            }
        }

        if (update.TryGetProperty("visionApiPath", out var visionApiPathEl))
        {
            var visionApiPath = visionApiPathEl.GetString();
            if (!string.IsNullOrWhiteSpace(visionApiPath))
            {
                settings.AI.Vision.ApiPath = visionApiPath.Trim();
                visionConfigChanged = true;
            }
        }

        if (update.TryGetProperty("maxToolCallRounds", out var roundsEl) && roundsEl.TryGetInt32(out var rounds))
        {
            settings.AI.MaxToolCallRounds = Math.Clamp(rounds, 1, 100);
            requiresAiRebuild = true;
        }

        if (update.TryGetProperty("systemPromptOverride", out var promptEl))
        {
            var prompt = promptEl.GetString();
            settings.AI.SystemPromptOverride = string.IsNullOrWhiteSpace(prompt) ? null : prompt;
            requiresAiRebuild = true;
        }

        if (update.TryGetProperty("theme", out var theme))
        {
            settings.Sidebar.Theme = theme.GetString() ?? "system";
        }

        if (update.TryGetProperty("mode", out var mode))
        {
            var newMode = mode.GetString() ?? "appbar";
            SwitchMode(newMode);
        }

        if (update.TryGetProperty("sidebarWidth", out var widthEl) && widthEl.TryGetInt32(out var width))
        {
            settings.Sidebar.Width = Math.Clamp(width, 280, 800);
            ApplySidebarWidth(settings.Sidebar.Width);
        }

        if (update.TryGetProperty("startWithWindows", out var startWinEl) &&
            (startWinEl.ValueKind == JsonValueKind.True || startWinEl.ValueKind == JsonValueKind.False))
        {
            var nextStartWithWindows = startWinEl.GetBoolean();
            startWithWindowsChanged = settings.Sidebar.StartWithWindows != nextStartWithWindows;
            settings.Sidebar.StartWithWindows = nextStartWithWindows;
        }

        if (update.TryGetProperty("startMinimized", out var startMinEl) &&
            (startMinEl.ValueKind == JsonValueKind.True || startMinEl.ValueKind == JsonValueKind.False))
        {
            settings.Sidebar.StartMinimized = startMinEl.GetBoolean();
        }

        if (update.TryGetProperty("searxngUrl", out var searxngUrlEl))
        {
            var newUrl = searxngUrlEl.GetString();
            if (!string.IsNullOrWhiteSpace(newUrl) && !string.Equals(settings.Searxng.Url, newUrl.Trim(), StringComparison.OrdinalIgnoreCase))
            {
                settings.Searxng.Url = newUrl.Trim();
                searxngUrlChanged = true;
            }
        }

        if (update.TryGetProperty("searxngAutoStartDocker", out var autoDockerEl) &&
            (autoDockerEl.ValueKind == JsonValueKind.True || autoDockerEl.ValueKind == JsonValueKind.False))
        {
            settings.Searxng.AutoStartDocker = autoDockerEl.GetBoolean();
        }

        // Handle hotkey settings update via the general config path
        if (update.TryGetProperty("hotkeySettings", out var hotkeyEl) &&
            hotkeyEl.ValueKind == JsonValueKind.Object)
        {
            try
            {
                var hotkeySettings = JsonSerializer.Deserialize<HotkeySettings>(hotkeyEl.GetRawText());
                if (hotkeySettings != null)
                {
                    settings.Hotkeys = hotkeySettings;
                    _hotkeyManager?.RegisterFromSettings(hotkeySettings);
                    LocalLogger.Info("Hotkey settings updated via config update.");
                }
            }
            catch (Exception ex)
            {
                LocalLogger.Error("Failed to parse hotkeySettings in config update.", ex);
            }
        }

        // Handle privacy mode settings via the general config path (TASK-0303)
        if (update.TryGetProperty("privacyMode", out var privacyEl) &&
            privacyEl.ValueKind == JsonValueKind.Object)
        {
            try
            {
                if (privacyEl.TryGetProperty("enabled", out var privEnabledEl) &&
                    (privEnabledEl.ValueKind == JsonValueKind.True || privEnabledEl.ValueKind == JsonValueKind.False))
                {
                    var newEnabled = privEnabledEl.GetBoolean();
                    if (newEnabled != settings.Privacy.Enabled)
                    {
                        await TogglePrivacyModeAsync(newEnabled);
                    }
                }
            }
            catch (Exception ex)
            {
                LocalLogger.Error("Failed to parse privacyMode in config update.", ex);
            }
        }

        await _settingsManager.SaveSettingsAsync();
        LocalLogger.Info("Settings saved to disk.");

        if (startWithWindowsChanged)
        {
            ApplyStartWithWindows(settings.Sidebar.StartWithWindows);
        }

        if (SyncVisionConfigIntoMcpConfig(settings.AI.Vision))
        {
            await _settingsManager.SaveMcpConfigAsync();
            visionConfigChanged = true;
        }

        if (mcpConfigChanged)
        {
            await _settingsManager.SaveMcpConfigAsync();
            await ReloadMcpManagerAsync();
            requiresAiRebuild = true;
        }

        if (searxngUrlChanged)
        {
            var webSearch = _settingsManager.McpConfig.Servers.FirstOrDefault(s => s.Name == "web-search");
            if (webSearch != null)
            {
                webSearch.Env ??= new System.Collections.Generic.Dictionary<string, string>();
                webSearch.Env["SEARXNG_URL"] = settings.Searxng.Url;
                await _settingsManager.SaveMcpConfigAsync();

                if (_mcpManager != null && webSearch.Enabled)
                {
                    try { await _mcpManager.RestartServerAsync("web-search"); }
                    catch { }
                }
            }
        }

        if (visionConfigChanged)
        {
            var touched = SyncVisionConfigIntoMcpConfig(settings.AI.Vision);
            if (touched)
            {
                await _settingsManager.SaveMcpConfigAsync();
            }

            var windowManager = _settingsManager.McpConfig.Servers.FirstOrDefault(s => s.Name == "window-manager");
            if (_mcpManager != null && windowManager?.Enabled == true)
            {
                try { await _mcpManager.RestartServerAsync("window-manager"); }
                catch { }
            }
        }

        if (requiresAiRebuild)
        {
            RebuildOrchestratorFromSettings();
        }

        _bridge?.SendConfigUpdate(BuildFrontendConfig());
        LocalLogger.Info("HandleConfigUpdate done; config pushed back to frontend.");
    }

    private void RebuildOrchestratorFromSettings()
    {
        if (_settingsManager == null || _mcpManager == null || _conversationManager == null || _bridge == null)
            return;

        _aiProvider?.Dispose();
        var providerConfig = _settingsManager.GetDefaultProvider();
        _aiProvider = new OpenAICompatibleProvider(providerConfig);

        _orchestrator = new ChatOrchestrator(
            _aiProvider,
            _mcpManager,
            _conversationManager,
            _bridge,
            _settingsManager.Settings.AI.MaxToolCallRounds,
            _memoryService,
            _databaseService,
            _backgroundTaskManager,
            _workflowManager,
            _workflowPlayer,
            _settingsManager.Settings.AI.SystemPromptOverride);

        // Sync privacy settings to orchestrator (TASK-0303)
        _orchestrator.SetPrivacySettings(_settingsManager.Settings.Privacy);
    }

    // ─── Global Hotkeys ────────────────────────

    private void InitializeHotkeys(HotkeySettings hotkeySettings)
    {
        try
        {
            _hotkeyManager = new HotkeyManager(this);
            _hotkeyManager.Initialize();

            _hotkeyManager.ClipboardCaptureStateChanged += (capturing) =>
            {
                _clipboardMonitor?.SetIgnoreSelfWrite(capturing);
            };

            _hotkeyManager.HotkeyTriggered += OnHotkeyTriggered;
            _hotkeyManager.HotkeyRegistrationFailed += OnHotkeyRegistrationFailed;

            _hotkeyManager.RegisterFromSettings(hotkeySettings);
            LocalLogger.Info("Global hotkeys initialized.");
        }
        catch (Exception ex)
        {
            LocalLogger.Error("InitializeHotkeys failed (non-fatal).", ex);
        }
    }

    private void OnHotkeyTriggered(string action, string? selectedText)
    {
        LocalLogger.Info($"Hotkey triggered: action={action}, hasText={selectedText != null}");

        switch (action)
        {
            case "activate":
                // Toggle window visibility
                if (IsVisible)
                {
                    HideToTray();
                }
                else
                {
                    ShowFromTray();
                }
                break;

            case "translate":
                ShowFromTray();
                if (!string.IsNullOrWhiteSpace(selectedText) && _orchestrator != null)
                {
                    _bridge?.SendHotkeyTriggered(action, selectedText);
                    _ = RunChatProcessingAsync($"请将以下文本翻译为中文（如果原文是中文则翻译为英文）：\n\n{selectedText}");
                }
                else
                {
                    LocalLogger.Warn("Hotkey translate skipped: selected text capture failed or empty selection.");
                    _bridge?.SendHotkeyTriggered(action, null);
                }
                break;

            case "explain":
                ShowFromTray();
                if (!string.IsNullOrWhiteSpace(selectedText) && _orchestrator != null)
                {
                    _bridge?.SendHotkeyTriggered(action, selectedText);
                    _ = RunChatProcessingAsync($"请解释以下代码/文本：\n\n{selectedText}");
                }
                else
                {
                    LocalLogger.Warn("Hotkey explain skipped: selected text capture failed or empty selection.");
                    _bridge?.SendHotkeyTriggered(action, null);
                }
                break;

            case "screenshot":
                ShowFromTray();
                _bridge?.SendHotkeyTriggered(action, null);
                // Screenshot analysis: notify frontend, the AI can use mcp-window-manager screenshot tool
                if (_orchestrator != null)
                {
                    _ = RunChatProcessingAsync("请截取当前屏幕并分析截图内容。");
                }
                break;

            default:
                LocalLogger.Warn($"Unknown hotkey action: {action}");
                break;
        }
    }

    private void OnHotkeyRegistrationFailed(string action, string keyCombo, string errorMsg)
    {
        LocalLogger.Warn($"Hotkey registration failed: {action} ({keyCombo}): {errorMsg}");
        // Notify frontend about the failure
        _bridge?.Send("hotkey_error", new { action, keyCombo, message = errorMsg });
    }

    private async Task HandleUpdateHotkeys(object? payload)
    {
        if (payload == null || _settingsManager == null) return;

        try
        {
            var json = JsonSerializer.Serialize(payload);
            var hotkeySettings = JsonSerializer.Deserialize<HotkeySettings>(json);
            if (hotkeySettings != null)
            {
                _settingsManager.Settings.Hotkeys = hotkeySettings;
                await _settingsManager.SaveSettingsAsync();

                _hotkeyManager?.RegisterFromSettings(hotkeySettings);

                _bridge?.Send("hotkey_settings_updated", new
                {
                    enabled = hotkeySettings.Enabled,
                    bindings = hotkeySettings.Bindings
                });

                LocalLogger.Info("Hotkey settings updated and re-registered.");
            }
        }
        catch (Exception ex)
        {
            LocalLogger.Error("HandleUpdateHotkeys error.", ex);
            _bridge?.SendError($"更新热键配置失败: {ex.Message}");
        }
    }

    private void HandleGetHotkeySettings()
    {
        if (_settingsManager == null) return;

        var settings = _settingsManager.Settings.Hotkeys;
        _bridge?.Send("hotkey_settings", new
        {
            enabled = settings.Enabled,
            bindings = settings.Bindings
        });
    }

    // ─── Clipboard Monitor ────────────────────────

    private void InitializeClipboardMonitor()
    {
        if (_databaseService == null) return;

        try
        {
            _clipboardMonitor = new ClipboardMonitorService(this, _databaseService);
            _clipboardMonitor.NewEntryReceived += OnClipboardNewEntry;
            _clipboardMonitor.StartListening();
            LocalLogger.Info("Clipboard monitor initialized.");
        }
        catch (Exception ex)
        {
            LocalLogger.Error("InitializeClipboardMonitor failed (non-fatal).", ex);
        }
    }

    private void OnClipboardNewEntry(ClipboardEntry entry, string? aiSuggestion)
    {
        // 推送新条目到前端
        _bridge?.SendClipboardNewEntry(entry, aiSuggestion);
    }

    private async Task HandleClipboardHistoryQuery(object? payload)
    {
        if (_databaseService == null || payload == null) return;

        try
        {
            var json = JsonSerializer.Serialize(payload);
            var data = JsonSerializer.Deserialize<JsonElement>(json);

            var page = data.TryGetProperty("page", out var pageEl) && pageEl.TryGetInt32(out var p) ? p : 1;
            var pageSize = data.TryGetProperty("pageSize", out var sizeEl) && sizeEl.TryGetInt32(out var s) ? s : 20;
            var search = data.TryGetProperty("search", out var searchEl) ? searchEl.GetString() : null;

            var entries = await _databaseService.GetClipboardHistoryAsync(page, pageSize, search);
            var total = await _databaseService.GetClipboardCountAsync(search);

            _bridge?.SendClipboardHistoryResult(entries, total, page);
        }
        catch (Exception ex)
        {
            LocalLogger.Error("HandleClipboardHistoryQuery error.", ex);
        }
    }

    private async Task HandleClipboardAction(object? payload)
    {
        if (_databaseService == null || payload == null) return;

        try
        {
            var json = JsonSerializer.Serialize(payload);
            var data = JsonSerializer.Deserialize<JsonElement>(json);

            var action = data.TryGetProperty("action", out var actionEl) ? actionEl.GetString() : null;
            var id = data.TryGetProperty("id", out var idEl) && idEl.TryGetInt32(out var entryId) ? entryId : 0;

            switch (action)
            {
                case "pin":
                    if (id > 0) await _databaseService.ToggleClipboardPinAsync(id);
                    break;

                case "delete":
                    if (id > 0) await _databaseService.DeleteClipboardEntryAsync(id);
                    break;

                case "copy":
                    if (id > 0)
                    {
                        // Find specific entry to copy
                        var allEntries = await _databaseService.GetClipboardHistoryAsync(1, 500);
                        var entry = allEntries.FirstOrDefault(e => e.Id == id);
                        if (entry != null)
                        {
                            // Set ignore flag before writing to clipboard
                            _clipboardMonitor?.SetIgnoreSelfWrite(true);
                            Dispatcher.Invoke(() =>
                            {
                                try
                                {
                                    System.Windows.Clipboard.SetText(entry.Content);
                                }
                                catch (Exception ex)
                                {
                                    LocalLogger.Error("Clipboard copy failed.", ex);
                                    _clipboardMonitor?.SetIgnoreSelfWrite(false);
                                }
                            });
                        }
                    }
                    break;

                case "clear_all":
                    await _databaseService.ClearAllClipboardAsync(includePinned: true);
                    break;
            }

            // 操作后发送更新后的数据给前端
            var updatedEntries = await _databaseService.GetClipboardHistoryAsync(1, 20);
            var total = await _databaseService.GetClipboardCountAsync();
            _bridge?.SendClipboardHistoryResult(updatedEntries, total, 1);

            LocalLogger.Info($"HandleClipboardAction: action={action}, id={id}");
        }
        catch (Exception ex)
        {
            LocalLogger.Error("HandleClipboardAction error.", ex);
        }
    }

    // ─── Memory/Preference Handlers (TASK-0202) ────────────────

    private async Task HandleMemoryQuery(object? payload)
    {
        if (_memoryService == null || _bridge == null) return;

        try
        {
            string? search = null;
            if (payload != null)
            {
                var json = JsonSerializer.Serialize(payload);
                var data = JsonSerializer.Deserialize<JsonElement>(json);
                search = data.TryGetProperty("search", out var searchEl) ? searchEl.GetString() : null;
            }

            var preferences = await _memoryService.SearchPreferencesAsync(search);
            _bridge.SendMemoryResult(preferences);
        }
        catch (Exception ex)
        {
            LocalLogger.Error("HandleMemoryQuery error.", ex);
        }
    }

    private async Task HandleMemoryAction(object? payload)
    {
        if (_memoryService == null || _bridge == null || payload == null) return;

        try
        {
            var json = JsonSerializer.Serialize(payload);
            var data = JsonSerializer.Deserialize<JsonElement>(json);

            var action = data.TryGetProperty("action", out var actionEl) ? actionEl.GetString() : null;
            var id = data.TryGetProperty("id", out var idEl) && idEl.TryGetInt32(out var prefId) ? prefId : 0;

            switch (action)
            {
                case "edit":
                    var newValue = data.TryGetProperty("value", out var valueEl) ? valueEl.GetString() : null;
                    if (id > 0 && newValue != null)
                    {
                        await _memoryService.EditPreferenceByIdAsync(id, newValue);
                        _bridge.SendMemoryActionResult("edit", true, "偏好已更新");
                    }
                    break;

                case "delete":
                    if (id > 0)
                    {
                        await _memoryService.DeletePreferenceByIdAsync(id);
                        _bridge.SendMemoryActionResult("delete", true, "偏好已删除");
                    }
                    break;

                case "clear_all":
                    await _memoryService.ClearAllPreferencesAsync();
                    _bridge.SendMemoryActionResult("clear_all", true, "所有偏好已清除");
                    break;
            }

            // 操作后发送更新后的数据给前端
            var updatedPrefs = await _memoryService.GetAllPreferencesAsync();
            _bridge.SendMemoryResult(updatedPrefs);

            LocalLogger.Info($"HandleMemoryAction: action={action}, id={id}");
        }
        catch (Exception ex)
        {
            LocalLogger.Error("HandleMemoryAction error.", ex);
            _bridge.SendMemoryActionResult("error", false, ex.Message);
        }
    }

    // ─── Operation Log Handlers (TASK-0203) ────────────────

    private async Task HandleOperationLogQuery(object? payload)
    {
        if (_databaseService == null || _bridge == null || payload == null) return;

        try
        {
            var json = JsonSerializer.Serialize(payload);
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;

            DateTime? from = null, to = null;
            string? riskLevel = null, toolName = null, status = null;
            int page = 1, pageSize = 50;

            if (root.TryGetProperty("from", out var fromEl) && fromEl.ValueKind == JsonValueKind.String)
            {
                var fromStr = fromEl.GetString();
                if (!string.IsNullOrEmpty(fromStr) && DateTime.TryParse(fromStr, out var fromDt))
                    from = fromDt;
            }
            if (root.TryGetProperty("to", out var toEl) && toEl.ValueKind == JsonValueKind.String)
            {
                var toStr = toEl.GetString();
                if (!string.IsNullOrEmpty(toStr) && DateTime.TryParse(toStr, out var toDt))
                    to = toDt.Date.AddDays(1).AddSeconds(-1); // 包含当天整天
            }
            if (root.TryGetProperty("riskLevel", out var riskEl) && riskEl.ValueKind == JsonValueKind.String)
                riskLevel = riskEl.GetString();
            if (root.TryGetProperty("toolName", out var toolEl) && toolEl.ValueKind == JsonValueKind.String)
                toolName = toolEl.GetString();
            if (root.TryGetProperty("status", out var statusEl) && statusEl.ValueKind == JsonValueKind.String)
                status = statusEl.GetString();
            if (root.TryGetProperty("page", out var pageEl) && pageEl.TryGetInt32(out var p))
                page = p;
            if (root.TryGetProperty("pageSize", out var psEl) && psEl.TryGetInt32(out var ps))
                pageSize = ps;

            var logs = await _databaseService.QueryLogsAsync(from, to, riskLevel, toolName, page, pageSize, status);
            var total = await _databaseService.GetLogCountAsync(from, to, riskLevel, toolName, status);
            var stats = await _databaseService.GetLogStatsAsync();

            _bridge.SendOperationLogResult(logs, total, page, stats);
            LocalLogger.Info($"HandleOperationLogQuery: returned {logs.Count} logs, total={total}, page={page}");
        }
        catch (Exception ex)
        {
            LocalLogger.Error("HandleOperationLogQuery error.", ex);
            _bridge?.SendError(ex.Message);
        }
    }

    private async Task HandleOperationLogExport(object? payload)
    {
        if (_databaseService == null || _bridge == null) return;

        try
        {
            DateTime? from = null, to = null;
            string? riskLevel = null, toolName = null, status = null;

            if (payload != null)
            {
                var json = JsonSerializer.Serialize(payload);
                using var doc = JsonDocument.Parse(json);
                var root = doc.RootElement;

                if (root.TryGetProperty("from", out var fromEl) && fromEl.ValueKind == JsonValueKind.String)
                {
                    var fromStr = fromEl.GetString();
                    if (!string.IsNullOrEmpty(fromStr) && DateTime.TryParse(fromStr, out var fromDt))
                        from = fromDt;
                }
                if (root.TryGetProperty("to", out var toEl) && toEl.ValueKind == JsonValueKind.String)
                {
                    var toStr = toEl.GetString();
                    if (!string.IsNullOrEmpty(toStr) && DateTime.TryParse(toStr, out var toDt))
                        to = toDt.Date.AddDays(1).AddSeconds(-1);
                }
                if (root.TryGetProperty("riskLevel", out var riskEl) && riskEl.ValueKind == JsonValueKind.String)
                    riskLevel = riskEl.GetString();
                if (root.TryGetProperty("toolName", out var toolEl) && toolEl.ValueKind == JsonValueKind.String)
                    toolName = toolEl.GetString();
                if (root.TryGetProperty("status", out var statusEl) && statusEl.ValueKind == JsonValueKind.String)
                    status = statusEl.GetString();
            }

            var csv = await _databaseService.ExportLogsCsvAsync(from, to, riskLevel, toolName, status);
            _bridge.SendOperationLogExportResult(csv);
            LocalLogger.Info($"HandleOperationLogExport: csvLen={csv.Length}");
        }
        catch (Exception ex)
        {
            LocalLogger.Error("HandleOperationLogExport error.", ex);
            _bridge?.SendError(ex.Message);
        }
    }

    private object BuildFrontendConfig()
    {
        if (_settingsManager == null)
        {
            return new { theme = "system", mode = _currentMode };
        }

        var settings = _settingsManager.Settings;
        var provider = _settingsManager.GetDefaultProvider();

        return new
        {
            theme = settings.Sidebar.Theme,
            mode = _currentMode,
            providerName = provider.Name,
            apiBase = provider.BaseUrl,
            apiKey = provider.ApiKey,
            model = provider.Model,
            visionProviderName = settings.AI.Vision.ProviderName,
            visionApiBase = settings.AI.Vision.ApiBase,
            visionApiKey = settings.AI.Vision.ApiKey,
            visionModel = settings.AI.Vision.Model,
            visionApiPath = settings.AI.Vision.ApiPath,
            maxToolCallRounds = settings.AI.MaxToolCallRounds,
            systemPromptOverride = settings.AI.SystemPromptOverride,
            sidebarWidth = settings.Sidebar.Width,
            startWithWindows = settings.Sidebar.StartWithWindows,
            startMinimized = settings.Sidebar.StartMinimized,
            searxngUrl = settings.Searxng.Url,
            searxngAutoStartDocker = settings.Searxng.AutoStartDocker,
            hotkeySettings = new
            {
                enabled = settings.Hotkeys.Enabled,
                bindings = settings.Hotkeys.Bindings
            },
            privacyMode = new
            {
                enabled = settings.Privacy.Enabled,
                requirePassword = settings.Privacy.RequirePasswordToDisable,
                alwaysConfirmTools = settings.Privacy.AlwaysConfirmTools
            },
            settingsJson = JsonSerializer.Serialize(settings, new JsonSerializerOptions { WriteIndented = true }),
            mcpServersJson = JsonSerializer.Serialize(_settingsManager.McpConfig, new JsonSerializerOptions { WriteIndented = true })
        };
    }

    private static string BuildLlmMessageWithVisionContext(string userContent, string visionResult)
    {
        return $"{userContent}\n\n" +
               "[图像识别模型解析结果]\n" +
               $"{visionResult}\n\n" +
               "请将上述图像解析结果作为本轮事实依据，与用户文字问题联合推理并给出最终答案。";
    }

    private static string BuildLlmMessageWithVisionFailure(string userContent, string error)
    {
        return $"{userContent}\n\n" +
               "[图像识别模型解析失败]\n" +
               $"错误信息：{error}\n\n" +
               "图片未成功解析。请先向用户说明无法读取图片内容，并引导用户重新上传或提供更清晰图片。";
    }

    private bool SyncSearxngUrlIntoMcpConfig(string? searxngUrl)
    {
        if (_settingsManager == null || string.IsNullOrWhiteSpace(searxngUrl))
        {
            return false;
        }

        var webSearch = _settingsManager.McpConfig.Servers.FirstOrDefault(s => s.Name == "web-search");
        if (webSearch == null)
        {
            return false;
        }

        webSearch.Env ??= new System.Collections.Generic.Dictionary<string, string>();
        var next = searxngUrl.Trim();
        var current = webSearch.Env.TryGetValue("SEARXNG_URL", out var oldVal) ? oldVal : null;
        if (string.Equals(current, next, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        webSearch.Env["SEARXNG_URL"] = next;
        LocalLogger.Info($"SyncSearxngUrlIntoMcpConfig set web-search SEARXNG_URL={next}");
        return true;
    }

    private bool SyncVisionConfigIntoMcpConfig(VisionSettings? vision)
    {
        if (_settingsManager == null || vision == null)
        {
            return false;
        }

        var windowManager = _settingsManager.McpConfig.Servers.FirstOrDefault(s => s.Name == "window-manager");
        if (windowManager == null)
        {
            return false;
        }

        windowManager.Env ??= new System.Collections.Generic.Dictionary<string, string>();
        var changed = false;

        changed |= SetEnvIfChanged(windowManager.Env, "VISION_API_BASE", vision.ApiBase?.Trim() ?? "");
        changed |= SetEnvIfChanged(windowManager.Env, "VISION_API_KEY", vision.ApiKey ?? "");
        changed |= SetEnvIfChanged(windowManager.Env, "VISION_MODEL", vision.Model?.Trim() ?? "");
        changed |= SetEnvIfChanged(windowManager.Env, "VISION_API_PATH", vision.ApiPath?.Trim() ?? "");

        if (changed)
        {
            LocalLogger.Info("SyncVisionConfigIntoMcpConfig updated window-manager VISION_* env vars.");
        }

        return changed;
    }

    private static bool SetEnvIfChanged(System.Collections.Generic.Dictionary<string, string> env, string key, string value)
    {
        if (env.TryGetValue(key, out var current) && string.Equals(current, value, StringComparison.Ordinal))
        {
            return false;
        }

        env[key] = value;
        return true;
    }

    private async Task ReloadMcpManagerAsync()
    {
        if (_settingsManager == null) return;

        LocalLogger.Warn("ReloadMcpManagerAsync start.");
        _mcpManager?.Dispose();
        _mcpManager = new McpManagerService(_configBasePath);
        await _mcpManager.RegisterServersAsync(_settingsManager.McpConfig);
        LocalLogger.Warn("ReloadMcpManagerAsync done.");
    }

    private void ApplySidebarWidth(int width)
    {
        LocalLogger.Info($"ApplySidebarWidth width={width}, mode={_currentMode}");
        var monitorIndex = _settingsManager?.Settings.Sidebar.Monitor ?? -1;
        if (_currentMode == "appbar")
        {
            _appBarManager?.Unregister();
            _appBarManager?.Register(width, monitorIndex);
        }
        else
        {
            _floatingManager?.Activate(width, monitorIndex);
        }
    }

    private void SwitchMode(string newMode)
    {
        if (newMode == _currentMode) return;

        LocalLogger.Info($"SwitchMode {_currentMode} -> {newMode}");

        var width = _settingsManager?.Settings.Sidebar.Width ?? 400;

        if (_currentMode == "appbar")
        {
            _appBarManager?.Unregister();
        }
        else
        {
            _floatingManager?.Deactivate();
        }

        _currentMode = newMode;

        var monitorIndex = _settingsManager?.Settings.Sidebar.Monitor ?? -1;
        if (newMode == "appbar")
        {
            _appBarManager?.Register(width, monitorIndex);
        }
        else
        {
            _floatingManager?.Activate(width, monitorIndex);
        }

        if (_settingsManager != null)
        {
            _settingsManager.Settings.Sidebar.Mode = newMode;
        }
    }

    private void TitleBar_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        // Allow dragging only in floating mode
        if (_currentMode == "floating")
        {
            DragMove();
        }
    }

    private void ToggleMode_Click(object sender, RoutedEventArgs e)
    {
        LocalLogger.Info("ToggleMode_Click invoked.");
        SwitchMode(_currentMode == "appbar" ? "floating" : "appbar");
        _bridge?.SendConfigUpdate(new { mode = _currentMode });
    }

    private void Settings_Click(object sender, RoutedEventArgs e)
    {
        LocalLogger.Info("Settings_Click invoked.");
        _bridge?.Send("show_settings", null);
    }

    private void McpPanel_Click(object sender, RoutedEventArgs e)
    {
        LocalLogger.Info("McpPanel_Click invoked.");
        _bridge?.Send("show_mcp_panel", null);
    }

    private void HideToBubble_Click(object sender, RoutedEventArgs e)
    {
        LocalLogger.Info("HideToBubble_Click invoked — hiding to bubble.");

        // 确保气泡球可见
        if (_bubbleWindow == null)
        {
            var settings = _settingsManager?.Settings.Bubble ?? new BubbleSettings();
            settings.Enabled = true;
            InitializeBubbleWindow(settings);
        }
        else if (!_bubbleWindow.IsVisible)
        {
            _bubbleWindow.Show();
        }

        if (_settingsManager != null)
        {
            _settingsManager.Settings.Bubble.Enabled = true;
            _ = _settingsManager.SaveSettingsAsync();
        }

        // 隐藏主窗口到托盘
        HideToTray();
    }

    private void Close_Click(object sender, RoutedEventArgs e)
    {
        LocalLogger.Info("Close_Click invoked — hiding to tray.");
        HideToTray();
    }

    private async void MainWindow_Closing(object? sender, System.ComponentModel.CancelEventArgs e)
    {
        // If not explicitly exiting via tray menu, hide to tray instead
        if (!_reallyClosing)
        {
            e.Cancel = true;
            HideToTray();
            return;
        }

        if (_isShuttingDown) return;

        e.Cancel = true;
        _isShuttingDown = true;

        try
        {
            LocalLogger.Info("MainWindow_Closing start (real exit).");
            _notifyIcon?.Dispose();
            _notifyIcon = null;

            _workflowMiniControlWindow?.Close();
            _workflowMiniControlWindow = null;

            _bubbleWindow?.Close();
            _bubbleWindow = null;

            _hotkeyManager?.Dispose();
            _hotkeyManager = null;

            _clipboardMonitor?.Dispose();
            _clipboardMonitor = null;

            _databaseService?.Dispose();
            _databaseService = null;

            _appBarManager?.Dispose();
            _floatingManager?.Deactivate();
            _aiProvider?.Dispose();

            // Unregister Toast handler (TASK-0301)
            try { ToastNotificationManagerCompat.Uninstall(); }
            catch { /* ignore cleanup errors */ }

            if (_settingsManager != null)
            {
                await _settingsManager.SaveSettingsAsync();
            }

            var manager = _mcpManager;
            _mcpManager = null;
            if (manager != null)
            {
                await Task.Run(manager.Dispose);
            }
            LocalLogger.Info("MainWindow_Closing resources disposed.");
        }
        catch (Exception ex)
        {
            LocalLogger.Error("MainWindow_Closing error.", ex);
            System.Diagnostics.Debug.WriteLine($"Shutdown error: {ex}");
        }
        finally
        {
            LocalLogger.Info("MainWindow_Closing done. App shutdown.");
            Closing -= MainWindow_Closing;
            System.Windows.Application.Current.Shutdown();
        }
    }

    // ─── System Tray ────────────────────────

    private Forms.ToolStripMenuItem? _privacyMenuItem;

    private void InitializeNotifyIcon()
    {
        _notifyIcon = new Forms.NotifyIcon
        {
            Text = "AIChat",
            Visible = true
        };

        // Create a simple icon programmatically (blue circle with "AI" text)
        var isPrivacyOn = _settingsManager?.Settings.Privacy.Enabled == true;
        _notifyIcon.Icon = isPrivacyOn ? CreatePrivacyTrayIcon() : CreateTrayIcon();

        // Right-click context menu
        var contextMenu = new Forms.ContextMenuStrip();
        contextMenu.Items.Add("显示窗口", null, (_, _) => Dispatcher.Invoke(ShowFromTray));
        contextMenu.Items.Add(new Forms.ToolStripSeparator());

        // Privacy mode toggle menu item
        _privacyMenuItem = new Forms.ToolStripMenuItem(
            isPrivacyOn ? "🔴 关闭隐私模式" : "🔒 开启隐私模式");
        _privacyMenuItem.Click += (_, _) => Dispatcher.Invoke(() =>
        {
            var current = _settingsManager?.Settings.Privacy.Enabled ?? false;
            _ = TogglePrivacyModeAsync(!current);
        });
        contextMenu.Items.Add(_privacyMenuItem);
        contextMenu.Items.Add(new Forms.ToolStripSeparator());

        // 气泡球显示/隐藏
        var bubbleMenuItem = new Forms.ToolStripMenuItem(
            _bubbleWindow?.IsVisible == true ? "🫧 隐藏气泡球" : "🫧 显示气泡球");
        bubbleMenuItem.Click += (_, _) => Dispatcher.Invoke(ToggleBubbleVisibility);
        contextMenu.Items.Add(bubbleMenuItem);
        contextMenu.Items.Add(new Forms.ToolStripSeparator());

        contextMenu.Items.Add("退出", null, (_, _) => Dispatcher.Invoke(ExitFromTray));
        _notifyIcon.ContextMenuStrip = contextMenu;

        // Double-click to show
        _notifyIcon.DoubleClick += (_, _) => Dispatcher.Invoke(ShowFromTray);

        LocalLogger.Info("NotifyIcon initialized.");
    }

    [System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyIcon(IntPtr hIcon);

    private static System.Drawing.Icon CreateTrayIcon()
    {
        // Create a 32x32 icon with "AI" text
        using var bmp = new System.Drawing.Bitmap(32, 32);
        using (var g = System.Drawing.Graphics.FromImage(bmp))
        {
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            g.Clear(System.Drawing.Color.Transparent);

            // Dark blue circle background
            using var brush = new System.Drawing.SolidBrush(System.Drawing.Color.FromArgb(59, 130, 246));
            g.FillEllipse(brush, 1, 1, 30, 30);

            // "AI" text
            using var font = new System.Drawing.Font("Segoe UI", 11, System.Drawing.FontStyle.Bold);
            using var textBrush = new System.Drawing.SolidBrush(System.Drawing.Color.White);
            var sf = new System.Drawing.StringFormat
            {
                Alignment = System.Drawing.StringAlignment.Center,
                LineAlignment = System.Drawing.StringAlignment.Center
            };
            g.DrawString("AI", font, textBrush, new System.Drawing.RectangleF(0, 0, 32, 32), sf);
        }
        var hIcon = bmp.GetHicon();
        // Icon.FromHandle does not take ownership; clone it so we can release the unmanaged handle
        var tempIcon = System.Drawing.Icon.FromHandle(hIcon);
        var clonedIcon = (System.Drawing.Icon)tempIcon.Clone();
        tempIcon.Dispose();
        DestroyIcon(hIcon);
        return clonedIcon;
    }

    /// <summary>Create a red/locked tray icon for privacy mode (TASK-0303)</summary>
    private static System.Drawing.Icon CreatePrivacyTrayIcon()
    {
        using var bmp = new System.Drawing.Bitmap(32, 32);
        using (var g = System.Drawing.Graphics.FromImage(bmp))
        {
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            g.Clear(System.Drawing.Color.Transparent);

            // Red circle background
            using var brush = new System.Drawing.SolidBrush(System.Drawing.Color.FromArgb(220, 38, 38));
            g.FillEllipse(brush, 1, 1, 30, 30);

            // Lock icon "🔒" text
            using var font = new System.Drawing.Font("Segoe UI", 14, System.Drawing.FontStyle.Bold);
            using var textBrush = new System.Drawing.SolidBrush(System.Drawing.Color.White);
            var sf = new System.Drawing.StringFormat
            {
                Alignment = System.Drawing.StringAlignment.Center,
                LineAlignment = System.Drawing.StringAlignment.Center
            };
            g.DrawString("🔒", font, textBrush, new System.Drawing.RectangleF(0, -1, 32, 32), sf);
        }
        var hIcon = bmp.GetHicon();
        var tempIcon = System.Drawing.Icon.FromHandle(hIcon);
        var clonedIcon = (System.Drawing.Icon)tempIcon.Clone();
        tempIcon.Dispose();
        DestroyIcon(hIcon);
        return clonedIcon;
    }

    private void ShowFromTray()
    {
        Show();
        WindowState = WindowState.Normal;
        Activate();

        // Re-apply sidebar mode after showing
        if (_currentMode == "appbar" && _appBarManager != null && _settingsManager != null)
        {
            _appBarManager.Register(_settingsManager.Settings.Sidebar.Width, _settingsManager.Settings.Sidebar.Monitor);
        }
        else if (_currentMode == "floating" && _floatingManager != null)
        {
            var width = _settingsManager?.Settings.Sidebar.Width ?? 400;
            var monitor = _settingsManager?.Settings.Sidebar.Monitor ?? -1;
            _floatingManager.Activate(width, monitor);
        }

        // 互斥：主窗口显示时隐藏气泡球
        _bubbleWindow?.Hide();

        LocalLogger.Info("Window restored from tray (bubble hidden).");
    }

    private void HideToTray()
    {
        if (_currentMode == "appbar")
        {
            _appBarManager?.Unregister();
        }
        else
        {
            _floatingManager?.Deactivate();
        }

        Hide();

        // 互斥：主窗口隐藏时显示气泡球
        if (_bubbleWindow != null && !_bubbleWindow.IsVisible)
        {
            _bubbleWindow.Show();
        }

        LocalLogger.Info("Window hidden to tray (bubble shown).");
    }

    private void ExitFromTray()
    {
        _reallyClosing = true;
        Close();
    }

    // ─── Bubble Window (悬浮气泡球) ────────────────────────

    /// <summary>
    /// 初始化悬浮气泡球窗口。
    /// </summary>
    private void InitializeBubbleWindow(BubbleSettings bubbleSettings)
    {
        if (!bubbleSettings.Enabled) return;

        _bubbleWindow = new BubbleWindow(bubbleSettings);

        // 单击气泡 → 显示主窗口 + 隐藏气泡（互斥）
        _bubbleWindow.BubbleClicked += () =>
        {
            ShowFromTray(); // ShowFromTray 内部会隐藏气泡
        };

        // 右键 → 显示主窗口
        _bubbleWindow.ShowMainRequested += () => ShowFromTray();

        // 右键 → 隐藏气泡
        _bubbleWindow.HideBubbleRequested += () =>
        {
            _bubbleWindow.Hide();
            if (_settingsManager != null)
            {
                _settingsManager.Settings.Bubble.Enabled = false;
                _ = _settingsManager.SaveSettingsAsync();
            }
        };

        // 位置变化 → 持久化
        _bubbleWindow.PositionChanged += (x, y) =>
        {
            if (_settingsManager != null)
            {
                _settingsManager.Settings.Bubble.X = x;
                _settingsManager.Settings.Bubble.Y = y;
                _ = _settingsManager.SaveSettingsAsync();
            }
        };

        // AI 一键清理垃圾文件
        _bubbleWindow.CleanTrashRequested += () =>
        {
            ShowFromTray();
            _ = RunChatProcessingAsync(CleanTrashAIPrompt);
            LocalLogger.Info("BubbleWindow: AI 清理垃圾文件请求已发送。");
        };

        // AI 一键清理内存
        _bubbleWindow.CleanMemoryRequested += () =>
        {
            ShowFromTray();
            _ = RunChatProcessingAsync(CleanMemoryAIPrompt);
            LocalLogger.Info("BubbleWindow: AI 清理内存请求已发送。");
        };

        // 互斥：仅在主窗口不可见时才显示气泡球
        if (!IsVisible)
        {
            _bubbleWindow.Show();
            LocalLogger.Info("BubbleWindow initialized and shown (main window hidden).");
        }
        else
        {
            LocalLogger.Info("BubbleWindow initialized but hidden (main window visible).");
        }
    }

    // ─── AI 清理提示词 ────────────────────────

    /// <summary>AI 一键清理垃圾文件的提示词。</summary>
    private const string CleanTrashAIPrompt =
        "请帮我执行一键清理垃圾文件操作，要求如下：\n\n" +
        "1. 扫描以下目录中的临时文件和缓存：\n" +
        "   - 用户临时目录（%TEMP%）\n" +
        "   - 系统临时目录（C:\\Windows\\Temp）\n" +
        "   - 浏览器缓存（Chrome、Edge、Firefox）\n" +
        "   - Windows Update 缓存（C:\\Windows\\SoftwareDistribution\\Download）\n" +
        "   - Windows Prefetch 缓存\n" +
        "   - 其他你认为可以安全清理的临时文件\n\n" +
        "2. 清理策略（非常重要）：\n" +
        "   - 【非关键文件】如 .tmp、.log、缓存文件等：直接静默删除到回收站，无需逐个确认\n" +
        "   - 【关键或可疑文件】如不确定是否安全删除的文件：必须通过 window-manager 的通知功能弹出确认，让用户选择是否删除\n" +
        "   - 所有删除操作必须使用 file_delete 工具（会自动移入回收站），绝对不要使用 PowerShell 的 Remove-Item 直接删除\n\n" +
        "3. 操作完成后：\n" +
        "   - 汇总报告删除了多少文件、释放了多少空间\n" +
        "   - 提醒用户：「已清理的文件暂存在回收站中，确认无误后可手动清空回收站以彻底释放空间」\n\n" +
        "请现在开始执行。";

    /// <summary>AI 一键清理内存的提示词。</summary>
    private const string CleanMemoryAIPrompt =
        "请帮我执行一键清理内存操作，要求如下：\n\n" +
        "1. 使用 PowerShell 执行以下内存清理步骤：\n" +
        "   - 先获取当前系统总内存和可用内存（清理前的基线数据）\n" +
        "   - 调用 [System.GC]::Collect() 强制 .NET 垃圾回收\n" +
        "   - 使用 EmptyWorkingSet API 释放进程工作集（遍历所有可访问的进程）\n" +
        "   - 再次获取可用内存（清理后的数据）\n\n" +
        "2. 清理策略：\n" +
        "   - 内存清理不涉及文件删除，无需用户确认，直接执行即可\n" +
        "   - 不要结束任何用户进程，只释放工作集内存\n\n" +
        "3. 操作完成后：\n" +
        "   - 汇总报告：清理前可用内存、清理后可用内存、释放了多少 MB\n" +
        "   - 如果释放效果不明显，建议用户关闭不需要的大型应用程序\n\n" +
        "请现在开始执行。";


    /// <summary>
    /// 切换气泡球显示/隐藏。
    /// </summary>
    private void ToggleBubbleVisibility()
    {
        if (_bubbleWindow == null)
        {
            // 如果还没创建，则创建并显示
            var settings = _settingsManager?.Settings.Bubble ?? new BubbleSettings();
            settings.Enabled = true;
            InitializeBubbleWindow(settings);
        }
        else if (_bubbleWindow.IsVisible)
        {
            _bubbleWindow.Hide();
        }
        else
        {
            _bubbleWindow.Show();
        }

        if (_settingsManager != null)
        {
            _settingsManager.Settings.Bubble.Enabled = _bubbleWindow?.IsVisible == true;
            _ = _settingsManager.SaveSettingsAsync();
        }
    }

    // ─── Privacy Mode (TASK-0303) ────────────────────────

    private async Task HandlePrivacyModeToggle(object? payload)
    {
        try
        {
            if (_settingsManager == null) return;

            var json = JsonSerializer.Serialize(payload);
            var data = JsonSerializer.Deserialize<JsonElement>(json);

            var enabled = data.TryGetProperty("enabled", out var enabledEl) && enabledEl.GetBoolean();
            string? password = data.TryGetProperty("password", out var pwEl) && pwEl.ValueKind == JsonValueKind.String
                ? pwEl.GetString() : null;

            var settings = _settingsManager.Settings;

            // If trying to disable and password is required, verify password
            if (!enabled && settings.Privacy.RequirePasswordToDisable && !string.IsNullOrEmpty(settings.Privacy.PasswordHash))
            {
                var inputHash = ComputeSha256(password ?? "");
                if (!string.Equals(inputHash, settings.Privacy.PasswordHash, StringComparison.OrdinalIgnoreCase))
                {
                    _bridge?.SendError("密码错误，无法关闭隐私模式");
                    return;
                }
            }

            // If setting password
            if (data.TryGetProperty("setPassword", out var setPwEl) && setPwEl.ValueKind == JsonValueKind.String)
            {
                var newPassword = setPwEl.GetString();
                if (!string.IsNullOrEmpty(newPassword))
                {
                    settings.Privacy.PasswordHash = ComputeSha256(newPassword);
                    settings.Privacy.RequirePasswordToDisable = true;
                }
                else
                {
                    settings.Privacy.PasswordHash = null;
                    settings.Privacy.RequirePasswordToDisable = false;
                }
            }

            // If updating alwaysConfirmTools
            if (data.TryGetProperty("alwaysConfirmTools", out var toolsEl) && toolsEl.ValueKind == JsonValueKind.Array)
            {
                var tools = new List<string>();
                foreach (var item in toolsEl.EnumerateArray())
                {
                    var s = item.GetString();
                    if (!string.IsNullOrWhiteSpace(s)) tools.Add(s);
                }
                settings.Privacy.AlwaysConfirmTools = tools;
            }

            await TogglePrivacyModeAsync(enabled);
        }
        catch (Exception ex)
        {
            LocalLogger.Error("HandlePrivacyModeToggle error.", ex);
        }
    }

    private void HandlePrivacyModeQuery()
    {
        if (_settingsManager == null) return;
        var privacy = _settingsManager.Settings.Privacy;
        _bridge?.SendPrivacyModeStatus(
            privacy.Enabled,
            privacy.RequirePasswordToDisable,
            privacy.AlwaysConfirmTools);
    }

    // ─── Background Tasks (TASK-0301) ────────────────────────

    private void HandleBackgroundTasksQuery()
    {
        if (_backgroundTaskManager == null) return;
        var tasks = _backgroundTaskManager.GetTasksForFrontend();
        _bridge?.SendBackgroundTasksUpdate(tasks);
    }

    /// <summary>
    /// Handle Toast notification click — activate window and navigate to conversation.
    /// </summary>
    private void OnToastActivated(ToastNotificationActivatedEventArgsCompat toastArgs)
    {
        try
        {
            var args = ToastArguments.Parse(toastArgs.Argument);
            string? conversationId = null;
            if (args.Contains("conversationId"))
                conversationId = args.Get("conversationId");

            LocalLogger.Info($"Toast activated: conversationId={conversationId}");

            Dispatcher.Invoke(() =>
            {
                // Restore and activate window
                if (WindowState == WindowState.Minimized)
                    WindowState = WindowState.Normal;
                Show();
                Activate();
                Topmost = true;
                Topmost = false;
                Focus();

                // Navigate to the conversation if specified
                if (!string.IsNullOrEmpty(conversationId))
                {
                    _bridge?.Send("navigate_to_conversation", new { conversationId });
                }
            });
        }
        catch (Exception ex)
        {
            LocalLogger.Error("Toast activation handler error.", ex);
        }
    }

    private async Task TogglePrivacyModeAsync(bool enabled)
    {
        if (_settingsManager == null) return;

        var settings = _settingsManager.Settings;
        settings.Privacy.Enabled = enabled;

        // Update tray icon
        if (_notifyIcon != null)
        {
            var oldIcon = _notifyIcon.Icon;
            _notifyIcon.Icon = enabled ? CreatePrivacyTrayIcon() : CreateTrayIcon();
            _notifyIcon.Text = enabled ? "AIChat [隐私模式]" : "AIChat";
            oldIcon?.Dispose();
        }

        // Update tray menu item text
        if (_privacyMenuItem != null)
        {
            _privacyMenuItem.Text = enabled ? "🔴 关闭隐私模式" : "🔒 开启隐私模式";
        }

        // Update orchestrator privacy settings
        _orchestrator?.SetPrivacySettings(settings.Privacy);

        // Notify frontend
        _bridge?.SendPrivacyModeStatus(
            settings.Privacy.Enabled,
            settings.Privacy.RequirePasswordToDisable,
            settings.Privacy.AlwaysConfirmTools);

        // Save settings
        await _settingsManager.SaveSettingsAsync();
        LocalLogger.Info($"Privacy mode toggled: enabled={enabled}");
    }

    private static string ComputeSha256(string input)
    {
        using var sha = System.Security.Cryptography.SHA256.Create();
        var bytes = sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(input));
        return Convert.ToHexString(bytes).ToLower();
    }

    // ─── Auto-Start with Windows ────────────────────────

    private const string AutoStartRegistryKey = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Run";
    private const string AutoStartAppName = "AIChat";

    private static string? BuildAutoStartCommand()
    {
        var baseDir = AppContext.BaseDirectory;
        var exeCandidates = new[]
        {
            Path.Combine(baseDir, "AIChat.App.exe"),
            Path.Combine(baseDir, "AIChat.exe")
        };

        var packagedExe = exeCandidates.FirstOrDefault(File.Exists);
        if (!string.IsNullOrWhiteSpace(packagedExe))
        {
            return $"\"{packagedExe}\"";
        }

        var processPath = Environment.ProcessPath ?? System.Diagnostics.Process.GetCurrentProcess().MainModule?.FileName;
        var entryAssemblyPath = System.Reflection.Assembly.GetEntryAssembly()?.Location;

        if (!string.IsNullOrWhiteSpace(processPath))
        {
            var processName = Path.GetFileName(processPath);
            var isDotnetHost = string.Equals(processName, "dotnet.exe", StringComparison.OrdinalIgnoreCase)
                || string.Equals(processName, "dotnet", StringComparison.OrdinalIgnoreCase);

            if (isDotnetHost &&
                !string.IsNullOrWhiteSpace(entryAssemblyPath) &&
                entryAssemblyPath.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
            {
                return $"\"{processPath}\" \"{entryAssemblyPath}\"";
            }

            return $"\"{processPath}\"";
        }

        if (!string.IsNullOrWhiteSpace(entryAssemblyPath))
        {
            return $"\"{entryAssemblyPath}\"";
        }

        return null;
    }

    private static void ApplyStartWithWindows(bool enable)
    {
        try
        {
            using var key = Registry.CurrentUser.CreateSubKey(AutoStartRegistryKey, writable: true);
            if (key == null) return;

            if (enable)
            {
                var command = BuildAutoStartCommand();
                if (!string.IsNullOrWhiteSpace(command))
                {
                    key.SetValue(AutoStartAppName, command, RegistryValueKind.String);
                    LocalLogger.Info($"Auto-start enabled: {command}");
                }
                else
                {
                    LocalLogger.Warn("Auto-start enable skipped: failed to resolve startup command.");
                }
            }
            else
            {
                if (key.GetValue(AutoStartAppName) != null)
                {
                    key.DeleteValue(AutoStartAppName, throwOnMissingValue: false);
                    LocalLogger.Info("Auto-start disabled.");
                }
            }
        }
        catch (Exception ex)
        {
            LocalLogger.Error("ApplyStartWithWindows error.", ex);
        }
    }

    // ─── Tool Confirmation Handler ────────────────────────

    private void HandleToolConfirmResponse(object? payload)
    {
        try
        {
            var json = System.Text.Json.JsonSerializer.Deserialize<System.Text.Json.JsonElement>(
                System.Text.Json.JsonSerializer.Serialize(payload));
            var toolCallId = json.GetProperty("id").GetString();
            var approved = json.GetProperty("approved").GetBoolean();
            if (!string.IsNullOrEmpty(toolCallId) && _orchestrator != null)
            {
                _orchestrator.HandleToolConfirmResponse(toolCallId, approved);
            }
        }
        catch (Exception ex)
        {
            LocalLogger.Error("HandleToolConfirmResponse error.", ex);
        }
    }

    // ─── Regenerate Handler ────────────────────────

    private async Task HandleRegenerate(object? payload)
    {
        try
        {
            var json = System.Text.Json.JsonSerializer.Deserialize<System.Text.Json.JsonElement>(
                System.Text.Json.JsonSerializer.Serialize(payload));
            var messageId = json.GetProperty("messageId").GetString();
            if (string.IsNullOrEmpty(messageId) || _conversationManager == null || _orchestrator == null) return;

            // Remove the target message and all subsequent messages
            var msgs = _conversationManager.Current.Messages;
            var idx = msgs.FindIndex(m => m.Id == messageId);
            if (idx < 0) return;

            // Find the last user message before the target
            string? lastUserContent = null;
            List<AIChat.App.Services.AIProvider.ImageAttachment>? lastUserImages = null;
            for (int i = idx - 1; i >= 0; i--)
            {
                if (msgs[i].Role == "user")
                {
                    lastUserContent = msgs[i].Content;
                    lastUserImages = msgs[i].Images;
                    break;
                }
            }

            // Remove from target message onward
            msgs.RemoveRange(idx, msgs.Count - idx);
            await _conversationManager.SaveCurrentAsync();

            if (!string.IsNullOrEmpty(lastUserContent))
            {
                // Re-process the last user message
                await RunChatProcessingAsync(lastUserContent, lastUserImages);
            }
        }
        catch (Exception ex)
        {
            LocalLogger.Error("HandleRegenerate error.", ex);
        }
    }

    private async Task RunChatProcessingAsync(string content, List<AIChat.App.Services.AIProvider.ImageAttachment>? images = null)
    {
        if (_orchestrator == null || string.IsNullOrWhiteSpace(content))
        {
            return;
        }

        await Task.Run(() => _orchestrator.ProcessUserMessageAsync(content, images));
        await Dispatcher.InvokeAsync(HandleGetConversations);
    }

    // ─── MCP Management Handlers ──────────────────────────

    private void HandleGetMcpStatus()
    {
        if (_mcpManager == null)
        {
            LocalLogger.Warn("HandleGetMcpStatus ignored: mcpManager is null.");
            return;
        }
        var summaries = _mcpManager.GetServerSummaries();
        LocalLogger.Info($"HandleGetMcpStatus count={summaries.Count}");
        _bridge?.Send("mcp_status", summaries);
    }

    private void HandleGetConversations()
    {
        if (_conversationManager == null)
        {
            LocalLogger.Warn("HandleGetConversations ignored: conversationManager is null.");
            return;
        }

        var conversations = _conversationManager.Conversations
            .OrderByDescending(c => c.UpdatedAt)
            .Select(c => new
            {
                id = c.Id,
                title = c.Title,
                updatedAt = c.UpdatedAt,
                messageCount = c.Messages.Count
            })
            .ToList();

        _bridge?.Send("conversation_list", new
        {
            conversations,
            currentId = _conversationManager.Current.Id
        });
    }

    private void HandleLoadConversation(object? payload)
    {
        if (_conversationManager == null || payload == null)
        {
            LocalLogger.Warn("HandleLoadConversation ignored: manager/payload null.");
            return;
        }

        var json = JsonSerializer.Serialize(payload);
        var data = JsonSerializer.Deserialize<JsonElement>(json);

        if (!data.TryGetProperty("id", out var idEl))
        {
            LocalLogger.Warn("HandleLoadConversation ignored: missing id.");
            return;
        }

        var id = idEl.GetString();
        if (string.IsNullOrWhiteSpace(id))
        {
            LocalLogger.Warn("HandleLoadConversation ignored: empty id.");
            return;
        }

        _conversationManager.SwitchTo(id);
        _orchestrator?.ResetForNewChat();

        _bridge?.Send("chat_cleared", null);
        _bridge?.Send("conversation_loaded", new
        {
            id = _conversationManager.Current.Id,
            title = _conversationManager.Current.Title,
            messages = _conversationManager.Current.Messages
        });

        HandleGetConversations();
    }

    private async Task HandleDeleteConversation(object? payload)
    {
        if (_conversationManager == null || payload == null)
        {
            LocalLogger.Warn("HandleDeleteConversation ignored: manager/payload null.");
            return;
        }

        var json = JsonSerializer.Serialize(payload);
        var data = JsonSerializer.Deserialize<JsonElement>(json);

        if (!data.TryGetProperty("id", out var idEl))
        {
            LocalLogger.Warn("HandleDeleteConversation ignored: missing id.");
            return;
        }

        var id = idEl.GetString();
        if (string.IsNullOrWhiteSpace(id))
        {
            LocalLogger.Warn("HandleDeleteConversation ignored: empty id.");
            return;
        }

        await _conversationManager.DeleteConversationAsync(id);
        _orchestrator?.ResetForNewChat();

        _bridge?.Send("chat_cleared", null);
        _bridge?.Send("conversation_loaded", new
        {
            id = _conversationManager.Current.Id,
            title = _conversationManager.Current.Title,
            messages = _conversationManager.Current.Messages
        });

        HandleGetConversations();
    }

    private async Task HandleToggleMcpServer(object? payload)
    {
        if (_mcpManager == null || payload == null)
        {
            LocalLogger.Warn("HandleToggleMcpServer ignored: manager/payload null.");
            return;
        }
        var json = JsonSerializer.Serialize(payload);
        var data = JsonSerializer.Deserialize<JsonElement>(json);

        if (data.TryGetProperty("name", out var nameEl) &&
            data.TryGetProperty("enabled", out var enabledEl))
        {
            var name = nameEl.GetString() ?? "";
            var enabled = enabledEl.GetBoolean();
            LocalLogger.Info($"HandleToggleMcpServer name={name}, enabled={enabled}");
            _mcpManager.SetServerEnabled(name, enabled);

            // Update the in-memory config if SettingsManager is available
            if (_settingsManager != null)
            {
                var server = _settingsManager.McpConfig.Servers.FirstOrDefault(s => s.Name == name);
                if (server != null)
                {
                    server.Enabled = enabled;
                    await _settingsManager.SaveMcpConfigAsync();
                    LocalLogger.Info($"Persisted MCP enabled state name={name}, enabled={enabled}");
                }
            }

            HandleGetMcpStatus(); // Push updated status to frontend
        }
    }

    private async Task HandleRestartMcpServer(object? payload)
    {
        if (_mcpManager == null || payload == null)
        {
            LocalLogger.Warn("HandleRestartMcpServer ignored: manager/payload null.");
            return;
        }
        var json = JsonSerializer.Serialize(payload);
        var data = JsonSerializer.Deserialize<JsonElement>(json);

        if (data.TryGetProperty("name", out var nameEl))
        {
            var name = nameEl.GetString() ?? "";
            LocalLogger.Warn($"HandleRestartMcpServer name={name}");
            _bridge?.Send("mcp_server_restarting", new { name });

            try
            {
                await _mcpManager.RestartServerAsync(name);
                LocalLogger.Info($"Restart MCP server success name={name}");
                _bridge?.Send("mcp_server_restarted", new { name, success = true });
            }
            catch (Exception ex)
            {
                LocalLogger.Error($"Restart MCP server failed name={name}", ex);
                _bridge?.Send("mcp_server_restarted", new { name, success = false, error = ex.Message });
            }

            HandleGetMcpStatus();
        }
    }

    // ─── Workflow Handlers (TASK-0401) ─────────────────────────────

    private async Task HandleWorkflowListQuery()
    {
        if (_workflowManager == null) return;
        var workflows = await _workflowManager.ListAsync();
        var items = workflows.Select(w => new
        {
            id = w.Id,
            name = w.Name,
            description = w.Description,
            stepCount = w.Steps.Count,
            createdAt = w.CreatedAt.ToString("o"),
            lastRunAt = w.LastRunAt?.ToString("o"),
            runCount = w.RunCount
        }).ToList();
        _bridge?.Send("workflow_list_result", new { workflows = items });
    }

    private void HandleWorkflowStartRecording()
    {
        if (_workflowRecorder == null) return;
        if (_workflowRecorder.IsRecording)
        {
            _bridge?.SendError("已在录制中");
            return;
        }

        _workflowRecorder.StartRecording();

        Dispatcher.Invoke(() =>
        {
            HideMainForWorkflowAutomation();
        });
    }

    private async Task HandleWorkflowStopRecording(object? payload)
    {
        if (_workflowRecorder == null || _workflowManager == null) return;
        if (!_workflowRecorder.IsRecording)
        {
            _bridge?.SendError("当前未在录制");
            return;
        }

        var json = JsonSerializer.Serialize(payload ?? new { });
        var data = JsonSerializer.Deserialize<JsonElement>(json);
        var name = data.TryGetProperty("name", out var nameEl) ? nameEl.GetString() ?? "未命名工作流" : "未命名工作流";
        var description = data.TryGetProperty("description", out var descEl) ? descEl.GetString() ?? "" : "";

        var workflow = _workflowRecorder.StopRecording(name, description);
        await _workflowManager.SaveAsync(workflow);

        _bridge?.Send("workflow_stop_recording_result", new
        {
            success = true,
            id = workflow.Id,
            name = workflow.Name,
            stepCount = workflow.Steps.Count
        });

        // 刷新列表
        await HandleWorkflowListQuery();

        Dispatcher.Invoke(() =>
        {
            RestoreMainAfterWorkflowAutomation();
        });
    }

    private async Task HandleWorkflowPlay(object? payload)
    {
        if (_workflowManager == null || _workflowPlayer == null) return;

        if (_workflowPlayer.IsPlaying)
        {
            _bridge?.SendError("已有工作流正在回放中");
            return;
        }

        var json = JsonSerializer.Serialize(payload ?? new { });
        var data = JsonSerializer.Deserialize<JsonElement>(json);
        var id = data.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;

        if (string.IsNullOrEmpty(id))
        {
            _bridge?.SendError("缺少工作流 ID");
            return;
        }

        var workflow = await _workflowManager.LoadAsync(id);
        if (workflow == null)
        {
            _bridge?.SendError($"工作流未找到: {id}");
            return;
        }

        // 回放前隐藏 AIChat 并释放右侧占位，避免遮挡与保留空白区域
        Dispatcher.Invoke(() =>
        {
            HideMainForWorkflowAutomation();
        });

        // 等待窗口隐藏与布局刷新
        await Task.Delay(500);

        _ = Task.Run(async () =>
        {
            try
            {
                await _workflowPlayer.PlayAsync(workflow);
                await _workflowManager.RecordRunAsync(id);

                Dispatcher.Invoke(() =>
                {
                    RestoreMainAfterWorkflowAutomation();
                });
            }
            catch (Exception ex)
            {
                LocalLogger.Error($"Workflow playback failed: id={id}", ex);
                Dispatcher.Invoke(() =>
                {
                    RestoreMainAfterWorkflowAutomation();
                });
            }
        });
    }

    private async Task HandleWorkflowPreviewQuery(object? payload)
    {
        if (_workflowManager == null) return;

        var json = JsonSerializer.Serialize(payload ?? new { });
        var data = JsonSerializer.Deserialize<JsonElement>(json);
        var id = data.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;

        if (string.IsNullOrEmpty(id))
        {
            _bridge?.SendError("缺少工作流 ID");
            return;
        }

        var workflow = await _workflowManager.LoadAsync(id);
        if (workflow == null)
        {
            _bridge?.SendError($"工作流未找到: {id}");
            return;
        }

        var previewSteps = workflow.Steps
            .Take(30)
            .Select((step, index) => new
            {
                index = index + 1,
                type = step.Type,
                delayMs = step.DelayMs,
                summary = SummarizeWorkflowStep(step)
            })
            .ToList();

        _bridge?.Send("workflow_preview_result", new
        {
            preview = new
            {
                id = workflow.Id,
                name = workflow.Name,
                description = workflow.Description,
                stepCount = workflow.Steps.Count,
                shownStepCount = previewSteps.Count,
                truncated = workflow.Steps.Count > previewSteps.Count,
                steps = previewSteps
            }
        });
    }

    private static string SummarizeWorkflowStep(WorkflowStep step)
    {
        return step.Type switch
        {
            "mouse_click" => $"鼠标点击 ({step.X?.ToString() ?? "?"}, {step.Y?.ToString() ?? "?"}) {step.Button ?? "left"}",
            "mouse_dblclick" => $"鼠标双击 ({step.X?.ToString() ?? "?"}, {step.Y?.ToString() ?? "?"}) {step.Button ?? "left"}",
            "key_press" => $"按键 {step.Key ?? "<unknown>"}",
            "key_combo" => $"组合键 {(string.IsNullOrWhiteSpace(step.Modifiers) ? "" : step.Modifiers + "+")}{step.Key ?? "<unknown>"}",
            "text_input" => $"输入文本: {TruncatePreview(step.Text, 40)}",
            "wait_window" => $"等待窗口: {step.WaitCondition ?? "<unknown>"}",
            "wait_element" => $"等待元素: {step.WaitCondition ?? step.UiaElementId ?? "<unknown>"}",
            "delay" => $"等待 {step.DelayMs}ms",
            _ => step.Type
        };
    }

    private static string TruncatePreview(string? text, int maxLen)
    {
        if (string.IsNullOrEmpty(text)) return "";
        return text.Length <= maxLen ? text : text[..maxLen] + "…";
    }

    private void HandleWorkflowCancelPlay()
    {
        _workflowPlayer?.CancelPlayback();
        Dispatcher.Invoke(() =>
        {
            RestoreMainAfterWorkflowAutomation();
        });
    }

    private void HideMainForWorkflowAutomation()
    {
        if (_workflowUiHiddenByAutomation) return;

        HideToTray();
        _workflowUiHiddenByAutomation = true;
        ShowWorkflowMiniControl();
        EnsureWorkflowMiniKeepAlive();
    }

    private void RestoreMainAfterWorkflowAutomation()
    {
        StopWorkflowMiniKeepAlive();
        HideWorkflowMiniControl();

        if (_workflowUiHiddenByAutomation)
        {
            _workflowUiHiddenByAutomation = false;
            ShowFromTray();
        }
    }

    private void ShowWorkflowMiniControl()
    {
        if (_workflowMiniControlWindow == null)
        {
            _workflowMiniControlWindow = new WorkflowMiniControlWindow();
            _workflowMiniControlWindow.StopRequested += () =>
            {
                Dispatcher.Invoke(() =>
                {
                    if (_workflowPlayer?.IsPlaying == true)
                    {
                        _workflowPlayer.CancelPlayback();
                    }

                    RestoreMainAfterWorkflowAutomation();

                    if (_workflowRecorder?.IsRecording == true)
                    {
                        _bridge?.Send("show_workflow_panel", null);
                    }
                });
            };
        }

        _workflowMiniControlWindow.UpdateState(
            _workflowRecorder?.IsRecording == true,
            _workflowPlayer?.IsPlaying == true);

        if (!_workflowMiniControlWindow.IsVisible)
        {
            _workflowMiniControlWindow.Show();
        }

        _workflowMiniControlWindow.WindowState = WindowState.Normal;
        _workflowMiniControlWindow.Topmost = true;
        _workflowMiniControlWindow.Reposition();

        LocalLogger.Info($"Workflow mini control visible={_workflowMiniControlWindow.IsVisible}, left={_workflowMiniControlWindow.Left}, top={_workflowMiniControlWindow.Top}, width={_workflowMiniControlWindow.Width}, height={_workflowMiniControlWindow.Height}");
        LocalLogger.Info("Workflow mini control shown and repositioned.");
    }

    private void HideWorkflowMiniControl()
    {
        if (_workflowMiniControlWindow != null)
        {
            _workflowMiniControlWindow.Hide();
        }
    }

    private void EnsureWorkflowMiniKeepAlive()
    {
        if (_workflowMiniKeepAliveTimer == null)
        {
            _workflowMiniKeepAliveTimer = new DispatcherTimer
            {
                Interval = TimeSpan.FromSeconds(1)
            };
            _workflowMiniKeepAliveTimer.Tick += (_, _) =>
            {
                if (!_workflowUiHiddenByAutomation)
                {
                    return;
                }

                if (_workflowRecorder?.IsRecording == true || _workflowPlayer?.IsPlaying == true)
                {
                    ShowWorkflowMiniControl();
                }
            };
        }

        if (!_workflowMiniKeepAliveTimer.IsEnabled)
        {
            _workflowMiniKeepAliveTimer.Start();
        }
    }

    private void StopWorkflowMiniKeepAlive()
    {
        if (_workflowMiniKeepAliveTimer?.IsEnabled == true)
        {
            _workflowMiniKeepAliveTimer.Stop();
        }
    }

    private async Task HandleWorkflowDelete(object? payload)
    {
        if (_workflowManager == null) return;

        var json = JsonSerializer.Serialize(payload ?? new { });
        var data = JsonSerializer.Deserialize<JsonElement>(json);
        var id = data.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;

        if (string.IsNullOrEmpty(id))
        {
            _bridge?.SendError("缺少工作流 ID");
            return;
        }

        var deleted = _workflowManager.Delete(id);
        _bridge?.Send("workflow_delete_result", new { success = deleted, id });

        if (deleted) await HandleWorkflowListQuery();
    }

    private async Task HandleWorkflowRename(object? payload)
    {
        if (_workflowManager == null) return;

        var json = JsonSerializer.Serialize(payload ?? new { });
        var data = JsonSerializer.Deserialize<JsonElement>(json);
        var id = data.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;
        var newName = data.TryGetProperty("name", out var nameEl) ? nameEl.GetString() : null;

        if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(newName))
        {
            _bridge?.SendError("缺少工作流 ID 或名称");
            return;
        }

        var success = await _workflowManager.RenameAsync(id, newName);
        _bridge?.Send("workflow_rename_result", new { success, id, name = newName });

        if (success) await HandleWorkflowListQuery();
    }

    private string GetFallbackHtml()
    {
        return @"<!DOCTYPE html>
<html>
<head>
<meta charset=""utf-8"">
<style>
body { 
    font-family: 'DM Sans', 'Segoe UI', sans-serif; 
    background: #0f172a; color: #f8fafc; 
    display: flex; justify-content: center; align-items: center; 
    height: 100vh; margin: 0; 
}
.msg { text-align: center; }
h2 { color: #0ea5e9; font-weight: 600; }
p { color: #94a3b8; font-size: 14px; line-height: 1.6; }
code { background: #1e293b; padding: 2px 8px; border-radius: 4px; font-size: 13px; }
</style>
</head>
<body>
<div class=""msg"">
<h2>✦ AIChat</h2>
<p>前端 UI 尚未构建。请运行：</p>
<p><code>cd src/AIChat.ChatUI && npm install && npm run build</code></p>
</div>
</body>
</html>";
    }
}
