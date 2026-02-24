using System;
using System.IO;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using AIChat.App.Models;
using AIChat.App.Services;
using Forms = System.Windows.Forms;

namespace AIChat.App;

/// <summary>
/// 右下角悬浮气泡球窗口 — 支持拖拽、自定义图标/SVG/GIF、右键菜单（AI 清理功能）。
/// </summary>
public partial class BubbleWindow : Window
{
    private BubbleSettings _settings;
    private bool _isDragging;
    private bool _dragMoved;

    /// <summary>单击气泡时触发，用于切换主窗口显示/隐藏。</summary>
    public event Action? BubbleClicked;

    /// <summary>请求显示主窗口。</summary>
    public event Action? ShowMainRequested;

    /// <summary>请求隐藏气泡。</summary>
    public event Action? HideBubbleRequested;

    /// <summary>位置变化时触发，用于持久化坐标。</summary>
    public event Action<double, double>? PositionChanged;

    /// <summary>请求通过 AI 一键清理垃圾文件。</summary>
    public event Action? CleanTrashRequested;

    /// <summary>请求通过 AI 一键清理内存。</summary>
    public event Action? CleanMemoryRequested;

    public BubbleWindow(BubbleSettings settings)
    {
        InitializeComponent();
        _settings = settings;
        ApplySettings(settings);
    }

    /// <summary>
    /// 应用配置到气泡窗口。
    /// </summary>
    public void ApplySettings(BubbleSettings settings)
    {
        _settings = settings;

        // 尺寸
        var size = Math.Max(40, Math.Min(120, settings.Size));
        RootGrid.Width = size;
        RootGrid.Height = size;
        BubbleBorder.Width = size;
        BubbleBorder.Height = size;
        BubbleBorder.CornerRadius = new CornerRadius(size / 2.0);

        // 透明度
        Opacity = Math.Max(0.3, Math.Min(1.0, settings.Opacity));

        // 自定义图标
        LoadIcon(settings.IconPath);

        // 位置
        if (settings.X >= 0 && settings.Y >= 0)
        {
            Left = settings.X;
            Top = settings.Y;
        }
        else
        {
            PositionToDefaultCorner();
        }

        // 呼吸灯动画
        if (settings.EnableAnimation)
        {
            StartBreathingAnimation();
        }
        else
        {
            StopBreathingAnimation();
        }
    }

    /// <summary>
    /// 将气泡定位到屏幕右下角默认位置。
    /// </summary>
    private void PositionToDefaultCorner()
    {
        var screen = Forms.Screen.PrimaryScreen;
        if (screen == null) return;

        var workArea = screen.WorkingArea;

        // 获取 DPI 缩放
        var source = PresentationSource.FromVisual(this);
        double dpiX = source?.CompositionTarget?.TransformToDevice.M11 ?? 1.0;
        double dpiY = source?.CompositionTarget?.TransformToDevice.M22 ?? 1.0;

        var size = _settings.Size;
        Left = (workArea.Right - (size + 30) * dpiX) / dpiX;
        Top = (workArea.Bottom - (size + 80) * dpiY) / dpiY;
    }

    /// <summary>
    /// 加载自定义图标（支持 .png/.ico/.jpg/.gif）。
    /// </summary>
    private void LoadIcon(string iconPath)
    {
        // 重置为默认
        DefaultIcon.Visibility = Visibility.Visible;
        CustomIcon.Visibility = Visibility.Collapsed;
        GifIcon.Visibility = Visibility.Collapsed;

        if (string.IsNullOrWhiteSpace(iconPath) || !File.Exists(iconPath))
            return;

        var ext = Path.GetExtension(iconPath).ToLowerInvariant();

        try
        {
            if (ext == ".gif")
            {
                // GIF 动图使用 MediaElement
                GifIcon.Source = new Uri(iconPath, UriKind.Absolute);
                GifIcon.Visibility = Visibility.Visible;
                DefaultIcon.Visibility = Visibility.Collapsed;
            }
            else if (ext is ".png" or ".jpg" or ".jpeg" or ".ico" or ".bmp")
            {
                // 静态图使用 Image
                var bitmap = new BitmapImage();
                bitmap.BeginInit();
                bitmap.UriSource = new Uri(iconPath, UriKind.Absolute);
                bitmap.CacheOption = BitmapCacheOption.OnLoad;
                bitmap.EndInit();
                bitmap.Freeze();

                CustomIcon.Source = bitmap;
                CustomIcon.Visibility = Visibility.Visible;
                DefaultIcon.Visibility = Visibility.Collapsed;
            }
            else if (ext == ".svg")
            {
                // SVG 暂不直接支持，显示默认图标并记录日志
                LocalLogger.Warn($"BubbleWindow: SVG 格式暂不支持直接渲染，使用默认图标: {iconPath}");
            }
        }
        catch (Exception ex)
        {
            LocalLogger.Error($"BubbleWindow: 图标加载失败: {iconPath}", ex);
        }
    }

    // ─── 动画 ────────────────────────

    private Storyboard? _breathingStoryboard;

    private void StartBreathingAnimation()
    {
        try
        {
            _breathingStoryboard = (Storyboard)FindResource("BreathingAnimation");
            _breathingStoryboard?.Begin();
        }
        catch
        {
            // 资源未加载时忽略
        }
    }

    private void StopBreathingAnimation()
    {
        _breathingStoryboard?.Stop();
    }

    // ─── 拖拽交互 ────────────────────────

    private void Bubble_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        _isDragging = true;
        _dragMoved = false;
        DragMove();
    }

    private void Bubble_MouseLeftButtonUp(object sender, MouseButtonEventArgs e)
    {
        if (_isDragging && _dragMoved)
        {
            // 拖拽结束，保存位置
            PositionChanged?.Invoke(Left, Top);
        }
        else if (!_dragMoved)
        {
            // 单击 — 切换主窗口
            BubbleClicked?.Invoke();
        }

        _isDragging = false;
        _dragMoved = false;
    }

    protected override void OnLocationChanged(EventArgs e)
    {
        base.OnLocationChanged(e);
        if (_isDragging)
        {
            _dragMoved = true;
        }
    }

    // ─── 右键菜单 ────────────────────────

    private void Bubble_MouseRightButtonUp(object sender, MouseButtonEventArgs e)
    {
        var menu = new Forms.ContextMenuStrip();

        menu.Items.Add("📂 显示主窗口", null, (_, _) =>
            Dispatcher.Invoke(() => ShowMainRequested?.Invoke()));

        menu.Items.Add(new Forms.ToolStripSeparator());

        menu.Items.Add("✨ AI 一键清理垃圾文件", null, (_, _) =>
            Dispatcher.Invoke(() => CleanTrashRequested?.Invoke()));

        menu.Items.Add("🧹 AI 一键清理内存", null, (_, _) =>
            Dispatcher.Invoke(() => CleanMemoryRequested?.Invoke()));

        menu.Items.Add(new Forms.ToolStripSeparator());

        menu.Items.Add("❌ 隐藏气泡", null, (_, _) =>
            Dispatcher.Invoke(() => HideBubbleRequested?.Invoke()));

        // 获取鼠标屏幕坐标并显示菜单
        var point = PointToScreen(e.GetPosition(this));
        menu.Show((int)point.X, (int)point.Y);
        e.Handled = true;
    }
}
