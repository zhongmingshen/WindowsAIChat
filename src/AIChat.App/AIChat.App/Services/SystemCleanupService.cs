using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

namespace AIChat.App.Services;

/// <summary>
/// 系统清理服务 — 提供垃圾文件清理和内存释放功能。
/// </summary>
public class SystemCleanupService
{
    [DllImport("psapi.dll")]
    private static extern bool EmptyWorkingSet(IntPtr hProcess);

    /// <summary>
    /// 垃圾文件清理结果。
    /// </summary>
    public class CleanupResult
    {
        public long TotalBytesScanned { get; set; }
        public long TotalBytesDeleted { get; set; }
        public int FilesDeleted { get; set; }
        public int FilesFailed { get; set; }
        public List<string> Details { get; set; } = new();
        public List<string> Errors { get; set; } = new();
    }

    /// <summary>
    /// 内存清理结果。
    /// </summary>
    public class MemoryCleanupResult
    {
        public long MemoryBeforeMB { get; set; }
        public long MemoryAfterMB { get; set; }
        public long FreedMB { get; set; }
        public string Details { get; set; } = "";
    }

    /// <summary>
    /// 扫描可清理的临时文件，返回预估可释放的总大小（字节）。
    /// </summary>
    public async Task<long> ScanTempFilesAsync()
    {
        return await Task.Run(() =>
        {
            long totalSize = 0;
            foreach (var dir in GetTempDirectories())
            {
                if (Directory.Exists(dir))
                {
                    totalSize += GetDirectorySize(dir);
                }
            }
            return totalSize;
        });
    }

    /// <summary>
    /// 执行垃圾文件清理。
    /// </summary>
    public async Task<CleanupResult> CleanTempFilesAsync()
    {
        return await Task.Run(() =>
        {
            var result = new CleanupResult();

            foreach (var dir in GetTempDirectories())
            {
                if (!Directory.Exists(dir)) continue;

                var dirName = Path.GetFileName(dir) ?? dir;
                try
                {
                    var (deleted, failed, bytes) = CleanDirectory(dir);
                    result.FilesDeleted += deleted;
                    result.FilesFailed += failed;
                    result.TotalBytesDeleted += bytes;
                    result.Details.Add($"{dirName}: 删除 {deleted} 个文件, 释放 {FormatBytes(bytes)}");
                }
                catch (Exception ex)
                {
                    result.Errors.Add($"{dirName}: {ex.Message}");
                }
            }

            // 清空回收站
            try
            {
                SHEmptyRecycleBin(IntPtr.Zero, null, SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI | SHERB_NOSOUND);
                result.Details.Add("回收站: 已清空");
            }
            catch (Exception ex)
            {
                result.Errors.Add($"回收站清空失败: {ex.Message}");
            }

            return result;
        });
    }

    /// <summary>
    /// 执行内存清理 — 释放所有进程工作集 + 强制 GC。
    /// </summary>
    public async Task<MemoryCleanupResult> CleanMemoryAsync()
    {
        return await Task.Run(() =>
        {
            var beforeMB = GC.GetTotalMemory(false) / (1024 * 1024);
            var process = Process.GetCurrentProcess();
            var systemMemBefore = process.WorkingSet64 / (1024 * 1024);

            // 释放当前进程工作集
            try
            {
                EmptyWorkingSet(process.Handle);
            }
            catch
            {
                // 忽略权限不足的情况
            }

            // 释放其他可访问进程的工作集
            var freedProcessCount = 0;
            try
            {
                foreach (var proc in Process.GetProcesses())
                {
                    try
                    {
                        EmptyWorkingSet(proc.Handle);
                        freedProcessCount++;
                    }
                    catch
                    {
                        // 很多系统进程无权限操作，忽略
                    }
                    finally
                    {
                        proc.Dispose();
                    }
                }
            }
            catch
            {
                // 忽略
            }

            // 强制 GC
            GC.Collect(GC.MaxGeneration, GCCollectionMode.Aggressive, true, true);
            GC.WaitForPendingFinalizers();
            GC.Collect();

            process.Refresh();
            var systemMemAfter = process.WorkingSet64 / (1024 * 1024);
            var afterMB = GC.GetTotalMemory(true) / (1024 * 1024);

            return new MemoryCleanupResult
            {
                MemoryBeforeMB = systemMemBefore,
                MemoryAfterMB = systemMemAfter,
                FreedMB = systemMemBefore - systemMemAfter,
                Details = $"已释放 {freedProcessCount} 个进程的工作集内存，" +
                          $"当前进程内存: {systemMemBefore}MB → {systemMemAfter}MB"
            };
        });
    }

    /// <summary>
    /// 获取需要清理的临时目录列表。
    /// </summary>
    private static List<string> GetTempDirectories()
    {
        var dirs = new List<string>();

        // 用户临时目录
        var userTemp = Path.GetTempPath();
        if (!string.IsNullOrEmpty(userTemp))
            dirs.Add(userTemp);

        // 系统临时目录
        var winTemp = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "Temp");
        if (Directory.Exists(winTemp))
            dirs.Add(winTemp);

        // Windows Prefetch 缓存
        var prefetch = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "Prefetch");
        if (Directory.Exists(prefetch))
            dirs.Add(prefetch);

        // Chrome 缓存
        var chromeCache = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Google", "Chrome", "User Data", "Default", "Cache");
        if (Directory.Exists(chromeCache))
            dirs.Add(chromeCache);

        // Edge 缓存
        var edgeCache = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Microsoft", "Edge", "User Data", "Default", "Cache");
        if (Directory.Exists(edgeCache))
            dirs.Add(edgeCache);

        // Windows Update 缓存
        var wuCache = @"C:\Windows\SoftwareDistribution\Download";
        if (Directory.Exists(wuCache))
            dirs.Add(wuCache);

        return dirs;
    }

    /// <summary>
    /// 清理指定目录中的所有文件（不删除目录本身）。
    /// </summary>
    private static (int deleted, int failed, long bytes) CleanDirectory(string path)
    {
        int deleted = 0, failed = 0;
        long bytes = 0;

        try
        {
            foreach (var file in Directory.EnumerateFiles(path, "*", SearchOption.AllDirectories))
            {
                try
                {
                    var info = new FileInfo(file);
                    var size = info.Length;
                    info.Delete();
                    deleted++;
                    bytes += size;
                }
                catch
                {
                    failed++;
                }
            }

            // 尝试删除空子目录
            foreach (var dir in Directory.EnumerateDirectories(path, "*", SearchOption.AllDirectories)
                         .OrderByDescending(d => d.Length))
            {
                try
                {
                    if (!Directory.EnumerateFileSystemEntries(dir).Any())
                    {
                        Directory.Delete(dir);
                    }
                }
                catch
                {
                    // 忽略
                }
            }
        }
        catch
        {
            // 目录可能被占用
        }

        return (deleted, failed, bytes);
    }

    /// <summary>
    /// 递归计算目录大小。
    /// </summary>
    private static long GetDirectorySize(string path)
    {
        long size = 0;
        try
        {
            foreach (var file in Directory.EnumerateFiles(path, "*", SearchOption.AllDirectories))
            {
                try
                {
                    size += new FileInfo(file).Length;
                }
                catch
                {
                    // 忽略无权限的文件
                }
            }
        }
        catch
        {
            // 忽略
        }
        return size;
    }

    /// <summary>
    /// 格式化字节数为人类可读的字符串。
    /// </summary>
    public static string FormatBytes(long bytes)
    {
        if (bytes < 1024) return $"{bytes} B";
        if (bytes < 1024 * 1024) return $"{bytes / 1024.0:F1} KB";
        if (bytes < 1024 * 1024 * 1024) return $"{bytes / (1024.0 * 1024.0):F1} MB";
        return $"{bytes / (1024.0 * 1024.0 * 1024.0):F2} GB";
    }

    // ─── Win32 回收站 API ────────────────────────

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHEmptyRecycleBin(IntPtr hwnd, string? pszRootPath, uint dwFlags);

    private const uint SHERB_NOCONFIRMATION = 0x00000001;
    private const uint SHERB_NOPROGRESSUI = 0x00000002;
    private const uint SHERB_NOSOUND = 0x00000004;
}
