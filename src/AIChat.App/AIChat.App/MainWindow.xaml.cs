using System;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Windows;
using System.Windows.Input;
using Microsoft.Win32;
using AIChat.App.AppBar;
using AIChat.App.Bridge;
using AIChat.App.Models;
using AIChat.App.Services;
using AIChat.App.Services.AIProvider;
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
    private string _currentMode = "appbar";
    private bool _isShuttingDown;
    private bool _reallyClosing;
    private Forms.NotifyIcon? _notifyIcon;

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

            // Initialize AI provider + orchestrator
            RebuildOrchestratorFromSettings();

            // Send initial config to frontend
            _bridge.SendConfigUpdate(BuildFrontendConfig());
            HandleGetConversations();
            LocalLogger.Info("Initial config pushed to frontend.");

            // ─── System Tray Icon ────────────────────────
            InitializeNotifyIcon();

            // ─── Start Minimized ────────────────────────
            if (settings.Sidebar.StartMinimized)
            {
                LocalLogger.Info("StartMinimized enabled, hiding window to tray.");
                Hide();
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
                        await _orchestrator.ProcessUserMessageAsync(content, images);
                        HandleGetConversations();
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
            _settingsManager.Settings.AI.MaxToolCallRounds);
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
            settingsJson = JsonSerializer.Serialize(settings, new JsonSerializerOptions { WriteIndented = true }),
            mcpServersJson = JsonSerializer.Serialize(_settingsManager.McpConfig, new JsonSerializerOptions { WriteIndented = true })
        };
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

    private void Close_Click(object sender, RoutedEventArgs e)
    {
        LocalLogger.Info("Close_Click invoked — hiding to tray.");
        Hide();
    }

    private async void MainWindow_Closing(object? sender, System.ComponentModel.CancelEventArgs e)
    {
        // If not explicitly exiting via tray menu, hide to tray instead
        if (!_reallyClosing)
        {
            e.Cancel = true;
            Hide();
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

            _appBarManager?.Dispose();
            _floatingManager?.Deactivate();
            _aiProvider?.Dispose();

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

    private void InitializeNotifyIcon()
    {
        _notifyIcon = new Forms.NotifyIcon
        {
            Text = "AIChat",
            Visible = true
        };

        // Create a simple icon programmatically (blue circle with "AI" text)
        _notifyIcon.Icon = CreateTrayIcon();

        // Right-click context menu
        var contextMenu = new Forms.ContextMenuStrip();
        contextMenu.Items.Add("显示窗口", null, (_, _) => Dispatcher.Invoke(ShowFromTray));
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

        LocalLogger.Info("Window restored from tray.");
    }

    private void ExitFromTray()
    {
        _reallyClosing = true;
        Close();
    }

    // ─── Auto-Start with Windows ────────────────────────

    private const string AutoStartRegistryKey = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Run";
    private const string AutoStartAppName = "AIChat";

    private static void ApplyStartWithWindows(bool enable)
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(AutoStartRegistryKey, writable: true);
            if (key == null) return;

            if (enable)
            {
                var exePath = Environment.ProcessPath ?? System.Diagnostics.Process.GetCurrentProcess().MainModule?.FileName;
                if (!string.IsNullOrEmpty(exePath))
                {
                    key.SetValue(AutoStartAppName, $"\"{exePath}\"");
                    LocalLogger.Info($"Auto-start enabled: {exePath}");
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
                await _orchestrator.ProcessUserMessageAsync(lastUserContent, lastUserImages);
                HandleGetConversations();
            }
        }
        catch (Exception ex)
        {
            LocalLogger.Error("HandleRegenerate error.", ex);
        }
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
