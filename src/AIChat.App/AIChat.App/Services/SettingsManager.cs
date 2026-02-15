using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using AIChat.App.Models;

namespace AIChat.App.Services;

/// <summary>
/// Manages loading and saving application settings.
/// </summary>
public class SettingsManager
{
    private readonly string _runtimeBasePath;
    private readonly string _configBasePath;
    private readonly string _settingsPath;
    private readonly string _mcpServersPath;
    private readonly string _mcpFolderPath;

    public AppSettings Settings { get; private set; } = new();
    public McpServerConfig McpConfig { get; private set; } = new();

    public SettingsManager(string runtimeBasePath, string? configBasePath = null)
    {
        _runtimeBasePath = runtimeBasePath;
        _configBasePath = configBasePath ?? runtimeBasePath;

        _settingsPath = Path.Combine(_configBasePath, "config", "settings.json");
        _mcpServersPath = Path.Combine(_configBasePath, "config", "mcp-servers.json");
        _mcpFolderPath = Path.Combine(_configBasePath, "mcp");

        LocalLogger.Info($"SettingsManager ctor. RuntimeBase={_runtimeBasePath}; ConfigBase={_configBasePath}; SettingsPath={_settingsPath}; McpPath={_mcpServersPath}");
    }

    public async Task LoadAsync()
    {
        LocalLogger.Info("SettingsManager.LoadAsync start.");
        await EnsureConfigFilesInitializedAsync();

        if (File.Exists(_settingsPath))
        {
            var json = await File.ReadAllTextAsync(_settingsPath);
            Settings = JsonSerializer.Deserialize<AppSettings>(json) ?? new AppSettings();
            LocalLogger.Info($"Settings loaded from {_settingsPath}. ProviderCount={Settings.AI.Providers.Count}");
        }
        else
        {
            LocalLogger.Warn($"Settings file not found: {_settingsPath}");
        }

        if (File.Exists(_mcpServersPath))
        {
            var json = await File.ReadAllTextAsync(_mcpServersPath);
            McpConfig = ParseMcpConfig(json);
            LocalLogger.Info($"MCP config loaded from {_mcpServersPath}. ServerCount={McpConfig.Servers.Count}");
        }
        else
        {
            LocalLogger.Warn($"MCP config file not found: {_mcpServersPath}");
        }

        // Always discover MCP servers from exe-side mcp folder and merge into config
        var discovered = DiscoverMcpConfigFromFolder();
        if (discovered.Servers.Count > 0)
        {
            LocalLogger.Info($"Discovered MCP services from folder count={discovered.Servers.Count}");
            MergeDiscoveredServers(discovered);
            await SaveMcpConfigAsync();
        }

        LocalLogger.Info("SettingsManager.LoadAsync done.");
    }

    private async Task EnsureConfigFilesInitializedAsync()
    {
        LocalLogger.Info("EnsureConfigFilesInitializedAsync start.");
        var configDir = Path.GetDirectoryName(_settingsPath);
        if (configDir != null) Directory.CreateDirectory(configDir);

        var templateSettings = Path.Combine(_runtimeBasePath, "config", "settings.json");
        var templateMcp = Path.Combine(_runtimeBasePath, "config", "mcp-servers.json");

        if (!File.Exists(_settingsPath) && File.Exists(templateSettings))
        {
            var json = await File.ReadAllTextAsync(templateSettings);
            await AtomicWriteAsync(_settingsPath, json);
            LocalLogger.Info($"Initialized settings from template: {templateSettings}");
        }

        // mcp-servers.json init priority:
        // 1) discover from exe\mcp
        // 2) copy runtime template
        if (!File.Exists(_mcpServersPath))
        {
            var discovered = DiscoverMcpConfigFromFolder();
            if (discovered.Servers.Count > 0)
            {
                McpConfig = discovered;
                await SaveMcpConfigAsync();
                LocalLogger.Info("Initialized MCP config from discovered exe-side mcp folder.");
            }
            else if (File.Exists(templateMcp))
            {
                var json = await File.ReadAllTextAsync(templateMcp);
                await AtomicWriteAsync(_mcpServersPath, json);
                LocalLogger.Info($"Initialized MCP config from template: {templateMcp}");
            }
        }

        LocalLogger.Info("EnsureConfigFilesInitializedAsync done.");
    }

    private McpServerConfig DiscoverMcpConfigFromFolder()
    {
        var config = new McpServerConfig();
        if (!Directory.Exists(_mcpFolderPath))
        {
            LocalLogger.Warn($"MCP folder not found for discovery: {_mcpFolderPath}");
            return config;
        }

        foreach (var dir in Directory.GetDirectories(_mcpFolderPath))
        {
            var folderName = Path.GetFileName(dir);
            var entryCandidates = new[] { "index.mjs", "index.js", "index.cjs" };
            var entryName = entryCandidates.FirstOrDefault(name => File.Exists(Path.Combine(dir, name)));
            if (entryName == null)
            {
                LocalLogger.Warn($"Skip MCP folder without entry file(index.mjs/index.js/index.cjs): {dir}");
                continue;
            }

            var manifestPath = Path.Combine(dir, "mcp-manifest.json");
            string serverName = folderName;
            string description = $"MCP 服务: {folderName}";
            Dictionary<string, string>? env = null;

            if (File.Exists(manifestPath))
            {
                try
                {
                    var manifestJson = File.ReadAllText(manifestPath);
                    using var doc = JsonDocument.Parse(manifestJson);
                    var root = doc.RootElement;

                    if (root.TryGetProperty("name", out var nameEl) && nameEl.ValueKind == JsonValueKind.String)
                    {
                        serverName = nameEl.GetString() ?? serverName;
                    }

                    if (root.TryGetProperty("description", out var descEl) && descEl.ValueKind == JsonValueKind.String)
                    {
                        description = descEl.GetString() ?? description;
                    }

                    if (root.TryGetProperty("env", out var envEl) && envEl.ValueKind == JsonValueKind.Object)
                    {
                        env = new Dictionary<string, string>();
                        foreach (var prop in envEl.EnumerateObject())
                        {
                            env[prop.Name] = prop.Value.GetString() ?? "";
                        }
                    }
                }
                catch
                {
                    LocalLogger.Warn($"Invalid MCP manifest ignored: {manifestPath}");
                    // ignore invalid manifest and fallback to folder defaults
                }
            }

            config.Servers.Add(new McpServerEntry
            {
                Name = serverName,
                Description = description,
                Command = "node",
                Args = new List<string> { Path.Combine("mcp", folderName, entryName).Replace('\\', '/') },
                Env = env,
                Enabled = true,
                AutoStart = false
            });

            LocalLogger.Info($"Discovered MCP service: folder={folderName}, name={serverName}");
        }

        LocalLogger.Info($"DiscoverMcpConfigFromFolder done. Count={config.Servers.Count}");
        return config;
    }

    private void MergeDiscoveredServers(McpServerConfig discovered)
    {
        LocalLogger.Info($"MergeDiscoveredServers start. existing={McpConfig.Servers.Count}, discovered={discovered.Servers.Count}");
        if (McpConfig.Servers.Count == 0)
        {
            McpConfig = discovered;
            LocalLogger.Info("MergeDiscoveredServers replaced empty MCP config with discovered config.");
            return;
        }

        var existingByName = McpConfig.Servers.ToDictionary(s => s.Name, StringComparer.OrdinalIgnoreCase);
        var discoveredNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var d in discovered.Servers)
        {
            discoveredNames.Add(d.Name);

            if (existingByName.TryGetValue(d.Name, out var existing))
            {
                // Keep user toggles but refresh runtime command/args/description/env from discovered artifacts
                existing.Description = d.Description;
                existing.Command = d.Command;
                existing.Args = d.Args;
                existing.Env = d.Env;
                LocalLogger.Info($"Merged existing MCP server: {d.Name}");
            }
            else
            {
                McpConfig.Servers.Add(d);
                LocalLogger.Info($"Added new discovered MCP server: {d.Name}");
            }
        }

        // Disable entries no longer present in exe\mcp (retain for audit/history)
        foreach (var entry in McpConfig.Servers)
        {
            if (!discoveredNames.Contains(entry.Name))
            {
                entry.Enabled = false;
                LocalLogger.Warn($"Disabled missing MCP server entry: {entry.Name}");
            }
        }

        LocalLogger.Info($"MergeDiscoveredServers done. result={McpConfig.Servers.Count}");
    }

    /// <summary>
    /// 解析 MCP 配置文件。支持两种格式：
    /// 1. 字典格式（MCP 惯例）：{ "mcpServers": { "name": { command, args, ... } } }
    /// 2. 数组格式：{ "servers": [{ name, command, args, ... }] }
    /// </summary>
    public static McpServerConfig ParseMcpConfig(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;

        // Format 1: dictionary under "mcpServers"
        if (root.TryGetProperty("mcpServers", out var mcpServersElement) &&
            mcpServersElement.ValueKind == JsonValueKind.Object)
        {
            var config = new McpServerConfig();
            foreach (var prop in mcpServersElement.EnumerateObject())
            {
                var entry = JsonSerializer.Deserialize<McpServerEntry>(
                    prop.Value.GetRawText()) ?? new McpServerEntry();
                entry.Name = prop.Name;
                config.Servers.Add(entry);
            }
            LocalLogger.Info($"ParseMcpConfig parsed dictionary format count={config.Servers.Count}");
            return config;
        }

        // Format 2: array under "servers"
        var parsed = JsonSerializer.Deserialize<McpServerConfig>(json) ?? new McpServerConfig();
        LocalLogger.Info($"ParseMcpConfig parsed array format count={parsed.Servers.Count}");
        return parsed;
    }

    public async Task SaveSettingsAsync()
    {
        var dir = Path.GetDirectoryName(_settingsPath);
        if (dir != null) Directory.CreateDirectory(dir);

        var json = JsonSerializer.Serialize(Settings, new JsonSerializerOptions { WriteIndented = true });
        await AtomicWriteAsync(_settingsPath, json);
        LocalLogger.Info($"SaveSettingsAsync wrote {_settingsPath}");
    }

    public async Task SaveMcpConfigAsync()
    {
        var dir = Path.GetDirectoryName(_mcpServersPath);
        if (dir != null) Directory.CreateDirectory(dir);

        var json = JsonSerializer.Serialize(McpConfig, new JsonSerializerOptions { WriteIndented = true });
        await AtomicWriteAsync(_mcpServersPath, json);
        LocalLogger.Info($"SaveMcpConfigAsync wrote {_mcpServersPath}, serverCount={McpConfig.Servers.Count}");
    }

    /// <summary>
    /// Write file atomically: write to a temp file first, then rename to target.
    /// This prevents file corruption if the process is interrupted during write.
    /// </summary>
    private static async Task AtomicWriteAsync(string targetPath, string content)
    {
        var tempPath = targetPath + ".tmp";
        try
        {
            await File.WriteAllTextAsync(tempPath, content);
            // File.Move with overwrite is atomic on NTFS
            File.Move(tempPath, targetPath, overwrite: true);
        }
        catch
        {
            // Clean up temp file on failure
            try { File.Delete(tempPath); } catch { }
            throw;
        }
    }

    public void SetSettings(AppSettings settings)
    {
        Settings = settings;
        LocalLogger.Info($"SetSettings called. ProviderCount={Settings.AI.Providers.Count}");
    }

    public void SetMcpConfig(McpServerConfig mcpConfig)
    {
        McpConfig = mcpConfig;
        LocalLogger.Info($"SetMcpConfig called. ServerCount={McpConfig.Servers.Count}");
    }

    public AIProviderConfig GetDefaultProvider()
    {
        if (Settings.AI.Providers.Count == 0)
        {
            Settings.AI.Providers.Add(new AIProviderConfig
            {
                Name = "DeepSeek",
                BaseUrl = "https://api.deepseek.com",
                ApiKey = "",
                Model = "deepseek-chat",
                IsDefault = true
            });
            LocalLogger.Warn("GetDefaultProvider: providers empty, injected DeepSeek default.");
        }

        var provider = Settings.AI.Providers.Find(p => p.IsDefault)
               ?? Settings.AI.Providers[0];
        LocalLogger.Info($"GetDefaultProvider -> {provider.Name}");
        return provider;
    }
}
