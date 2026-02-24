using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using AIChat.App.Models;

namespace AIChat.App.Services;

/// <summary>
/// Manages system-wide global hotkeys using Win32 RegisterHotKey API.
/// Supports configurable key bindings, selected-text capture, and conflict detection.
/// </summary>
public class HotkeyManager : IDisposable
{
    // ─── Win32 API ───────────────────────────────────────
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    private static extern IntPtr GetMessageExtraInfo();

    [DllImport("user32.dll")]
    private static extern uint GetClipboardSequenceNumber();

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    private const int WM_HOTKEY = 0x0312;

    // ─── SendInput structures ────────────────────────────
    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public INPUTUNION union;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct INPUTUNION
    {
        [FieldOffset(0)] public KEYBDINPUT ki;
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

    private const uint INPUT_KEYBOARD = 1;
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const ushort VK_CONTROL = 0x11;
    private const ushort VK_C = 0x43;
    private const int VK_SHIFT = 0x10;
    private const int VK_MENU = 0x12; // Alt
    private const int VK_LWIN = 0x5B;
    private const int VK_RWIN = 0x5C;

    // ─── Win32 modifier constants ────────────────────────
    private const uint MOD_ALT = 0x0001;
    private const uint MOD_CONTROL = 0x0002;
    private const uint MOD_SHIFT = 0x0004;
    private const uint MOD_WIN = 0x0008;
    private const uint MOD_NOREPEAT = 0x4000;

    // ─── Instance fields ─────────────────────────────────
    private readonly Window _window;
    private HwndSource? _hwndSource;
    private readonly Dictionary<int, RegisteredHotkey> _registeredHotkeys = new();
    private int _nextId = 9000; // Start from high ID to avoid collisions
    private bool _disposed;

    /// <summary>
    /// Fired when a registered hotkey is triggered.
    /// Parameters: action name, selected text (nullable), screenshot base64 (nullable).
    /// </summary>
    public event Action<string, string?>? HotkeyTriggered;

    /// <summary>
    /// Fired when a hotkey registration fails (conflict).
    /// Parameters: action name, key combination description, error message.
    /// </summary>
    public event Action<string, string, string>? HotkeyRegistrationFailed;

    /// <summary>
    /// Optional hook to temporarily suppress clipboard monitor side effects
    /// while hotkey selected-text capture is running.
    /// </summary>
    public Action<bool>? ClipboardCaptureStateChanged;

    public HotkeyManager(Window window)
    {
        _window = window;
    }

    /// <summary>
    /// Initialize the WndProc hook. Must be called after Window is loaded (has HWND).
    /// </summary>
    public void Initialize()
    {
        var helper = new WindowInteropHelper(_window);
        _hwndSource = HwndSource.FromHwnd(helper.Handle);
        _hwndSource?.AddHook(WndProc);
        LocalLogger.Info("HotkeyManager initialized with WndProc hook.");
    }

    /// <summary>
    /// Register all hotkeys from configuration.
    /// </summary>
    public void RegisterFromSettings(HotkeySettings settings)
    {
        UnregisterAll();

        if (!settings.Enabled)
        {
            LocalLogger.Info("HotkeyManager: hotkeys disabled in settings, skipping registration.");
            return;
        }

        foreach (var binding in settings.Bindings)
        {
            if (string.IsNullOrWhiteSpace(binding.Action) || string.IsNullOrWhiteSpace(binding.Key))
                continue;

            try
            {
                var modifiers = ParseModifiers(binding.Modifiers);
                var vk = ParseKey(binding.Key);
                var id = _nextId++;
                var hwnd = new WindowInteropHelper(_window).Handle;

                if (RegisterHotKey(hwnd, id, modifiers | MOD_NOREPEAT, vk))
                {
                    _registeredHotkeys[id] = new RegisteredHotkey
                    {
                        Id = id,
                        Action = binding.Action,
                        Modifiers = binding.Modifiers,
                        Key = binding.Key
                    };
                    LocalLogger.Info($"HotkeyManager: registered {binding.Modifiers}+{binding.Key} → {binding.Action} (id={id})");
                }
                else
                {
                    var errorCode = Marshal.GetLastWin32Error();
                    var keyCombo = $"{binding.Modifiers}+{binding.Key}";
                    var errorMsg = errorCode == 1409
                        ? $"热键 {keyCombo} 与其他应用冲突，请更换快捷键。"
                        : $"注册热键 {keyCombo} 失败 (错误码: {errorCode})。";

                    LocalLogger.Warn($"HotkeyManager: failed to register {keyCombo} → {binding.Action}, Win32 error={errorCode}");
                    HotkeyRegistrationFailed?.Invoke(binding.Action, keyCombo, errorMsg);
                }
            }
            catch (Exception ex)
            {
                LocalLogger.Error($"HotkeyManager: error registering hotkey for action={binding.Action}", ex);
            }
        }
    }

    /// <summary>
    /// Unregister all hotkeys.
    /// </summary>
    public void UnregisterAll()
    {
        var hwnd = new WindowInteropHelper(_window).Handle;
        foreach (var kv in _registeredHotkeys)
        {
            UnregisterHotKey(hwnd, kv.Key);
        }
        _registeredHotkeys.Clear();
        LocalLogger.Info("HotkeyManager: all hotkeys unregistered.");
    }

    /// <summary>
    /// Get selected text from the active application by simulating Ctrl+C.
    /// Preserves and restores the original clipboard content.
    /// </summary>
    public async Task<string?> GetSelectedTextAsync()
    {
        try
        {
            ClipboardCaptureStateChanged?.Invoke(true);

            // Save original clipboard content
            System.Windows.IDataObject? originalClipboardData = null;
            string? originalClipboardText = null;
            uint clipboardSeqBefore = 0;

            _window.Dispatcher.Invoke(() =>
            {
                originalClipboardData = TryGetClipboardDataObjectSafe();
                originalClipboardText = TryReadClipboardTextSafe();
                clipboardSeqBefore = GetClipboardSequenceNumber();
                TryClearClipboardSafe();
            });

            // Important: global hotkey callbacks may arrive while user modifiers are still pressed.
            // If we send Ctrl+C too early, it can become Ctrl+Alt+C / Ctrl+Shift+C and fail to copy.
            await WaitForModifierKeysReleaseAsync();

            // Simulate Ctrl+C using SendInput
            SimulateCtrlC();

            // Poll clipboard for updated text (retry for slower apps / busy clipboard)
            string? selectedText = null;
            const int maxAttempts = 8;
            for (var attempt = 0; attempt < maxAttempts; attempt++)
            {
                await Task.Delay(attempt == 0 ? 120 : 80);

                var candidate = _window.Dispatcher.Invoke(() => TryReadClipboardTextSafe());
                if (string.IsNullOrWhiteSpace(candidate))
                {
                    continue;
                }

                var seqNow = _window.Dispatcher.Invoke(GetClipboardSequenceNumber);
                var clipboardChanged = seqNow != clipboardSeqBefore;
                var textChanged = !string.Equals(candidate, originalClipboardText, StringComparison.Ordinal);

                if (clipboardChanged || textChanged)
                {
                    selectedText = candidate;
                    break;
                }

                // Some apps may delay sequence update; if we already got non-empty text,
                // keep it as a best-effort fallback on the last attempt.
                if (attempt == maxAttempts - 1)
                {
                    selectedText = candidate;
                }
            }

            // Restore original clipboard content
            _window.Dispatcher.Invoke(() =>
            {
                TryRestoreClipboardDataSafe(originalClipboardData);
            });

            if (string.IsNullOrWhiteSpace(selectedText))
            {
                LocalLogger.Debug("HotkeyManager: selected text capture timeout or clipboard unchanged after Ctrl+C.");
            }

            return string.IsNullOrWhiteSpace(selectedText) ? null : selectedText;
        }
        catch (Exception ex)
        {
            LocalLogger.Error("HotkeyManager: GetSelectedTextAsync failed.", ex);
            return null;
        }
        finally
        {
            ClipboardCaptureStateChanged?.Invoke(false);
        }
    }

    private static System.Windows.IDataObject? TryGetClipboardDataObjectSafe(int retries = 4, int delayMs = 40)
    {
        for (var i = 0; i < retries; i++)
        {
            try
            {
                return System.Windows.Clipboard.GetDataObject();
            }
            catch (Exception ex)
            {
                if (i == retries - 1)
                {
                    LocalLogger.Debug($"HotkeyManager: GetDataObject failed after retries: {ex.Message}");
                }
                Thread.Sleep(delayMs);
            }
        }

        return null;
    }

    private static string? TryReadClipboardTextSafe(int retries = 4, int delayMs = 40)
    {
        for (var i = 0; i < retries; i++)
        {
            try
            {
                if (System.Windows.Clipboard.ContainsText())
                {
                    return System.Windows.Clipboard.GetText();
                }

                return null;
            }
            catch (Exception ex)
            {
                if (i == retries - 1)
                {
                    LocalLogger.Debug($"HotkeyManager: Read clipboard text failed after retries: {ex.Message}");
                }
                Thread.Sleep(delayMs);
            }
        }

        return null;
    }

    private static void TryRestoreClipboardDataSafe(System.Windows.IDataObject? originalClipboardData, int retries = 4, int delayMs = 40)
    {
        for (var i = 0; i < retries; i++)
        {
            try
            {
                if (originalClipboardData != null)
                {
                    System.Windows.Clipboard.SetDataObject(originalClipboardData, true);
                }
                else
                {
                    System.Windows.Clipboard.Clear();
                }

                return;
            }
            catch (Exception ex)
            {
                if (i == retries - 1)
                {
                    LocalLogger.Debug($"HotkeyManager: Restore clipboard failed after retries: {ex.Message}");
                }
                Thread.Sleep(delayMs);
            }
        }
    }

    private static void TryClearClipboardSafe(int retries = 4, int delayMs = 40)
    {
        for (var i = 0; i < retries; i++)
        {
            try
            {
                System.Windows.Clipboard.Clear();
                return;
            }
            catch (Exception ex)
            {
                if (i == retries - 1)
                {
                    LocalLogger.Debug($"HotkeyManager: Clear clipboard failed after retries: {ex.Message}");
                }
                Thread.Sleep(delayMs);
            }
        }
    }

    private static async Task WaitForModifierKeysReleaseAsync(int timeoutMs = 350)
    {
        var start = Environment.TickCount;
        while (Environment.TickCount - start < timeoutMs)
        {
            if (!IsModifierPressed(VK_SHIFT) &&
                !IsModifierPressed(VK_MENU) &&
                !IsModifierPressed(VK_LWIN) &&
                !IsModifierPressed(VK_RWIN))
            {
                return;
            }

            await Task.Delay(15);
        }
    }

    private static bool IsModifierPressed(int vKey)
    {
        return (GetAsyncKeyState(vKey) & 0x8000) != 0;
    }

    // ─── Private methods ─────────────────────────────────

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == WM_HOTKEY)
        {
            var id = wParam.ToInt32();
            if (_registeredHotkeys.TryGetValue(id, out var hotkey))
            {
                handled = true;
                LocalLogger.Info($"HotkeyManager: hotkey triggered action={hotkey.Action}");
                _ = Task.Run(() => HandleHotkeyAsync(hotkey.Action));
            }
        }
        return IntPtr.Zero;
    }

    private async Task HandleHotkeyAsync(string action)
    {
        try
        {
            string? selectedText = null;

            if (action is "translate" or "explain")
            {
                // For text-related actions, capture selected text from the foreground app
                selectedText = await GetSelectedTextAsync();
                if (string.IsNullOrWhiteSpace(selectedText))
                {
                    LocalLogger.Info($"HotkeyManager: no text selected for action={action}, triggering with null.");
                }
            }

            _window.Dispatcher.Invoke(() =>
            {
                HotkeyTriggered?.Invoke(action, selectedText);
            });
        }
        catch (Exception ex)
        {
            LocalLogger.Error($"HotkeyManager: HandleHotkeyAsync error for action={action}", ex);
        }
    }

    private static void SimulateCtrlC()
    {
        var inputs = new INPUT[4];

        // Key down Ctrl
        inputs[0] = new INPUT
        {
            type = INPUT_KEYBOARD,
            union = new INPUTUNION
            {
                ki = new KEYBDINPUT { wVk = VK_CONTROL, dwExtraInfo = GetMessageExtraInfo() }
            }
        };

        // Key down C
        inputs[1] = new INPUT
        {
            type = INPUT_KEYBOARD,
            union = new INPUTUNION
            {
                ki = new KEYBDINPUT { wVk = VK_C, dwExtraInfo = GetMessageExtraInfo() }
            }
        };

        // Key up C
        inputs[2] = new INPUT
        {
            type = INPUT_KEYBOARD,
            union = new INPUTUNION
            {
                ki = new KEYBDINPUT { wVk = VK_C, dwFlags = KEYEVENTF_KEYUP, dwExtraInfo = GetMessageExtraInfo() }
            }
        };

        // Key up Ctrl
        inputs[3] = new INPUT
        {
            type = INPUT_KEYBOARD,
            union = new INPUTUNION
            {
                ki = new KEYBDINPUT { wVk = VK_CONTROL, dwFlags = KEYEVENTF_KEYUP, dwExtraInfo = GetMessageExtraInfo() }
            }
        };

        SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<INPUT>());
    }

    /// <summary>
    /// Parse modifier string like "Ctrl+Shift" into Win32 modifier flags.
    /// </summary>
    private static uint ParseModifiers(string modifiers)
    {
        uint result = 0;
        if (string.IsNullOrWhiteSpace(modifiers)) return result;

        var parts = modifiers.Split('+', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        foreach (var part in parts)
        {
            switch (part.ToLowerInvariant())
            {
                case "ctrl":
                case "control":
                    result |= MOD_CONTROL;
                    break;
                case "shift":
                    result |= MOD_SHIFT;
                    break;
                case "alt":
                    result |= MOD_ALT;
                    break;
                case "win":
                case "windows":
                    result |= MOD_WIN;
                    break;
            }
        }
        return result;
    }

    /// <summary>
    /// Parse key name string to virtual key code.
    /// </summary>
    private static uint ParseKey(string keyName)
    {
        if (string.IsNullOrWhiteSpace(keyName))
            throw new ArgumentException("Key name cannot be empty.");

        var trimmed = keyName.Trim();

        // Try parsing as System.Windows.Input.Key enum
        if (Enum.TryParse<Key>(trimmed, ignoreCase: true, out var wpfKey))
        {
            return (uint)KeyInterop.VirtualKeyFromKey(wpfKey);
        }

        // Handle special cases
        return trimmed.ToUpperInvariant() switch
        {
            "SPACE" or "SPACEBAR" => 0x20,
            "ENTER" or "RETURN" => 0x0D,
            "ESC" or "ESCAPE" => 0x1B,
            "TAB" => 0x09,
            "BACKSPACE" or "BACK" => 0x08,
            "DELETE" or "DEL" => 0x2E,
            "INSERT" or "INS" => 0x2D,
            "HOME" => 0x24,
            "END" => 0x23,
            "PAGEUP" or "PGUP" => 0x21,
            "PAGEDOWN" or "PGDN" => 0x22,
            "UP" => 0x26,
            "DOWN" => 0x28,
            "LEFT" => 0x25,
            "RIGHT" => 0x27,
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
            _ when trimmed.Length == 1 && char.IsLetterOrDigit(trimmed[0]) =>
                (uint)char.ToUpperInvariant(trimmed[0]),
            _ => throw new ArgumentException($"Unknown key: {trimmed}")
        };
    }

    // ─── IDisposable ─────────────────────────────────────

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;

        try
        {
            UnregisterAll();
            _hwndSource?.RemoveHook(WndProc);
        }
        catch (Exception ex)
        {
            LocalLogger.Error("HotkeyManager: Dispose error.", ex);
        }
    }

    // ─── Inner types ─────────────────────────────────────

    private class RegisteredHotkey
    {
        public int Id { get; set; }
        public string Action { get; set; } = "";
        public string Modifiers { get; set; } = "";
        public string Key { get; set; } = "";
    }
}
