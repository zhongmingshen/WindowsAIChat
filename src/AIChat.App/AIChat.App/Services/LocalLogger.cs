using System;
using System.Collections.Concurrent;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace AIChat.App.Services;

public static class LocalLogger
{
    private static readonly object _sync = new();
    private static bool _initialized;
    private static string _logFilePath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "logs", "aichat.log");
    private static readonly ConcurrentQueue<string> _queue = new();
    private static readonly AutoResetEvent _signal = new(false);
    private static bool _workerStarted;

    // Log rotation settings
    private const long MaxLogFileSize = 10 * 1024 * 1024; // 10 MB
    private const int MaxLogFileCount = 5;                 // keep up to 5 rotated files

    public static string LogFilePath => _logFilePath;

    public static void Initialize(string basePath)
    {
        lock (_sync)
        {
            var logDir = Path.Combine(basePath, "logs");
            Directory.CreateDirectory(logDir);
            _logFilePath = Path.Combine(logDir, "aichat.log");
            _initialized = true;
            EnsureWorkerStarted();
            Enqueue("INFO", "LocalLogger initialized.");
        }
    }

    public static void Info(string message) => Write("INFO", message);
    public static void Debug(string message) => Write("DEBUG", message);
    public static void Warn(string message) => Write("WARN", message);
    public static void Error(string message, Exception? ex = null)
    {
        var full = ex == null ? message : $"{message} | {ex}";
        Write("ERROR", full);
    }

    private static void Write(string level, string message)
    {
        lock (_sync)
        {
            if (!_initialized)
            {
                var fallbackDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "logs");
                Directory.CreateDirectory(fallbackDir);
                _logFilePath = Path.Combine(fallbackDir, "aichat.log");
                _initialized = true;
            }

            EnsureWorkerStarted();
            Enqueue(level, message);
        }
    }

    private static void EnsureWorkerStarted()
    {
        if (_workerStarted) return;

        _workerStarted = true;
        Task.Run(async () =>
        {
            while (true)
            {
                _signal.WaitOne(200);
                FlushQueue();
                await Task.Yield();
            }
        });
    }

    private static void Enqueue(string level, string message)
    {
        var line = $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff}] [{level}] {message}{Environment.NewLine}";
        _queue.Enqueue(line);
        _signal.Set();
    }

    private static void FlushQueue()
    {
        if (_queue.IsEmpty) return;

        var sb = new StringBuilder();
        while (_queue.TryDequeue(out var line))
        {
            sb.Append(line);
            if (sb.Length >= 32 * 1024)
            {
                break;
            }
        }

        try
        {
            File.AppendAllText(_logFilePath, sb.ToString());
            RotateIfNeeded();
        }
        catch
        {
            // swallow logging failures
        }

        try
        {
            System.Diagnostics.Debug.WriteLine(sb.ToString());
        }
        catch
        {
            // swallow debug output failures
        }
    }

    private static void RotateIfNeeded()
    {
        try
        {
            var fi = new FileInfo(_logFilePath);
            if (!fi.Exists || fi.Length < MaxLogFileSize) return;

            // Shift existing rotated logs: .4 → delete, .3 → .4, .2 → .3, .1 → .2
            for (int i = MaxLogFileCount - 1; i >= 1; i--)
            {
                var src = $"{_logFilePath}.{i}";
                var dst = $"{_logFilePath}.{i + 1}";
                if (File.Exists(dst)) File.Delete(dst);
                if (File.Exists(src)) File.Move(src, dst);
            }

            // Current log → .1
            File.Move(_logFilePath, $"{_logFilePath}.1");
        }
        catch
        {
            // swallow rotation failures
        }
    }

    public static string Preview(string? text, int maxLen = 800)
    {
        if (string.IsNullOrEmpty(text)) return "";
        var normalized = text.Replace("\r", " ").Replace("\n", " ").Trim();
        if (normalized.Length <= maxLen) return normalized;
        return $"{normalized[..maxLen]}... (truncated, total={normalized.Length})";
    }
}
