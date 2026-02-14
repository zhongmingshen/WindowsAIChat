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
}
