using System;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using Forms = System.Windows.Forms;

namespace AIChat.App;

public partial class WorkflowMiniControlWindow : Window
{
    public event Action? StopRequested;

    public WorkflowMiniControlWindow()
    {
        InitializeComponent();
    }

    public void UpdateState(bool recording, bool playing)
    {
        if (recording)
        {
            StopButton.Content = "停止";
            StopButton.ToolTip = "停止录制并返回 AIChat 命名保存";
        }
        else if (playing)
        {
            StopButton.Content = "停止";
            StopButton.ToolTip = "停止回放并返回 AIChat";
        }
        else
        {
            StopButton.Content = "停止";
            StopButton.ToolTip = "返回 AIChat";
        }
    }

    public void Reposition()
    {
        var cursor = Forms.Cursor.Position;
        var screen = Forms.Screen.FromPoint(cursor) ?? Forms.Screen.PrimaryScreen ?? Forms.Screen.AllScreens.FirstOrDefault();
        if (screen == null)
        {
            Left = 16;
            Top = 16;
            return;
        }

        var wa = screen.WorkingArea;
        var dpi = VisualTreeHelper.GetDpi(this);
        var dipLeft = (wa.Right / dpi.DpiScaleX) - Width - 16;
        var dipTop = (wa.Bottom / dpi.DpiScaleY) - Height - 16;
        var minLeft = wa.Left / dpi.DpiScaleX;
        var minTop = wa.Top / dpi.DpiScaleY;

        Left = Math.Max(minLeft, dipLeft);
        Top = Math.Max(minTop, dipTop);

        if (WindowState == WindowState.Minimized)
        {
            WindowState = WindowState.Normal;
        }
    }

    private void Window_Loaded(object sender, RoutedEventArgs e)
    {
        Topmost = true;
        Reposition();
    }

    private void Window_SourceInitialized(object? sender, EventArgs e)
    {
        Reposition();

        var hwnd = new WindowInteropHelper(this).Handle;
        const int GWL_EXSTYLE = -20;
        const int WS_EX_TOOLWINDOW = 0x00000080;

        var exStyle = GetWindowLong(hwnd, GWL_EXSTYLE);
        SetWindowLong(hwnd, GWL_EXSTYLE, exStyle | WS_EX_TOOLWINDOW);
    }

    protected override void OnStateChanged(EventArgs e)
    {
        base.OnStateChanged(e);
        if (WindowState == WindowState.Minimized)
        {
            WindowState = WindowState.Normal;
            Reposition();
        }
    }

    private void StopButton_Click(object sender, RoutedEventArgs e)
    {
        StopRequested?.Invoke();
    }

    [System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)]
    private static extern int GetWindowLong(IntPtr hWnd, int nIndex);

    [System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)]
    private static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
}
