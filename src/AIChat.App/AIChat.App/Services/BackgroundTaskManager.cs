using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;

namespace AIChat.App.Services;

/// <summary>
/// Manages background tasks for long-running tool calls (>5s).
/// Provides task tracking, status updates, and Windows Toast notifications.
/// </summary>
public class BackgroundTaskManager
{
    private readonly ConcurrentDictionary<string, BackgroundTaskInfo> _tasks = new();

    /// <summary>Fired when any task's status changes.</summary>
    public event Action<BackgroundTaskInfo>? TaskStatusChanged;

    /// <summary>
    /// Register a new background task and mark it as Running.
    /// </summary>
    public string RegisterTask(string description, string conversationId)
    {
        var task = new BackgroundTaskInfo
        {
            Id = Guid.NewGuid().ToString("N")[..8],
            Description = description,
            Status = BgTaskStatus.Running,
            ConversationId = conversationId,
            StartedAt = DateTime.Now
        };
        _tasks[task.Id] = task;
        TaskStatusChanged?.Invoke(task);
        LocalLogger.Info($"BackgroundTask registered: id={task.Id}, desc={description}");
        return task.Id;
    }

    /// <summary>
    /// Complete a task with an optional result summary.
    /// </summary>
    public void CompleteTask(string id, string? resultSummary = null)
    {
        if (_tasks.TryGetValue(id, out var task))
        {
            task.Status = BgTaskStatus.Completed;
            task.CompletedAt = DateTime.Now;
            task.ResultSummary = resultSummary;
            task.Progress = 100;
            TaskStatusChanged?.Invoke(task);
            LocalLogger.Info($"BackgroundTask completed: id={id}");
            ShowToastNotification(task);
        }
    }

    /// <summary>
    /// Mark a task as failed.
    /// </summary>
    public void FailTask(string id, string error)
    {
        if (_tasks.TryGetValue(id, out var task))
        {
            task.Status = BgTaskStatus.Failed;
            task.CompletedAt = DateTime.Now;
            task.ResultSummary = error;
            TaskStatusChanged?.Invoke(task);
            LocalLogger.Info($"BackgroundTask failed: id={id}, error={error}");
            ShowToastNotification(task);
        }
    }

    /// <summary>
    /// Update progress for a running task.
    /// </summary>
    public void UpdateProgress(string id, int progress)
    {
        if (_tasks.TryGetValue(id, out var task) && task.Status == BgTaskStatus.Running)
        {
            task.Progress = Math.Clamp(progress, 0, 100);
            TaskStatusChanged?.Invoke(task);
        }
    }

    /// <summary>Get all currently running or pending tasks.</summary>
    public List<BackgroundTaskInfo> GetActiveTasks()
        => _tasks.Values.Where(t => t.Status == BgTaskStatus.Running || t.Status == BgTaskStatus.Pending).ToList();

    /// <summary>Get recent tasks (for UI display).</summary>
    public List<BackgroundTaskInfo> GetRecentTasks(int count = 20)
        => _tasks.Values.OrderByDescending(t => t.StartedAt).Take(count).ToList();

    /// <summary>Get all tasks as serializable DTOs for the frontend.</summary>
    public List<object> GetTasksForFrontend()
    {
        return _tasks.Values
            .OrderByDescending(t => t.StartedAt)
            .Take(20)
            .Select(t => new
            {
                id = t.Id,
                description = t.Description,
                status = t.Status switch
                {
                    BgTaskStatus.Pending => "pending",
                    BgTaskStatus.Running => "running",
                    BgTaskStatus.Completed => "completed",
                    BgTaskStatus.Failed => "failed",
                    _ => "running"
                },
                progress = t.Progress,
                startedAt = t.StartedAt.ToString("o"),
                completedAt = t.CompletedAt?.ToString("o"),
                result = TruncateString(t.ResultSummary, 200),
                conversationId = t.ConversationId
            })
            .ToList<object>();
    }

    /// <summary>
    /// Show a Windows Toast notification for completed/failed tasks.
    /// Uses Microsoft.Toolkit.Uwp.Notifications via ToastContentBuilder.
    /// </summary>
    private void ShowToastNotification(BackgroundTaskInfo task)
    {
        try
        {
            var title = task.Status == BgTaskStatus.Completed ? "✅ 任务完成" : "❌ 任务失败";
            var body = task.Description;
            if (!string.IsNullOrEmpty(task.ResultSummary))
            {
                body += "\n" + TruncateString(task.ResultSummary, 120);
            }

            new Microsoft.Toolkit.Uwp.Notifications.ToastContentBuilder()
                .AddText(title)
                .AddText(body)
                .AddArgument("action", "viewTask")
                .AddArgument("taskId", task.Id)
                .AddArgument("conversationId", task.ConversationId)
                .Show();

            LocalLogger.Info($"Toast notification shown for task={task.Id}");
        }
        catch (Exception ex)
        {
            // Toast failures are non-fatal — the app still functions
            LocalLogger.Error($"Toast notification failed for task={task.Id}", ex);
        }
    }

    private static string? TruncateString(string? s, int maxLen)
    {
        if (string.IsNullOrEmpty(s)) return s;
        return s.Length > maxLen ? s[..maxLen] + "…" : s;
    }

    /// <summary>Clean up completed/failed tasks older than the specified duration.</summary>
    public void PurgeOldTasks(TimeSpan maxAge)
    {
        var cutoff = DateTime.Now - maxAge;
        var toRemove = _tasks.Values
            .Where(t => (t.Status == BgTaskStatus.Completed || t.Status == BgTaskStatus.Failed) && t.CompletedAt < cutoff)
            .Select(t => t.Id)
            .ToList();

        foreach (var id in toRemove)
        {
            _tasks.TryRemove(id, out _);
        }
    }
}

/// <summary>
/// Background task status enum (named BgTaskStatus to avoid conflict with System.Threading.Tasks.TaskStatus).
/// </summary>
public enum BgTaskStatus
{
    Pending,
    Running,
    Completed,
    Failed
}

/// <summary>
/// Holds state for a single background task.
/// </summary>
public class BackgroundTaskInfo
{
    public string Id { get; set; } = "";
    public string Description { get; set; } = "";
    public BgTaskStatus Status { get; set; }
    public int Progress { get; set; }
    public string ConversationId { get; set; } = "";
    public DateTime StartedAt { get; set; }
    public DateTime? CompletedAt { get; set; }
    public string? ResultSummary { get; set; }
}
