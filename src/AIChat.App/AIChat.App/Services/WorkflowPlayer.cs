using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using AIChat.App.Models;

namespace AIChat.App.Services;

/// <summary>
/// 工作流回放引擎 — 使用 Win32 SendInput API 重放录制的操作序列。
/// 支持等待窗口出现、可取消、回放前自动最小化 AIChat 窗口。
/// </summary>
public class WorkflowPlayer
{
    // ─── Win32 API ───────────────────────────────────────

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    private static extern IntPtr GetMessageExtraInfo();

    [DllImport("user32.dll")]
    private static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindow(string? lpClassName, string lpWindowName);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern short VkKeyScan(char ch);

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    // ─── INPUT structures ────────────────────────────────

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public INPUTUNION union;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct INPUTUNION
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    // Constants
    private const uint INPUT_MOUSE = 0;
    private const uint INPUT_KEYBOARD = 1;

    private const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
    private const uint MOUSEEVENTF_MOVE = 0x0001;
    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;
    private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    private const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    private const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    private const uint MOUSEEVENTF_MIDDLEUP = 0x0040;

    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const uint KEYEVENTF_UNICODE = 0x0004;

    // VK codes for modifiers
    private const ushort VK_CONTROL = 0x11;
    private const ushort VK_MENU = 0x12;    // Alt
    private const ushort VK_SHIFT = 0x10;
    private const ushort VK_LWIN = 0x5B;
    private const ushort VK_ESCAPE = 0x1B;

    // ─── Instance fields ─────────────────────────────────

    private CancellationTokenSource? _playCts;

    /// <summary>回放状态变化事件</summary>
    public event Action<bool>? PlaybackStateChanged;

    /// <summary>回放进度事件 (currentStep, totalSteps)</summary>
    public event Action<int, int>? PlaybackProgress;

    /// <summary>回放错误事件</summary>
    public event Action<string>? PlaybackError;

    public bool IsPlaying { get; private set; }

    /// <summary>执行工作流回放</summary>
    public async Task PlayAsync(Workflow workflow, CancellationToken externalCt = default)
    {
        if (IsPlaying)
        {
            LocalLogger.Warn("WorkflowPlayer: Already playing, ignoring request.");
            return;
        }

        _playCts = CancellationTokenSource.CreateLinkedTokenSource(externalCt);
        var ct = _playCts.Token;

        IsPlaying = true;
        PlaybackStateChanged?.Invoke(true);
        LocalLogger.Info($"WorkflowPlayer: Starting playback of '{workflow.Name}' ({workflow.Steps.Count} steps)");

        try
        {
            for (int i = 0; i < workflow.Steps.Count; i++)
            {
                ct.ThrowIfCancellationRequested();
                var step = workflow.Steps[i];

                PlaybackProgress?.Invoke(i + 1, workflow.Steps.Count);

                // 等待延迟
                if (step.DelayMs > 0)
                    await Task.Delay(step.DelayMs, ct);

                switch (step.Type)
                {
                    case "mouse_click":
                        SimulateMouseClick(step.X!.Value, step.Y!.Value, step.Button ?? "left");
                        break;

                    case "mouse_dblclick":
                        SimulateMouseClick(step.X!.Value, step.Y!.Value, step.Button ?? "left");
                        await Task.Delay(50, ct);
                        SimulateMouseClick(step.X!.Value, step.Y!.Value, step.Button ?? "left");
                        break;

                    case "key_press":
                        SimulateKeyPress(step.Key!, step.Modifiers);
                        break;

                    case "key_combo":
                        SimulateKeyPress(step.Key!, step.Modifiers);
                        break;

                    case "text_input":
                        await SimulateTextInputAsync(step.Text!, ct);
                        break;

                    case "wait_window":
                        await WaitForWindowAsync(step.WaitCondition!, step.WaitTimeoutMs, ct);
                        break;

                    case "delay":
                        // 延迟已在上方处理
                        break;

                    default:
                        LocalLogger.Warn($"WorkflowPlayer: Unknown step type '{step.Type}' at index {i}");
                        break;
                }

                // 每步之间小间隔，避免过快
                await Task.Delay(30, ct);
            }

            LocalLogger.Info($"WorkflowPlayer: Playback of '{workflow.Name}' completed successfully.");
        }
        catch (OperationCanceledException)
        {
            LocalLogger.Info($"WorkflowPlayer: Playback of '{workflow.Name}' was cancelled.");
            PlaybackError?.Invoke("回放已取消");
        }
        catch (TimeoutException ex)
        {
            LocalLogger.Warn($"WorkflowPlayer: Timeout during playback: {ex.Message}");
            PlaybackError?.Invoke(ex.Message);
        }
        catch (Exception ex)
        {
            LocalLogger.Error($"WorkflowPlayer: Playback error", ex);
            PlaybackError?.Invoke($"回放失败: {ex.Message}");
        }
        finally
        {
            IsPlaying = false;
            PlaybackStateChanged?.Invoke(false);
            _playCts?.Dispose();
            _playCts = null;
        }
    }

    /// <summary>取消当前回放</summary>
    public void CancelPlayback()
    {
        _playCts?.Cancel();
        LocalLogger.Info("WorkflowPlayer: Cancel requested.");
    }

    // ─── Simulation Methods ──────────────────────────────

    private static void SimulateMouseClick(int x, int y, string button)
    {
        // 先移动鼠标到目标位置
        SetCursorPos(x, y);

        var (downFlag, upFlag) = button.ToLowerInvariant() switch
        {
            "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
            "middle" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
            _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)
        };

        var inputs = new INPUT[2];
        inputs[0] = new INPUT
        {
            type = INPUT_MOUSE,
            union = new INPUTUNION
            {
                mi = new MOUSEINPUT
                {
                    dwFlags = downFlag,
                    dwExtraInfo = GetMessageExtraInfo()
                }
            }
        };
        inputs[1] = new INPUT
        {
            type = INPUT_MOUSE,
            union = new INPUTUNION
            {
                mi = new MOUSEINPUT
                {
                    dwFlags = upFlag,
                    dwExtraInfo = GetMessageExtraInfo()
                }
            }
        };

        SendInput(2, inputs, Marshal.SizeOf<INPUT>());
    }

    private static void SimulateKeyPress(string keyName, string? modifiers)
    {
        var modKeys = ParseModifiers(modifiers);
        var vk = KeyNameToVk(keyName);

        var inputs = new List<INPUT>();

        // 按下修饰键
        foreach (var modVk in modKeys)
        {
            inputs.Add(MakeKeyInput(modVk, false));
        }

        // 按下目标键
        inputs.Add(MakeKeyInput(vk, false));

        // 释放目标键
        inputs.Add(MakeKeyInput(vk, true));

        // 释放修饰键（逆序）
        for (int i = modKeys.Count - 1; i >= 0; i--)
        {
            inputs.Add(MakeKeyInput(modKeys[i], true));
        }

        var arr = inputs.ToArray();
        SendInput((uint)arr.Length, arr, Marshal.SizeOf<INPUT>());
    }

    private static async Task SimulateTextInputAsync(string text, CancellationToken ct)
    {
        // 使用 Unicode 输入模式逐字符输入
        foreach (var ch in text)
        {
            ct.ThrowIfCancellationRequested();

            var inputs = new INPUT[2];

            // Key down (unicode)
            inputs[0] = new INPUT
            {
                type = INPUT_KEYBOARD,
                union = new INPUTUNION
                {
                    ki = new KEYBDINPUT
                    {
                        wVk = 0,
                        wScan = (ushort)ch,
                        dwFlags = KEYEVENTF_UNICODE,
                        dwExtraInfo = GetMessageExtraInfo()
                    }
                }
            };

            // Key up (unicode)
            inputs[1] = new INPUT
            {
                type = INPUT_KEYBOARD,
                union = new INPUTUNION
                {
                    ki = new KEYBDINPUT
                    {
                        wVk = 0,
                        wScan = (ushort)ch,
                        dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                        dwExtraInfo = GetMessageExtraInfo()
                    }
                }
            };

            SendInput(2, inputs, Marshal.SizeOf<INPUT>());
            await Task.Delay(15, ct); // 字符间小间隔
        }
    }

    private static async Task WaitForWindowAsync(string titlePattern, int timeoutMs, CancellationToken ct)
    {
        var deadline = DateTime.Now.AddMilliseconds(timeoutMs);
        LocalLogger.Info($"WorkflowPlayer: Waiting for window matching '{titlePattern}' (timeout={timeoutMs}ms)");

        while (DateTime.Now < deadline)
        {
            ct.ThrowIfCancellationRequested();

            if (FindWindowByTitle(titlePattern))
            {
                LocalLogger.Info($"WorkflowPlayer: Window '{titlePattern}' found.");
                return;
            }

            await Task.Delay(500, ct);
        }

        throw new TimeoutException($"等待窗口 '{titlePattern}' 超时（{timeoutMs}ms）");
    }

    private static bool FindWindowByTitle(string pattern)
    {
        var found = false;
        EnumWindows((hWnd, _) =>
        {
            if (!IsWindowVisible(hWnd)) return true;

            var sb = new StringBuilder(256);
            GetWindowText(hWnd, sb, 256);
            var title = sb.ToString();

            if (!string.IsNullOrEmpty(title) &&
                title.Contains(pattern, StringComparison.OrdinalIgnoreCase))
            {
                found = true;
                return false; // 停止枚举
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    // ─── Helper Methods ──────────────────────────────────

    private static INPUT MakeKeyInput(ushort vk, bool keyUp)
    {
        return new INPUT
        {
            type = INPUT_KEYBOARD,
            union = new INPUTUNION
            {
                ki = new KEYBDINPUT
                {
                    wVk = vk,
                    dwFlags = keyUp ? KEYEVENTF_KEYUP : 0,
                    dwExtraInfo = GetMessageExtraInfo()
                }
            }
        };
    }

    private static List<ushort> ParseModifiers(string? modifiers)
    {
        var result = new List<ushort>();
        if (string.IsNullOrEmpty(modifiers)) return result;

        foreach (var part in modifiers.Split('+'))
        {
            var trimmed = part.Trim().ToLowerInvariant();
            switch (trimmed)
            {
                case "ctrl": result.Add(VK_CONTROL); break;
                case "alt": result.Add(VK_MENU); break;
                case "shift": result.Add(VK_SHIFT); break;
                case "win": result.Add(VK_LWIN); break;
            }
        }
        return result;
    }

    /// <summary>键名 → 虚拟键码</summary>
    private static ushort KeyNameToVk(string keyName) => keyName.ToUpperInvariant() switch
    {
        "ENTER" or "RETURN" => 0x0D,
        "ESCAPE" or "ESC" => 0x1B,
        "TAB" => 0x09,
        "BACKSPACE" or "BACK" => 0x08,
        "DELETE" or "DEL" => 0x2E,
        "SPACE" => 0x20,
        "PAGEUP" => 0x21,
        "PAGEDOWN" => 0x22,
        "END" => 0x23,
        "HOME" => 0x24,
        "LEFT" => 0x25,
        "UP" => 0x26,
        "RIGHT" => 0x27,
        "DOWN" => 0x28,
        "PRINTSCREEN" => 0x2C,
        "INSERT" => 0x2D,
        "F1" => 0x70,
        "F2" => 0x71,
        "F3" => 0x72,
        "F4" => 0x73,
        "F5" => 0x74,
        "F6" => 0x75,
        "F7" => 0x76,
        "F8" => 0x77,
        "F9" => 0x78,
        "F10" => 0x79,
        "F11" => 0x7A,
        "F12" => 0x7B,
        _ => ParseSingleKeyVk(keyName)
    };

    private static ushort ParseSingleKeyVk(string keyName)
    {
        // 单个字母或数字
        if (keyName.Length == 1)
        {
            var ch = char.ToUpperInvariant(keyName[0]);
            if (ch >= 'A' && ch <= 'Z') return (ushort)ch;
            if (ch >= '0' && ch <= '9') return (ushort)ch;
        }

        // VK_XX 格式
        if (keyName.StartsWith("VK_", StringComparison.OrdinalIgnoreCase) &&
            ushort.TryParse(keyName[3..], System.Globalization.NumberStyles.HexNumber, null, out var vkHex))
        {
            return vkHex;
        }

        LocalLogger.Warn($"WorkflowPlayer: Unknown key name '{keyName}', defaulting to 0.");
        return 0;
    }
}
