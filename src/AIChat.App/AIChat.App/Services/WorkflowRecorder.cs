using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows;
using AIChat.App.Models;

namespace AIChat.App.Services;

/// <summary>
/// 工作流录制引擎 — 使用 Win32 低级鼠标/键盘钩子捕获用户操作，
/// 生成可序列化的 WorkflowStep 列表。
///
/// 注意：
///   - 钩子 delegate 必须保持 GC 引用（存为字段）。
///   - 连续键盘输入会被合并为 text_input 步骤。
///   - 前台窗口标题/进程名会一同记录，用于智能重放。
/// </summary>
public class WorkflowRecorder : IDisposable
{
    // ─── Win32 Hook API ──────────────────────────────────
    private delegate IntPtr LowLevelHookProc(int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelHookProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll")]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetModuleHandle(string? lpModuleName);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, char[] lpString, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll")]
    private static extern short GetKeyState(int nVirtKey);

    // Hook constants
    private const int WH_MOUSE_LL = 14;
    private const int WH_KEYBOARD_LL = 13;
    private const int HC_ACTION = 0;

    // Mouse messages
    private const int WM_LBUTTONDOWN = 0x0201;
    private const int WM_RBUTTONDOWN = 0x0204;
    private const int WM_MBUTTONDOWN = 0x0207;
    private const int WM_LBUTTONDBLCLK = 0x0203;

    // Keyboard messages
    private const int WM_KEYDOWN = 0x0100;
    private const int WM_SYSKEYDOWN = 0x0104;

    // Modifier keys
    private const int VK_SHIFT = 0x10;
    private const int VK_CONTROL = 0x11;
    private const int VK_MENU = 0x12;  // Alt
    private const int VK_LWIN = 0x5B;
    private const int VK_RWIN = 0x5C;
    private const int VK_BACK = 0x08;
    private const int VK_DELETE = 0x2E;
    private const int VK_RETURN = 0x0D;
    private const int VK_ESCAPE = 0x1B;
    private const int VK_TAB = 0x09;

    // Structures
    [StructLayout(LayoutKind.Sequential)]
    private struct MSLLHOOKSTRUCT
    {
        public int x;
        public int y;
        public uint mouseData;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KBDLLHOOKSTRUCT
    {
        public uint vkCode;
        public uint scanCode;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    // ─── Instance fields ─────────────────────────────────
    private IntPtr _mouseHook;
    private IntPtr _keyboardHook;
    // 保持 delegate 的 GC 引用（关键！否则钩子回调会被 GC 回收导致崩溃）
    private readonly LowLevelHookProc _mouseProc;
    private readonly LowLevelHookProc _keyboardProc;

    private readonly List<WorkflowStep> _steps = new();
    private readonly Stopwatch _timer = new();
    private bool _recording;
    private bool _disposed;

    // 用于合并连续字符输入
    private readonly List<char> _pendingChars = new();
    private long _pendingCharsStartMs;

    /// <summary>录制状态变化事件</summary>
    public event Action<bool>? RecordingStateChanged;

    /// <summary>新步骤被录制时触发</summary>
    public event Action<int>? StepRecorded;

    public bool IsRecording => _recording;

    public WorkflowRecorder()
    {
        _mouseProc = MouseHookCallback;
        _keyboardProc = KeyboardHookCallback;
    }

    /// <summary>开始录制</summary>
    public void StartRecording()
    {
        if (_recording) return;

        _steps.Clear();
        _pendingChars.Clear();
        _timer.Restart();
        _recording = true;

        var moduleHandle = GetModuleHandle(null);
        _mouseHook = SetWindowsHookEx(WH_MOUSE_LL, _mouseProc, moduleHandle, 0);
        _keyboardHook = SetWindowsHookEx(WH_KEYBOARD_LL, _keyboardProc, moduleHandle, 0);

        if (_mouseHook == IntPtr.Zero || _keyboardHook == IntPtr.Zero)
        {
            var error = Marshal.GetLastWin32Error();
            LocalLogger.Error($"WorkflowRecorder: Failed to set hooks. mouseHook={_mouseHook}, keyboardHook={_keyboardHook}, error={error}");
            StopRecordingInternal();
            return;
        }

        LocalLogger.Info("WorkflowRecorder: Recording started.");
        RecordingStateChanged?.Invoke(true);
    }

    /// <summary>停止录制并返回工作流</summary>
    public Workflow StopRecording(string name, string description = "")
    {
        FlushPendingChars();
        StopRecordingInternal();

        var workflow = new Workflow
        {
            Name = name,
            Description = description,
            Steps = OptimizeSteps(_steps)
        };

        LocalLogger.Info($"WorkflowRecorder: Recording stopped. name={name}, rawSteps={_steps.Count}, optimizedSteps={workflow.Steps.Count}");
        return workflow;
    }

    /// <summary>获取当前已录制的步骤数</summary>
    public int CurrentStepCount => _steps.Count + (_pendingChars.Count > 0 ? 1 : 0);

    // ─── Hook Callbacks ──────────────────────────────────

    private IntPtr MouseHookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode == HC_ACTION && _recording)
        {
            var msg = wParam.ToInt32();
            if (msg == WM_LBUTTONDOWN || msg == WM_RBUTTONDOWN || msg == WM_MBUTTONDOWN || msg == WM_LBUTTONDBLCLK)
            {
                var hookStruct = Marshal.PtrToStructure<MSLLHOOKSTRUCT>(lParam);
                FlushPendingChars();

                var step = new WorkflowStep
                {
                    Type = msg == WM_LBUTTONDBLCLK ? "mouse_dblclick" : "mouse_click",
                    DelayMs = (int)_timer.ElapsedMilliseconds,
                    X = hookStruct.x,
                    Y = hookStruct.y,
                    Button = msg switch
                    {
                        WM_RBUTTONDOWN => "right",
                        WM_MBUTTONDOWN => "middle",
                        _ => "left"
                    }
                };

                CaptureWindowContext(step);
                _steps.Add(step);
                _timer.Restart();
                StepRecorded?.Invoke(_steps.Count);
            }
        }
        return CallNextHookEx(_mouseHook, nCode, wParam, lParam);
    }

    private IntPtr KeyboardHookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode == HC_ACTION && _recording)
        {
            var msg = wParam.ToInt32();
            if (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN)
            {
                var hookStruct = Marshal.PtrToStructure<KBDLLHOOKSTRUCT>(lParam);
                var vk = (int)hookStruct.vkCode;

                // 忽略纯修饰键按下
                if (IsModifierKey(vk)) return CallNextHookEx(_keyboardHook, nCode, wParam, lParam);

                var hasCtrl = (GetKeyState(VK_CONTROL) & 0x8000) != 0;
                var hasAlt = (GetKeyState(VK_MENU) & 0x8000) != 0;
                var hasShift = (GetKeyState(VK_SHIFT) & 0x8000) != 0;
                var hasWin = (GetKeyState(VK_LWIN) & 0x8000) != 0 || (GetKeyState(VK_RWIN) & 0x8000) != 0;

                // 带修饰键（Ctrl/Alt/Win）的组合键 → key_combo
                if (hasCtrl || hasAlt || hasWin)
                {
                    FlushPendingChars();

                    var modifiers = BuildModifierString(hasCtrl, hasAlt, hasShift, hasWin);
                    var step = new WorkflowStep
                    {
                        Type = "key_combo",
                        DelayMs = (int)_timer.ElapsedMilliseconds,
                        Key = VkToKeyName(vk),
                        Modifiers = modifiers
                    };
                    CaptureWindowContext(step);
                    _steps.Add(step);
                    _timer.Restart();
                    StepRecorded?.Invoke(_steps.Count);
                }
                // 功能键、方向键等特殊键 → key_press
                else if (IsSpecialKey(vk))
                {
                    FlushPendingChars();

                    var step = new WorkflowStep
                    {
                        Type = "key_press",
                        DelayMs = (int)_timer.ElapsedMilliseconds,
                        Key = VkToKeyName(vk),
                        Modifiers = hasShift ? "Shift" : null
                    };
                    CaptureWindowContext(step);
                    _steps.Add(step);
                    _timer.Restart();
                    StepRecorded?.Invoke(_steps.Count);
                }
                // 普通可打印字符 → 累积到 pendingChars，稍后合并为 text_input
                else
                {
                    var ch = VkToChar(vk, hasShift);
                    if (ch.HasValue)
                    {
                        if (_pendingChars.Count == 0)
                            _pendingCharsStartMs = _timer.ElapsedMilliseconds;

                        _pendingChars.Add(ch.Value);
                    }
                }
            }
        }
        return CallNextHookEx(_keyboardHook, nCode, wParam, lParam);
    }

    // ─── Helper Methods ──────────────────────────────────

    /// <summary>将累积的字符输入刷出为 text_input 步骤</summary>
    private void FlushPendingChars()
    {
        if (_pendingChars.Count == 0) return;

        var step = new WorkflowStep
        {
            Type = "text_input",
            DelayMs = (int)_pendingCharsStartMs,
            Text = new string(_pendingChars.ToArray())
        };
        CaptureWindowContext(step);
        _steps.Add(step);
        _timer.Restart();
        _pendingChars.Clear();
        StepRecorded?.Invoke(_steps.Count);
    }

    /// <summary>捕获当前前台窗口的标题和进程名</summary>
    private static void CaptureWindowContext(WorkflowStep step)
    {
        try
        {
            var hwnd = GetForegroundWindow();
            if (hwnd == IntPtr.Zero) return;

            // 窗口标题
            var titleBuf = new char[256];
            var len = GetWindowText(hwnd, titleBuf, titleBuf.Length);
            if (len > 0) step.WindowTitle = new string(titleBuf, 0, len);

            // 进程名
            GetWindowThreadProcessId(hwnd, out var pid);
            if (pid > 0)
            {
                try
                {
                    var proc = Process.GetProcessById((int)pid);
                    step.ProcessName = proc.ProcessName;
                }
                catch { /* 进程已退出 */ }
            }
        }
        catch { /* 忽略上下文捕获失败 */ }
    }

    /// <summary>
    /// 优化步骤列表：
    /// - 去除过短延迟（<50ms 的延迟归零）
    /// - 限制最大延迟为 30 秒（避免录制中途暂停导致超长等待）
    /// </summary>
    private static List<WorkflowStep> OptimizeSteps(List<WorkflowStep> raw)
    {
        var result = new List<WorkflowStep>();
        foreach (var step in raw)
        {
            var optimized = new WorkflowStep
            {
                Type = step.Type,
                DelayMs = step.DelayMs < 50 ? 0 : Math.Min(step.DelayMs, 30000),
                X = step.X,
                Y = step.Y,
                Button = step.Button,
                Key = step.Key,
                Modifiers = step.Modifiers,
                Text = step.Text,
                WindowTitle = step.WindowTitle,
                ProcessName = step.ProcessName,
                UiaElementId = step.UiaElementId,
                WaitCondition = step.WaitCondition,
                WaitTimeoutMs = step.WaitTimeoutMs
            };
            result.Add(optimized);
        }
        return result;
    }

    private static bool IsModifierKey(int vk) =>
        vk is VK_SHIFT or VK_CONTROL or VK_MENU or VK_LWIN or VK_RWIN
            or 0xA0 or 0xA1  // LShift, RShift
            or 0xA2 or 0xA3  // LCtrl, RCtrl
            or 0xA4 or 0xA5; // LAlt, RAlt

    private static bool IsSpecialKey(int vk) =>
        vk is VK_RETURN or VK_ESCAPE or VK_TAB or VK_BACK or VK_DELETE
            or (>= 0x70 and <= 0x87)   // F1-F24
            or (>= 0x21 and <= 0x28)   // PageUp/Down, End, Home, Arrows
            or 0x2C or 0x2D            // PrintScreen, Insert
            or 0x90 or 0x91;           // NumLock, ScrollLock

    private static string BuildModifierString(bool ctrl, bool alt, bool shift, bool win)
    {
        var parts = new List<string>();
        if (ctrl) parts.Add("Ctrl");
        if (alt) parts.Add("Alt");
        if (shift) parts.Add("Shift");
        if (win) parts.Add("Win");
        return string.Join("+", parts);
    }

    /// <summary>虚拟键码 → 可读键名</summary>
    private static string VkToKeyName(int vk) => vk switch
    {
        VK_RETURN => "Enter",
        VK_ESCAPE => "Escape",
        VK_TAB => "Tab",
        VK_BACK => "Backspace",
        VK_DELETE => "Delete",
        0x20 => "Space",
        0x21 => "PageUp",
        0x22 => "PageDown",
        0x23 => "End",
        0x24 => "Home",
        0x25 => "Left",
        0x26 => "Up",
        0x27 => "Right",
        0x28 => "Down",
        0x2C => "PrintScreen",
        0x2D => "Insert",
        >= 0x70 and <= 0x87 => $"F{vk - 0x6F}",
        >= 0x30 and <= 0x39 => ((char)vk).ToString(),
        >= 0x41 and <= 0x5A => ((char)vk).ToString(),
        _ => $"VK_{vk:X2}"
    };

    /// <summary>虚拟键码 → 可打印字符（简化版，不处理键盘布局差异）</summary>
    private static char? VkToChar(int vk, bool shift)
    {
        // 字母 A-Z
        if (vk >= 0x41 && vk <= 0x5A)
            return shift ? (char)vk : (char)(vk + 32);

        // 数字 0-9
        if (vk >= 0x30 && vk <= 0x39)
        {
            if (!shift) return (char)vk;
            return vk switch
            {
                0x31 => '!',
                0x32 => '@',
                0x33 => '#',
                0x34 => '$',
                0x35 => '%',
                0x36 => '^',
                0x37 => '&',
                0x38 => '*',
                0x39 => '(',
                0x30 => ')',
                _ => (char)vk
            };
        }

        // 空格
        if (vk == 0x20) return ' ';

        // 常用符号键
        return vk switch
        {
            0xBA => shift ? ':' : ';',
            0xBB => shift ? '+' : '=',
            0xBC => shift ? '<' : ',',
            0xBD => shift ? '_' : '-',
            0xBE => shift ? '>' : '.',
            0xBF => shift ? '?' : '/',
            0xC0 => shift ? '~' : '`',
            0xDB => shift ? '{' : '[',
            0xDC => shift ? '|' : '\\',
            0xDD => shift ? '}' : ']',
            0xDE => shift ? '"' : '\'',
            _ => null
        };
    }

    private void StopRecordingInternal()
    {
        _recording = false;
        _timer.Stop();

        if (_mouseHook != IntPtr.Zero)
        {
            UnhookWindowsHookEx(_mouseHook);
            _mouseHook = IntPtr.Zero;
        }
        if (_keyboardHook != IntPtr.Zero)
        {
            UnhookWindowsHookEx(_keyboardHook);
            _keyboardHook = IntPtr.Zero;
        }

        RecordingStateChanged?.Invoke(false);
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        StopRecordingInternal();
        GC.SuppressFinalize(this);
    }

    ~WorkflowRecorder()
    {
        Dispose();
    }
}
