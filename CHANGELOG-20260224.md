# 本次更改摘要

### 新增功能：右下角悬浮气泡球

- 新增 `BubbleWindow.xaml` / `BubbleWindow.xaml.cs`：右下角悬浮圆形气泡窗口
  - 56px 圆形无边框设计，蓝色渐变背景 + 呼吸灯动画
  - 支持鼠标拖拽移动，位置自动持久化
  - 支持自定义图标（PNG/ICO/JPG/GIF 动图）
  - 单击切换主窗口显示/隐藏
  - 右键菜单：显示主窗口、AI 一键清理垃圾文件、AI 一键清理内存、隐藏气泡

- 新增 `SystemCleanupService.cs`：系统清理辅助服务（保留备用）

- 修改 `AppSettings.cs`：新增 `BubbleSettings` 配置模型
  - 支持启用/禁用、位置记忆、大小、图标路径、透明度、动画开关

- 修改 `MainWindow.xaml.cs`：集成气泡窗口生命周期
  - 启动时初始化气泡窗口
  - 关闭时销毁气泡窗口
  - 托盘右键菜单新增"显示/隐藏气泡球"选项
  - AI 清理功能：通过 ChatOrchestrator 向 AI 发送清理提示词
    - 垃圾文件：AI 使用 file_delete 移入回收站，关键文件弹窗确认，清理完提示清空回收站
    - 内存清理：AI 使用 PowerShell 释放工作集内存并汇报清理前后对比
