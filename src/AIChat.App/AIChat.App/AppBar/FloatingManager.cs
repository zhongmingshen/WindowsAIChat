using System.Windows;

namespace AIChat.App.AppBar;

/// <summary>
/// Manages floating (topmost) mode — window stays on top without reserving screen space.
/// </summary>
public class FloatingManager
{
    private readonly Window _window;
    private int _width;

    public FloatingManager(Window window)
    {
        _window = window;
    }

    /// <summary>
    /// Position the window at the right edge of the primary screen, floating on top.
    /// </summary>
    public void Activate(int width)
    {
        _width = width;

        var screenWidth = SystemParameters.PrimaryScreenWidth;
        var screenHeight = SystemParameters.WorkArea.Height;
        var workAreaTop = SystemParameters.WorkArea.Top;

        _window.Left = screenWidth - width;
        _window.Top = workAreaTop;
        _window.Width = width;
        _window.Height = screenHeight;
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
        var screenWidth = SystemParameters.PrimaryScreenWidth;
        _window.Left = screenWidth - width;
        _window.Width = width;
    }
}
