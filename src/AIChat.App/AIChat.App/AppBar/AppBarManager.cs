using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;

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

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterWindowMessage(string lpString);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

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
    private HwndSource? _hwndSource;

    public bool IsRegistered => _isRegistered;

    public AppBarManager(Window window)
    {
        _window = window;
    }

    /// <summary>
    /// Register window as an AppBar docked to the right edge of the screen.
    /// </summary>
    public void Register(int width)
    {
        if (_isRegistered) return;

        _appBarWidth = width;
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
        var abd = NewAppBarData();
        abd.uEdge = ABE_RIGHT;

        // Get screen dimensions in physical pixels
        var source = PresentationSource.FromVisual(_window);
        double dpiScaleX = source?.CompositionTarget?.TransformToDevice.M11 ?? 1.0;
        double dpiScaleY = source?.CompositionTarget?.TransformToDevice.M22 ?? 1.0;

        int screenWidth = GetSystemMetrics(SM_CXSCREEN);
        int screenHeight = GetSystemMetrics(SM_CYSCREEN);

        int physicalWidth = (int)(_appBarWidth * dpiScaleX);

        abd.rc.Left = screenWidth - physicalWidth;
        abd.rc.Top = 0;
        abd.rc.Right = screenWidth;
        abd.rc.Bottom = screenHeight;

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
            var abd = NewAppBarData();
            SHAppBarMessage(ABM_WINDOWPOSCHANGED, ref abd);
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
        // Use a unique message name for our AppBar
        string msgName = "AIChat_AppBarMessage_" + _hwnd.ToString();
        // RegisterWindowMessage is actually in user32 and returns uint
        // We use a simpler approach: WM_USER + custom offset
        return 0x0400 + 100; // WM_USER + 100
    }

    public void Dispose()
    {
        Unregister();
    }
}
