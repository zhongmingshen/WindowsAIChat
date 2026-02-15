using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using WinForms = System.Windows.Forms;

namespace AIChat.App.AppBar;

/// <summary>
/// Manages AppBar registration with Windows shell to dock the sidebar to the right edge of the screen.
/// Uses SHAppBarMessage Win32 API to reserve screen space (other windows auto-avoid).
/// </summary>
public class AppBarManager : IDisposable
{
    #region Win32 Interop

    [StructLayout(LayoutKind.Sequential)]
    private struct APPBARDATA
    {
        public int cbSize;
        public IntPtr hWnd;
        public uint uCallbackMessage;
        public uint uEdge;
        public RECT rc;
        public int lParam;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("shell32.dll", CallingConvention = CallingConvention.StdCall)]
    private static extern uint SHAppBarMessage(uint dwMessage, ref APPBARDATA pData);

    [DllImport("user32.dll")]
    private static extern bool MoveWindow(IntPtr hWnd, int x, int y, int width, int height, bool repaint);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    private static extern uint RegisterWindowMessage(string lpString);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);

    [StructLayout(LayoutKind.Sequential)]
    private struct MONITORINFO
    {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
    }

    [DllImport("user32.dll")]
    private static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);

    private const uint MONITOR_DEFAULTTOPRIMARY = 1;

    private const uint ABM_NEW = 0x00;
    private const uint ABM_REMOVE = 0x01;
    private const uint ABM_QUERYPOS = 0x02;
    private const uint ABM_SETPOS = 0x03;
    private const uint ABM_ACTIVATE = 0x06;
    private const uint ABM_WINDOWPOSCHANGED = 0x09;

    private const uint ABE_RIGHT = 2;

    private const int ABN_STATECHANGE = 0x00;
    private const int ABN_POSCHANGED = 0x01;
    private const int ABN_FULLSCREENAPP = 0x02;
    private const int ABN_WINDOWARRANGE = 0x03;

    private const int SM_CXSCREEN = 0;
    private const int SM_CYSCREEN = 1;

    #endregion

    private readonly Window _window;
    private IntPtr _hwnd;
    private bool _isRegistered;
    private uint _callbackMessageId;
    private int _appBarWidth;
    private int _targetMonitorIndex = -1; // -1 = primary
    private HwndSource? _hwndSource;
    private bool _isSettingPosition;

    public bool IsRegistered => _isRegistered;

    public AppBarManager(Window window)
    {
        _window = window;
    }

    /// <summary>
    /// Register window as an AppBar docked to the right edge of the screen.
    /// </summary>
    public void Register(int width) => Register(width, -1);

    /// <summary>
    /// Register window as an AppBar docked to the right edge of the specified monitor.
    /// </summary>
    /// <param name="width">Width in WPF units</param>
    /// <param name="monitorIndex">Monitor index (0-based). -1 for primary monitor.</param>
    public void Register(int width, int monitorIndex)
    {
        if (_isRegistered) return;

        _appBarWidth = width;
        _targetMonitorIndex = monitorIndex;
        _hwnd = new WindowInteropHelper(_window).Handle;

        // Register for callback messages
        _callbackMessageId = RegisterCallbackMessage();

        var abd = NewAppBarData();
        abd.uCallbackMessage = _callbackMessageId;

        uint result = SHAppBarMessage(ABM_NEW, ref abd);
        if (result == 0)
        {
            // ABM_NEW failed, but we can still try again
            System.Diagnostics.Debug.WriteLine("AppBar registration returned 0, may already be registered.");
        }

        _isRegistered = true;

        // Hook WndProc for callback messages
        _hwndSource = HwndSource.FromHwnd(_hwnd);
        _hwndSource?.AddHook(WndProc);

        // Set position
        SetAppBarPosition();
    }

    /// <summary>
    /// Unregister the AppBar and release reserved screen space.
    /// </summary>
    public void Unregister()
    {
        if (!_isRegistered) return;

        _hwndSource?.RemoveHook(WndProc);

        var abd = NewAppBarData();
        SHAppBarMessage(ABM_REMOVE, ref abd);

        _isRegistered = false;
    }

    /// <summary>
    /// Update AppBar width and reposition.
    /// </summary>
    public void UpdateWidth(int width)
    {
        _appBarWidth = width;
        if (_isRegistered)
        {
            SetAppBarPosition();
        }
    }

    private void SetAppBarPosition()
    {
        if (!_isRegistered) return;
        if (_isSettingPosition) return;

        _isSettingPosition = true;
        try
        {
            var abd = NewAppBarData();
            abd.uEdge = ABE_RIGHT;

            // Get screen dimensions in physical pixels
            var source = PresentationSource.FromVisual(_window);
            double dpiScaleX = source?.CompositionTarget?.TransformToDevice.M11 ?? 1.0;
            double dpiScaleY = source?.CompositionTarget?.TransformToDevice.M22 ?? 1.0;

            // Get the target monitor's bounds
            var monitorBounds = GetTargetMonitorBounds();
            int monLeft = monitorBounds.Left;
            int monTop = monitorBounds.Top;
            int monRight = monitorBounds.Right;
            int monBottom = monitorBounds.Bottom;

            int physicalWidth = (int)(_appBarWidth * dpiScaleX);

            abd.rc.Left = monRight - physicalWidth;
            abd.rc.Top = monTop;
            abd.rc.Right = monRight;
            abd.rc.Bottom = monBottom;

            // Query position (system adjusts for other AppBars)
            SHAppBarMessage(ABM_QUERYPOS, ref abd);

            // Set final position
            abd.uEdge = ABE_RIGHT;
            abd.rc.Left = abd.rc.Right - physicalWidth;
            SHAppBarMessage(ABM_SETPOS, ref abd);

            // Move the WPF window to the final rect (convert back to WPF units)
            double wpfLeft = abd.rc.Left / dpiScaleX;
            double wpfTop = abd.rc.Top / dpiScaleY;
            double wpfWidth = (abd.rc.Right - abd.rc.Left) / dpiScaleX;
            double wpfHeight = (abd.rc.Bottom - abd.rc.Top) / dpiScaleY;

            _window.Left = wpfLeft;
            _window.Top = wpfTop;
            _window.Width = wpfWidth;
            _window.Height = wpfHeight;
        }
        finally
        {
            _isSettingPosition = false;
        }
    }

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == (int)_callbackMessageId)
        {
            switch (wParam.ToInt32())
            {
                case ABN_POSCHANGED:
                    // Another AppBar or taskbar changed position, recalculate
                    SetAppBarPosition();
                    handled = true;
                    break;

                case ABN_FULLSCREENAPP:
                    // Full-screen app entered/exited
                    bool isFullScreen = lParam.ToInt32() != 0;
                    _window.Topmost = !isFullScreen;
                    handled = true;
                    break;
            }
        }

        if (msg == 0x0006) // WM_ACTIVATE
        {
            var abd = NewAppBarData();
            SHAppBarMessage(ABM_ACTIVATE, ref abd);
        }

        if (msg == 0x0047) // WM_WINDOWPOSCHANGED
        {
            if (_isRegistered && !_isSettingPosition)
            {
                var abd = NewAppBarData();
                SHAppBarMessage(ABM_WINDOWPOSCHANGED, ref abd);
            }
        }

        return IntPtr.Zero;
    }

    private APPBARDATA NewAppBarData()
    {
        return new APPBARDATA
        {
            cbSize = Marshal.SizeOf(typeof(APPBARDATA)),
            hWnd = _hwnd
        };
    }

    private uint RegisterCallbackMessage()
    {
        // Use RegisterWindowMessage to get a system-wide unique message ID.
        // This avoids conflicts with other WM_USER-based messages.
        string msgName = "AIChat_AppBarCallback_" + _hwnd.ToString();
        uint msgId = RegisterWindowMessage(msgName);
        if (msgId == 0)
        {
            // Fallback to WM_USER + 100 if RegisterWindowMessage fails
            System.Diagnostics.Debug.WriteLine("RegisterWindowMessage failed, falling back to WM_USER+100");
            return 0x0400 + 100;
        }
        return msgId;
    }

    /// <summary>
    /// Get the pixel bounds of the target monitor.
    /// Returns full monitor bounds (NOT working area), otherwise AppBar callbacks
    /// can repeatedly shrink work area and push the bar left on each reposition.
    /// </summary>
    private RECT GetTargetMonitorBounds()
    {
        var screens = WinForms.Screen.AllScreens;

        WinForms.Screen targetScreen;
        if (_targetMonitorIndex >= 0 && _targetMonitorIndex < screens.Length)
        {
            targetScreen = screens[_targetMonitorIndex];
        }
        else
        {
            // Default: use the monitor the window is currently on, or primary
            if (_hwnd != IntPtr.Zero)
            {
                var hMonitor = MonitorFromWindow(_hwnd, MONITOR_DEFAULTTOPRIMARY);
                var mi = new MONITORINFO { cbSize = Marshal.SizeOf(typeof(MONITORINFO)) };
                if (GetMonitorInfo(hMonitor, ref mi))
                {
                    return mi.rcMonitor;
                }
            }
            targetScreen = WinForms.Screen.PrimaryScreen!;
        }

        var wa = targetScreen.Bounds;
        return new RECT
        {
            Left = wa.Left,
            Top = wa.Top,
            Right = wa.Right,
            Bottom = wa.Bottom
        };
    }

    /// <summary>
    /// Move AppBar to a different monitor.
    /// </summary>
    public void MoveToMonitor(int monitorIndex)
    {
        _targetMonitorIndex = monitorIndex;
        if (_isRegistered)
        {
            SetAppBarPosition();
        }
    }

    public void Dispose()
    {
        Unregister();
    }
}
