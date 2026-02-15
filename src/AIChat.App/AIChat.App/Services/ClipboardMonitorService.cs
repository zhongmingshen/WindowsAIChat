using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Interop;
using AIChat.App.Models;

namespace AIChat.App.Services;

/// <summary>
/// 系统级剪贴板监听服务。
/// 使用 Win32 AddClipboardFormatListener 实时监听剪贴板变化，
/// 将内容保存到 SQLite 并通知前端。
/// </summary>
public class ClipboardMonitorService : IDisposable
{
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool AddClipboardFormatListener(IntPtr hwnd);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RemoveClipboardFormatListener(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    private const int WM_CLIPBOARDUPDATE = 0x031D;
    private const int MaxContentBytes = 1024 * 1024; // 1MB limit for storage
    private const int MaxEntries = 500;

    private readonly Window _window;
    private readonly DatabaseService _databaseService;
    private IntPtr _hwnd;
    private bool _isListening;
    private bool _disposed;

    /// <summary>标志位：忽略本应用自身的剪贴板写入</summary>
    private volatile bool _ignoreSelfWrite;

    /// <summary>上次剪贴板内容的哈希值，用于去重</summary>
    private int _lastContentHash;

    /// <summary>新剪贴板条目事件</summary>
    public event Action<ClipboardEntry, string?>? NewEntryReceived;

    public ClipboardMonitorService(Window window, DatabaseService databaseService)
    {
        _window = window;
        _databaseService = databaseService;
    }

    /// <summary>开始监听剪贴板变化（需在 Loaded 后调用）</summary>
    public void StartListening()
    {
        if (_isListening) return;

        _hwnd = new WindowInteropHelper(_window).Handle;
        if (_hwnd == IntPtr.Zero)
        {
            LocalLogger.Error("ClipboardMonitor: 无法获取窗口句柄");
            return;
        }

        var source = HwndSource.FromHwnd(_hwnd);
        source?.AddHook(WndProc);

        if (AddClipboardFormatListener(_hwnd))
        {
            _isListening = true;
            LocalLogger.Info("ClipboardMonitor: 剪贴板监听已启动");
        }
        else
        {
            LocalLogger.Error($"ClipboardMonitor: AddClipboardFormatListener 失败, Error={Marshal.GetLastWin32Error()}");
        }
    }

    /// <summary>停止监听</summary>
    public void StopListening()
    {
        if (!_isListening) return;

        if (_hwnd != IntPtr.Zero)
        {
            RemoveClipboardFormatListener(_hwnd);

            var source = HwndSource.FromHwnd(_hwnd);
            source?.RemoveHook(WndProc);
        }

        _isListening = false;
        LocalLogger.Info("ClipboardMonitor: 剪贴板监听已停止");
    }

    /// <summary>设置忽略标志位（本应用写入剪贴板前调用）</summary>
    public void SetIgnoreSelfWrite(bool ignore)
    {
        _ignoreSelfWrite = ignore;
    }

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == WM_CLIPBOARDUPDATE)
        {
            // 异步处理，不阻塞 UI 线程
            _ = Task.Run(() => HandleClipboardChangeAsync());
            handled = true;
        }

        return IntPtr.Zero;
    }

    private async Task HandleClipboardChangeAsync()
    {
        try
        {
            // 检查忽略标志位
            if (_ignoreSelfWrite)
            {
                _ignoreSelfWrite = false;
                return;
            }

            // 获取前台窗口进程名
            string? sourceApp = null;
            try
            {
                var foregroundHwnd = GetForegroundWindow();
                if (foregroundHwnd != IntPtr.Zero)
                {
                    GetWindowThreadProcessId(foregroundHwnd, out uint pid);
                    if (pid != 0)
                    {
                        var process = Process.GetProcessById((int)pid);
                        sourceApp = process.ProcessName + ".exe";
                    }
                }
            }
            catch
            {
                // 获取进程名失败不影响主流程
            }

            // 在 UI 线程上读取剪贴板内容
            string? content = null;
            string contentType = "text";

            await _window.Dispatcher.InvokeAsync(() =>
            {
                try
                {
                    if (System.Windows.Clipboard.ContainsText())
                    {
                        content = System.Windows.Clipboard.GetText();
                        contentType = "text";

                        // 检测 HTML 格式
                        if (System.Windows.Clipboard.ContainsData(System.Windows.DataFormats.Html))
                        {
                            contentType = "html";
                        }
                    }
                    else if (System.Windows.Clipboard.ContainsImage())
                    {
                        // 图片内容只保存描述信息（不存原图到数据库）
                        var image = System.Windows.Clipboard.GetImage();
                        if (image != null)
                        {
                            content = $"[图片 {image.PixelWidth}x{image.PixelHeight}]";
                            contentType = "image";
                        }
                    }
                    else if (System.Windows.Clipboard.ContainsFileDropList())
                    {
                        var files = System.Windows.Clipboard.GetFileDropList();
                        if (files.Count > 0)
                        {
                            content = string.Join("\n", files.Cast<string>());
                            contentType = "file";
                        }
                    }
                }
                catch (Exception ex)
                {
                    LocalLogger.Debug($"ClipboardMonitor: 读取剪贴板内容失败: {ex.Message}");
                }
            });

            if (string.IsNullOrEmpty(content))
            {
                return;
            }

            // 快速去重：跟上一次内容相同则忽略
            var hash = content.GetHashCode();
            if (hash == _lastContentHash)
            {
                return;
            }
            _lastContentHash = hash;

            // 大体积内容限制
            var byteSize = System.Text.Encoding.UTF8.GetByteCount(content);
            if (byteSize > MaxContentBytes)
            {
                content = content[..Math.Min(content.Length, MaxContentBytes / 2)];
                byteSize = System.Text.Encoding.UTF8.GetByteCount(content);
                LocalLogger.Info($"ClipboardMonitor: 内容超过 1MB，已截断");
            }

            // 存储到数据库
            var entryId = await _databaseService.AddClipboardEntryAsync(content, contentType, sourceApp);

            // 限制条数
            await _databaseService.EnforceClipboardLimitAsync(MaxEntries);

            // 构建条目用于通知
            var entry = new ClipboardEntry
            {
                Id = entryId,
                Content = content,
                ContentType = contentType,
                Preview = content.Length > 200 ? content[..200] : content,
                ByteSize = byteSize,
                Pinned = false,
                SourceApp = sourceApp,
                CreatedAt = DateTime.Now
            };

            // 智能检测 AI 处理建议
            string? aiSuggestion = DetectAiSuggestion(content, contentType);

            // 触发事件通知 MainWindow
            NewEntryReceived?.Invoke(entry, aiSuggestion);

            LocalLogger.Debug($"ClipboardMonitor: 记录新条目 id={entryId}, type={contentType}, size={byteSize}, source={sourceApp}");
        }
        catch (Exception ex)
        {
            LocalLogger.Error("ClipboardMonitor: HandleClipboardChangeAsync 异常", ex);
        }
    }

    /// <summary>检测内容是否适合 AI 处理，返回建议文案</summary>
    private static string? DetectAiSuggestion(string content, string type)
    {
        if (type != "text") return null;

        var trimmed = content.TrimStart();

        // JSON 检测
        if (trimmed.StartsWith("{") || trimmed.StartsWith("["))
        {
            try
            {
                // 简单验证是否可能是 JSON
                if ((trimmed.StartsWith("{") && trimmed.TrimEnd().EndsWith("}")) ||
                    (trimmed.StartsWith("[") && trimmed.TrimEnd().EndsWith("]")))
                {
                    return "检测到 JSON 内容，需要格式化吗？";
                }
            }
            catch { }
        }

        // 代码检测
        if (ContainsCodePatterns(content))
        {
            return "检测到代码片段，需要解释/优化吗？";
        }

        // 长文本检测（>500字符）
        if (content.Length > 500)
        {
            return "检测到长文本，需要总结吗？";
        }

        return null;
    }

    /// <summary>检测内容是否包含常见代码模式</summary>
    private static bool ContainsCodePatterns(string content)
    {
        // 常见代码关键字和模式
        var codePatterns = new[]
        {
            @"\bfunction\s+\w+",
            @"\bclass\s+\w+",
            @"\bdef\s+\w+",
            @"\bimport\s+",
            @"\bpublic\s+(class|void|static|int|string)",
            @"\bconst\s+\w+\s*=",
            @"\blet\s+\w+\s*=",
            @"\bvar\s+\w+\s*=",
            @"if\s*\(.+\)\s*\{",
            @"for\s*\(.+\)\s*\{",
            @"=>\s*\{",
            @"#include\s*<",
            @"using\s+System",
        };

        foreach (var pattern in codePatterns)
        {
            if (Regex.IsMatch(content, pattern, RegexOptions.IgnoreCase))
            {
                return true;
            }
        }

        return false;
    }

    public void Dispose()
    {
        if (!_disposed)
        {
            StopListening();
            _disposed = true;
        }
    }
}
