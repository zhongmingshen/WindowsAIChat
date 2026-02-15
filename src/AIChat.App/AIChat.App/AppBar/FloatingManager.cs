using System.Windows;
using WinForms = System.Windows.Forms;

namespace AIChat.App.AppBar;

/// <summary>
/// Manages floating (topmost) mode — window stays on top without reserving screen space.
/// </summary>
public class FloatingManager
{
    private readonly Window _window;
    private int _width;
    private int _targetMonitorIndex = -1; // -1 = primary

    public FloatingManager(Window window)
    {
        _window = window;
    }

    /// <summary>
    /// Position the window at the right edge of the primary screen, floating on top.
    /// </summary>
    public void Activate(int width) => Activate(width, -1);

    /// <summary>
    /// Position the window at the right edge of the specified monitor, floating on top.
    /// </summary>
    /// <param name="width">Width in WPF units</param>
    /// <param name="monitorIndex">Monitor index (0-based). -1 for primary.</param>
    public void Activate(int width, int monitorIndex)
    {
        _width = width;
        _targetMonitorIndex = monitorIndex;

        var screen = GetTargetScreen();
        var workArea = screen.WorkingArea;

        // Convert from physical pixels to WPF units
        var source = System.Windows.PresentationSource.FromVisual(_window);
        double dpiScaleX = source?.CompositionTarget?.TransformToDevice.M11 ?? 1.0;
        double dpiScaleY = source?.CompositionTarget?.TransformToDevice.M22 ?? 1.0;

        double wpfLeft = (workArea.Right - (width * dpiScaleX)) / dpiScaleX;
        double wpfTop = workArea.Top / dpiScaleY;
        double wpfWidth = width;
        double wpfHeight = workArea.Height / dpiScaleY;

        _window.Left = wpfLeft;
        _window.Top = wpfTop;
        _window.Width = wpfWidth;
        _window.Height = wpfHeight;
        _window.Topmost = true;
    }

    /// <summary>
    /// Deactivate floating mode.
    /// </summary>
    public void Deactivate()
    {
        _window.Topmost = false;
    }

    public void UpdateWidth(int width)
    {
        _width = width;
        var screen = GetTargetScreen();
        var workArea = screen.WorkingArea;

        var source = System.Windows.PresentationSource.FromVisual(_window);
        double dpiScaleX = source?.CompositionTarget?.TransformToDevice.M11 ?? 1.0;

        double wpfLeft = (workArea.Right - (width * dpiScaleX)) / dpiScaleX;
        _window.Left = wpfLeft;
        _window.Width = width;
    }

    /// <summary>
    /// Move floating window to a different monitor.
    /// </summary>
    public void MoveToMonitor(int monitorIndex)
    {
        _targetMonitorIndex = monitorIndex;
        Activate(_width, monitorIndex);
    }

    private WinForms.Screen GetTargetScreen()
    {
        var screens = WinForms.Screen.AllScreens;
        if (_targetMonitorIndex >= 0 && _targetMonitorIndex < screens.Length)
        {
            return screens[_targetMonitorIndex];
        }
        return WinForms.Screen.PrimaryScreen!;
    }
}
