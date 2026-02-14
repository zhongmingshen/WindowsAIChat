import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { spawn } from "child_process";
import { readFile } from "fs/promises";
import path from "path";

function log(level: "INFO" | "WARN" | "ERROR", message: string) {
  console.error(
    `[${new Date().toISOString()}] [${level}] [mcp-window-manager] ${message}`,
  );
}

process.on("uncaughtException", (err) => {
  log("ERROR", `uncaughtException: ${err.stack || err.message}`);
});

process.on("unhandledRejection", (reason) => {
  log("ERROR", `unhandledRejection: ${String(reason)}`);
});

const server = new McpServer({
  name: "mcp-window-manager",
  version: "1.0.0",
});

const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_VISION_TIMEOUT = 90_000;
const MAX_OUTPUT = 100_000;

// ─── Helper: execute PowerShell ────────────────────────────────

interface PsResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
}

function executePowerShell(
  command: string,
  timeout: number = DEFAULT_TIMEOUT,
): Promise<PsResult> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      {
        windowsHide: true,
        env: { ...process.env },
      },
    );

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill("SIGTERM");
      setTimeout(() => {
        if (!proc.killed) proc.kill("SIGKILL");
      }, 2000);
    }, timeout);

    proc.stdout.on("data", (data: Buffer) => {
      stdout += data.toString();
      if (stdout.length > MAX_OUTPUT) {
        stdout = stdout.slice(0, MAX_OUTPUT);
        proc.kill("SIGTERM");
      }
    });

    proc.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
      if (stderr.length > MAX_OUTPUT) {
        stderr = stderr.slice(0, MAX_OUTPUT);
      }
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    proc.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        exitCode: code ?? -1,
        timedOut,
      });
    });
  });
}

function truncate(s: string): string {
  if (s.length > MAX_OUTPUT) {
    return s.slice(0, MAX_OUTPUT) + "\n... (output truncated)";
  }
  return s;
}

/**
 * Escape a string for safe embedding inside a PowerShell single-quoted here-string.
 * Single quotes inside the value are doubled.
 */
function psEscape(s: string): string {
  return s.replace(/'/g, "''");
}

function mimeTypeFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".bmp":
      return "image/bmp";
    case ".gif":
      return "image/gif";
    default:
      throw new Error(
        `Unsupported image format: ${ext || "<none>"}. Use png/jpg/jpeg/webp/bmp/gif`,
      );
  }
}

// ─── 1. window_list ────────────────────────────────────────────

server.tool(
  "window_list",
  "List all visible windows with PID, process name, and window title.",
  {},
  async () => {
    log("INFO", "window_list");
    try {
      const cmd = `Get-Process | Where-Object {$_.MainWindowTitle -ne ''} | Select-Object Id, ProcessName, MainWindowTitle | Format-Table -AutoSize | Out-String -Width 200`;
      const result = await executePowerShell(cmd);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to list windows"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [
          {
            type: "text" as const,
            text: truncate(result.stdout || "No visible windows found."),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `window_list failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 2. window_focus ───────────────────────────────────────────

server.tool(
  "window_focus",
  "Activate/focus a specific window by its PID. Brings the window to the foreground.",
  {
    pid: z.number().describe("Process ID of the window to focus"),
  },
  async ({ pid }) => {
    log("INFO", `window_focus pid=${pid}`);
    try {
      const cmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinFocus {
  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")]
  public static extern bool IsIconic(IntPtr hWnd);
}
"@
$proc = Get-Process -Id ${pid} -ErrorAction Stop
if ($proc.MainWindowHandle -eq [IntPtr]::Zero) {
  Write-Error "Process ${pid} has no visible window"
  exit 1
}
# Restore if minimized
if ([WinFocus]::IsIconic($proc.MainWindowHandle)) {
  [WinFocus]::ShowWindow($proc.MainWindowHandle, 9) | Out-Null
}
$result = [WinFocus]::SetForegroundWindow($proc.MainWindowHandle)
Write-Output "Focused window: $($proc.ProcessName) (PID: ${pid}) - Title: $($proc.MainWindowTitle) - Success: $result"
`;
      const result = await executePowerShell(cmd);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to focus window"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `window_focus failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 3. window_topmost ─────────────────────────────────────────

server.tool(
  "window_topmost",
  "Set a window to always-on-top (topmost) or remove the topmost flag.",
  {
    pid: z.number().describe("Process ID of the target window"),
    topmost: z.boolean().describe("true = set topmost, false = remove topmost"),
  },
  async ({ pid, topmost }) => {
    log("INFO", `window_topmost pid=${pid} topmost=${topmost}`);
    try {
      const topmostFlag = topmost ? "$true" : "$false";
      const cmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinTopmost {
  [DllImport("user32.dll")]
  public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
  public static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);
  public const uint SWP_NOMOVE = 0x0002;
  public const uint SWP_NOSIZE = 0x0001;
}
"@
$proc = Get-Process -Id ${pid} -ErrorAction Stop
if ($proc.MainWindowHandle -eq [IntPtr]::Zero) {
  Write-Error "Process ${pid} has no visible window"
  exit 1
}
$flag = if (${topmostFlag}) { [WinTopmost]::HWND_TOPMOST } else { [WinTopmost]::HWND_NOTOPMOST }
$result = [WinTopmost]::SetWindowPos($proc.MainWindowHandle, $flag, 0, 0, 0, 0, [WinTopmost]::SWP_NOMOVE -bor [WinTopmost]::SWP_NOSIZE)
$state = if (${topmostFlag}) { "topmost" } else { "normal" }
Write-Output "Set window '$($proc.ProcessName) - $($proc.MainWindowTitle)' (PID: ${pid}) to $state - Success: $result"
`;
      const result = await executePowerShell(cmd);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to set topmost"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `window_topmost failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 4. window_layout ──────────────────────────────────────────

server.tool(
  "window_layout",
  "Move/resize a window to a predefined screen layout position (split-screen, maximize, minimize, center, etc.).",
  {
    pid: z.number().describe("Process ID of the target window"),
    layout: z
      .enum([
        "left-half",
        "right-half",
        "top-half",
        "bottom-half",
        "top-left",
        "top-right",
        "bottom-left",
        "bottom-right",
        "center",
        "maximize",
        "minimize",
      ])
      .describe("Target layout position for the window"),
  },
  async ({ pid, layout }) => {
    log("INFO", `window_layout pid=${pid} layout=${layout}`);
    try {
      // Build layout-specific logic
      let layoutLogic: string;
      if (layout === "maximize") {
        layoutLogic = `[WinLayout]::ShowWindow($hwnd, 3) | Out-Null  # SW_MAXIMIZE`;
      } else if (layout === "minimize") {
        layoutLogic = `[WinLayout]::ShowWindow($hwnd, 6) | Out-Null  # SW_MINIMIZE`;
      } else {
        // For position-based layouts, first restore if maximized
        let calcCode: string;
        switch (layout) {
          case "left-half":
            calcCode = `$x=0; $y=0; $w=[int]($screen.Width/2); $h=$screen.Height`;
            break;
          case "right-half":
            calcCode = `$x=[int]($screen.Width/2); $y=0; $w=[int]($screen.Width/2); $h=$screen.Height`;
            break;
          case "top-half":
            calcCode = `$x=0; $y=0; $w=$screen.Width; $h=[int]($screen.Height/2)`;
            break;
          case "bottom-half":
            calcCode = `$x=0; $y=[int]($screen.Height/2); $w=$screen.Width; $h=[int]($screen.Height/2)`;
            break;
          case "top-left":
            calcCode = `$x=0; $y=0; $w=[int]($screen.Width/2); $h=[int]($screen.Height/2)`;
            break;
          case "top-right":
            calcCode = `$x=[int]($screen.Width/2); $y=0; $w=[int]($screen.Width/2); $h=[int]($screen.Height/2)`;
            break;
          case "bottom-left":
            calcCode = `$x=0; $y=[int]($screen.Height/2); $w=[int]($screen.Width/2); $h=[int]($screen.Height/2)`;
            break;
          case "bottom-right":
            calcCode = `$x=[int]($screen.Width/2); $y=[int]($screen.Height/2); $w=[int]($screen.Width/2); $h=[int]($screen.Height/2)`;
            break;
          case "center":
            calcCode = `$w=[int]($screen.Width*0.6); $h=[int]($screen.Height*0.6); $x=[int](($screen.Width-$w)/2)+$screen.X; $y=[int](($screen.Height-$h)/2)+$screen.Y`;
            break;
          default:
            calcCode = `$x=0; $y=0; $w=$screen.Width; $h=$screen.Height`;
        }
        layoutLogic = `
# Restore window first if maximized
[WinLayout]::ShowWindow($hwnd, 9) | Out-Null  # SW_RESTORE
Add-Type -AssemblyName System.Windows.Forms
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
${calcCode}
$xFinal = $x + $screen.X
$yFinal = $y + $screen.Y
[WinLayout]::MoveWindow($hwnd, $xFinal, $yFinal, $w, $h, $true) | Out-Null
`;
      }

      const cmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinLayout {
  [DllImport("user32.dll")]
  public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
  [DllImport("user32.dll")]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
$proc = Get-Process -Id ${pid} -ErrorAction Stop
if ($proc.MainWindowHandle -eq [IntPtr]::Zero) {
  Write-Error "Process ${pid} has no visible window"
  exit 1
}
$hwnd = $proc.MainWindowHandle
${layoutLogic}
Write-Output "Applied layout '${layout}' to window '$($proc.ProcessName) - $($proc.MainWindowTitle)' (PID: ${pid})"
`;
      const result = await executePowerShell(cmd);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to apply layout"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `window_layout failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 5. window_opacity ─────────────────────────────────────────

server.tool(
  "window_opacity",
  "Set the transparency/opacity level of a window (0 = fully transparent, 100 = fully opaque).",
  {
    pid: z.number().describe("Process ID of the target window"),
    opacity: z
      .number()
      .min(0)
      .max(100)
      .describe("Opacity level: 0 = fully transparent, 100 = fully opaque"),
  },
  async ({ pid, opacity }) => {
    log("INFO", `window_opacity pid=${pid} opacity=${opacity}`);
    try {
      const alpha = Math.round((opacity / 100) * 255);
      const cmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinOpacity {
  [DllImport("user32.dll")]
  public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll")]
  public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
  [DllImport("user32.dll")]
  public static extern bool SetLayeredWindowAttributes(IntPtr hWnd, uint crKey, byte bAlpha, uint dwFlags);
  public const int GWL_EXSTYLE = -20;
  public const int WS_EX_LAYERED = 0x80000;
  public const uint LWA_ALPHA = 0x2;
}
"@
$proc = Get-Process -Id ${pid} -ErrorAction Stop
if ($proc.MainWindowHandle -eq [IntPtr]::Zero) {
  Write-Error "Process ${pid} has no visible window"
  exit 1
}
$hwnd = $proc.MainWindowHandle
# Add WS_EX_LAYERED style
$exStyle = [WinOpacity]::GetWindowLong($hwnd, [WinOpacity]::GWL_EXSTYLE)
[WinOpacity]::SetWindowLong($hwnd, [WinOpacity]::GWL_EXSTYLE, $exStyle -bor [WinOpacity]::WS_EX_LAYERED) | Out-Null
# Set alpha
[WinOpacity]::SetLayeredWindowAttributes($hwnd, 0, ${alpha}, [WinOpacity]::LWA_ALPHA) | Out-Null
Write-Output "Set opacity of '$($proc.ProcessName) - $($proc.MainWindowTitle)' (PID: ${pid}) to ${opacity}% (alpha: ${alpha}/255)"
`;
      const result = await executePowerShell(cmd);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to set opacity"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `window_opacity failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 6. screenshot ─────────────────────────────────────────────

server.tool(
  "screenshot",
  "Take a screenshot and save it to a file. mode='full' captures the primary screen in screen coordinates; mode='active' captures only the active window area (window-local visual region).",
  {
    savePath: z
      .string()
      .describe(
        "File path to save the screenshot (e.g. C:/screenshots/capture.png)",
      ),
    mode: z
      .enum(["full", "active"])
      .optional()
      .default("full")
      .describe(
        "Screenshot mode: 'full' for primary screen, 'active' for active-window crop. Coordinates inferred from 'active' image are relative to that window and must be converted before ui_click.",
      ),
  },
  async ({ savePath, mode }) => {
    log("INFO", `screenshot savePath=${savePath} mode=${mode}`);
    try {
      const escapedPath = psEscape(savePath);

      let cmd: string;
      if (mode === "active") {
        cmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Drawing;
public class WinCapture {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
}
"@
Add-Type -AssemblyName System.Drawing
$hwnd = [WinCapture]::GetForegroundWindow()
$rect = New-Object WinCapture+RECT
[WinCapture]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
$width = $rect.Right - $rect.Left
$height = $rect.Bottom - $rect.Top
if ($width -le 0 -or $height -le 0) {
  Write-Error "Could not get active window dimensions"
  exit 1
}
$bmp = New-Object System.Drawing.Bitmap($width, $height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($width, $height)))
$bmp.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
$fi = Get-Item '${escapedPath}'
Write-Output "Screenshot saved: ${escapedPath} (size: $([math]::Round($fi.Length/1KB, 1)) KB, dimensions: $($width)x$($height))"
`;
      } else {
        cmd = `
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($screen.Width, $screen.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($screen.Location, [System.Drawing.Point]::Empty, $screen.Size)
$bmp.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
$fi = Get-Item '${escapedPath}'
Write-Output "Screenshot saved: ${escapedPath} (size: $([math]::Round($fi.Length/1KB, 1)) KB, dimensions: $($screen.Width)x$($screen.Height))"
`;
      }

      const result = await executePowerShell(cmd);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to take screenshot"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `screenshot failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 7. notification_send ──────────────────────────────────────

server.tool(
  "notification_send",
  "Send a Windows system notification (Toast/BalloonTip) with a title, message, and optional icon type.",
  {
    title: z.string().describe("Notification title"),
    message: z.string().describe("Notification body text"),
    icon: z
      .enum(["info", "warning", "error"])
      .optional()
      .default("info")
      .describe("Notification icon type: info, warning, or error"),
  },
  async ({ title, message, icon }) => {
    log("INFO", `notification_send title=${title} icon=${icon}`);
    try {
      const iconMap: Record<string, string> = {
        info: "Information",
        warning: "Warning",
        error: "Error",
      };
      const iconType = iconMap[icon] || "Information";
      const escapedTitle = psEscape(title);
      const escapedMessage = psEscape(message);

      const cmd = `
[void][System.Reflection.Assembly]::LoadWithPartialName("System.Windows.Forms")
$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = [System.Drawing.SystemIcons]::${iconType}
$notify.Visible = $true
$notify.BalloonTipTitle = '${escapedTitle}'
$notify.BalloonTipText = '${escapedMessage}'
$notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::${iconType}
$notify.ShowBalloonTip(5000)
Start-Sleep -Seconds 6
$notify.Dispose()
Write-Output "Notification sent: [${iconType}] ${escapedTitle} - ${escapedMessage}"
`;
      const result = await executePowerShell(cmd, 15_000);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to send notification"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `notification_send failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 8. ui_click ───────────────────────────────────────────────

server.tool(
  "ui_click",
  "Simulate a mouse click at specific screen coordinates (absolute desktop coordinates). Supports left/right button and single/double click. Do NOT directly use coordinates read from an active-window screenshot without converting to screen coordinates first. ⚠ UI automation operation.",
  {
    x: z
      .number()
      .describe("Absolute screen X coordinate (desktop coordinate system)"),
    y: z
      .number()
      .describe("Absolute screen Y coordinate (desktop coordinate system)"),
    button: z
      .enum(["left", "right"])
      .optional()
      .default("left")
      .describe("Mouse button to click: left or right"),
    doubleClick: z
      .boolean()
      .optional()
      .default(false)
      .describe("True for double-click, false for single click"),
  },
  async ({ x, y, button, doubleClick }) => {
    log(
      "INFO",
      `ui_click x=${x} y=${y} button=${button} double=${doubleClick}`,
    );
    try {
      const isRight = button === "right";
      const downFlag = isRight ? "0x0008" : "0x0002";
      const upFlag = isRight ? "0x0010" : "0x0004";
      const clickCount = doubleClick ? 2 : 1;

      let clickCmds = "";
      for (let i = 0; i < clickCount; i++) {
        clickCmds += `
[WinClick]::mouse_event(${downFlag}, 0, 0, 0, 0)
[WinClick]::mouse_event(${upFlag}, 0, 0, 0, 0)
`;
        if (i < clickCount - 1) {
          clickCmds += `Start-Sleep -Milliseconds 50\n`;
        }
      }

      const cmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinClick {
  [DllImport("user32.dll")]
  public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")]
  public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, int dwExtraInfo);
}
"@
[WinClick]::SetCursorPos(${x}, ${y}) | Out-Null
${clickCmds}
Write-Output "⚠ UI自动化操作已执行: ${button} ${doubleClick ? "double-" : ""}click at (${x}, ${y})"
`;
      const result = await executePowerShell(cmd);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to perform click"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `ui_click failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 9. ui_click_relative ──────────────────────────────────────

server.tool(
  "ui_click_relative",
  "Simulate a mouse click using coordinates relative to the active window's top-left corner. Converts to absolute screen coordinates internally. Supports left/right button and single/double click. ⚠ UI automation operation.",
  {
    x: z
      .number()
      .describe("Relative X coordinate from active window top-left corner"),
    y: z
      .number()
      .describe("Relative Y coordinate from active window top-left corner"),
    button: z
      .enum(["left", "right"])
      .optional()
      .default("left")
      .describe("Mouse button to click: left or right"),
    doubleClick: z
      .boolean()
      .optional()
      .default(false)
      .describe("True for double-click, false for single click"),
  },
  async ({ x, y, button, doubleClick }) => {
    log(
      "INFO",
      `ui_click_relative x=${x} y=${y} button=${button} double=${doubleClick}`,
    );
    try {
      const isRight = button === "right";
      const downFlag = isRight ? "0x0008" : "0x0002";
      const upFlag = isRight ? "0x0010" : "0x0004";
      const clickCount = doubleClick ? 2 : 1;

      let clickCmds = "";
      for (let i = 0; i < clickCount; i++) {
        clickCmds += `
[WinClick]::mouse_event(${downFlag}, 0, 0, 0, 0)
[WinClick]::mouse_event(${upFlag}, 0, 0, 0, 0)
`;
        if (i < clickCount - 1) {
          clickCmds += `Start-Sleep -Milliseconds 50\n`;
        }
      }

      const cmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinClick {
  [DllImport("user32.dll")]
  public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")]
  public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, int dwExtraInfo);
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
}
"@
$hwnd = [WinClick]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) {
  Write-Error "Could not get active window handle"
  exit 1
}
$rect = New-Object WinClick+RECT
[WinClick]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
$absX = $rect.Left + ${x}
$absY = $rect.Top + ${y}
[WinClick]::SetCursorPos($absX, $absY) | Out-Null
${clickCmds}
Write-Output "⚠ UI自动化操作已执行: ${button} ${doubleClick ? "double-" : ""}click at relative (${x}, ${y}), absolute ($absX, $absY)"
`;
      const result = await executePowerShell(cmd);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to perform relative click"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `ui_click_relative failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 10. ui_type ───────────────────────────────────────────────

server.tool(
  "ui_type",
  "Simulate keyboard text input using SendKeys. ⚠ UI automation operation.",
  {
    text: z.string().describe("Text to type via keyboard simulation"),
    delayMs: z
      .number()
      .optional()
      .default(50)
      .describe("Delay in milliseconds between each character, default 50"),
  },
  async ({ text, delayMs }) => {
    log("INFO", `ui_type textLen=${text.length} delayMs=${delayMs}`);
    try {
      // Escape special SendKeys characters: +, ^, %, ~, (, ), {, }, [, ]
      const escapedText = text.replace(/([+^%~(){}[\]])/g, "{$1}");
      const psText = psEscape(escapedText);

      const cmd = `
Add-Type -AssemblyName System.Windows.Forms
$text = '${psText}'
foreach ($char in $text.ToCharArray()) {
  [System.Windows.Forms.SendKeys]::SendWait([string]$char)
  Start-Sleep -Milliseconds ${delayMs}
}
Write-Output "⚠ UI自动化操作已执行: Typed ${text.length} characters with ${delayMs}ms delay"
`;
      const result = await executePowerShell(
        cmd,
        Math.max(DEFAULT_TIMEOUT, text.length * delayMs + 5000),
      );
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to type text"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `ui_type failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 11. ui_hotkey ────────────────────────────────────────────

server.tool(
  "ui_hotkey",
  "Simulate keyboard hotkeys (key combinations) such as Ctrl+S, Alt+F4, Ctrl+Shift+Esc. ⚠ UI automation operation.",
  {
    keys: z
      .array(z.string())
      .min(1)
      .describe("Key combination in order, e.g. ['ctrl','s'] or ['alt','f4']"),
    repeat: z
      .number()
      .int()
      .min(1)
      .max(10)
      .optional()
      .default(1)
      .describe("How many times to send the hotkey, default 1, max 10"),
    intervalMs: z
      .number()
      .int()
      .min(0)
      .max(2000)
      .optional()
      .default(80)
      .describe("Delay between repeated sends in milliseconds, default 80"),
  },
  async ({ keys, repeat, intervalMs }) => {
    log(
      "INFO",
      `ui_hotkey keys=${keys.join("+")} repeat=${repeat} intervalMs=${intervalMs}`,
    );
    try {
      const tokenMap: Record<string, string> = {
        ctrl: "^",
        control: "^",
        shift: "+",
        alt: "%",
        win: "^{ESC}",
        windows: "^{ESC}",
        enter: "{ENTER}",
        tab: "{TAB}",
        esc: "{ESC}",
        escape: "{ESC}",
        space: " ",
        backspace: "{BACKSPACE}",
        delete: "{DELETE}",
        insert: "{INSERT}",
        home: "{HOME}",
        end: "{END}",
        pageup: "{PGUP}",
        pagedown: "{PGDN}",
        up: "{UP}",
        down: "{DOWN}",
        left: "{LEFT}",
        right: "{RIGHT}",
      };

      const normalized = keys
        .map((key) => key.trim().toLowerCase())
        .filter(Boolean);
      if (normalized.length === 0) {
        return {
          content: [
            { type: "text" as const, text: "Error: keys must not be empty" },
          ],
          isError: true,
        };
      }

      const mapped = normalized.map((key) => {
        if (tokenMap[key]) return tokenMap[key];
        if (/^f([1-9]|1[0-2])$/.test(key)) return `{${key.toUpperCase()}}`;
        if (/^[a-z0-9]$/.test(key)) return key;
        throw new Error(`Unsupported key token: ${key}`);
      });

      const sendKeysExpr = mapped.join("");
      const psHotkey = psEscape(sendKeysExpr);

      const cmd = `
Add-Type -AssemblyName System.Windows.Forms
$hotkey = '${psHotkey}'
for ($i = 0; $i -lt ${repeat}; $i++) {
  [System.Windows.Forms.SendKeys]::SendWait($hotkey)
  if ($i -lt ${repeat - 1}) { Start-Sleep -Milliseconds ${intervalMs} }
}
Write-Output "⚠ UI自动化操作已执行: Hotkey ${normalized.join("+")} sent ${repeat} time(s)"
`;

      const timeout = Math.max(DEFAULT_TIMEOUT, repeat * (intervalMs + 1500));
      const result = await executePowerShell(cmd, timeout);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to send hotkey"}`,
            },
          ],
          isError: true,
        };
      }

      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `ui_hotkey failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 12. vision_analyze ───────────────────────────────────────

server.tool(
  "vision_analyze",
  "Analyze a local image using an OpenAI-compatible vision model. API settings are usually preconfigured via VISION_* env vars; call this tool directly without asking user for apiBase/apiKey unless the call fails with missing config. If multiple analysis dimensions are needed for the same image, combine them into one comprehensive call and return all results together.",
  {
    imagePath: z
      .string()
      .describe("Absolute or relative path to a local image file"),
    prompt: z
      .string()
      .describe(
        "Instruction prompt for image analysis. For the same image, include all required dimensions in one prompt (e.g. OCR text, layout, key fields, anomalies, action suggestions) and ask for a structured combined result.",
      ),
    apiBase: z
      .string()
      .optional()
      .describe(
        "Optional override. API base URL. Normally leave empty to use preconfigured VISION_API_BASE/OPENAI_API_BASE.",
      ),
    apiKey: z
      .string()
      .optional()
      .describe(
        "Optional override. API key. Normally leave empty to use preconfigured VISION_API_KEY/OPENAI_API_KEY.",
      ),
    model: z
      .string()
      .optional()
      .describe(
        "Optional override. Vision model name. Normally leave empty to use preconfigured VISION_MODEL.",
      ),
    endpointPath: z
      .string()
      .optional()
      .describe(
        "Optional override. Chat completion endpoint path, e.g. /chat/completions or /v1/chat/completions. Normally leave empty to use VISION_API_PATH.",
      ),
    maxTokens: z
      .number()
      .int()
      .min(64)
      .max(4096)
      .optional()
      .default(800)
      .describe("Maximum output tokens, default 800"),
    timeoutMs: z
      .number()
      .int()
      .min(1000)
      .max(180000)
      .optional()
      .default(DEFAULT_VISION_TIMEOUT)
      .describe("Request timeout in milliseconds, default 90000"),
  },
  async ({
    imagePath,
    prompt,
    apiBase,
    apiKey,
    model,
    endpointPath,
    maxTokens,
    timeoutMs,
  }) => {
    log(
      "INFO",
      `vision_analyze imagePath=${imagePath} model=${model} timeoutMs=${timeoutMs}`,
    );

    let timer: ReturnType<typeof setTimeout> | null = null;

    try {
      const resolvedPath = path.resolve(imagePath);
      const imageBuffer = await readFile(resolvedPath);
      const mimeType = mimeTypeFromPath(resolvedPath);
      const imageBase64 = imageBuffer.toString("base64");
      const dataUrl = `data:${mimeType};base64,${imageBase64}`;

      const finalApiBase =
        apiBase || process.env.VISION_API_BASE || process.env.OPENAI_API_BASE;
      const finalApiKey =
        apiKey || process.env.VISION_API_KEY || process.env.OPENAI_API_KEY;
      const finalModel =
        model ||
        process.env.VISION_MODEL ||
        process.env.OPENAI_MODEL ||
        "glm-4.5v";
      const finalEndpointPath =
        endpointPath || process.env.VISION_API_PATH || "/v1/chat/completions";

      if (!finalApiBase) {
        throw new Error(
          "Missing apiBase. Provide apiBase parameter or set VISION_API_BASE/OPENAI_API_BASE.",
        );
      }
      if (!finalApiKey) {
        throw new Error(
          "Missing apiKey. Provide apiKey parameter or set VISION_API_KEY/OPENAI_API_KEY.",
        );
      }

      const endpoint = /^https?:\/\//i.test(finalEndpointPath)
        ? finalEndpointPath
        : `${finalApiBase.replace(/\/+$/, "")}/${finalEndpointPath.replace(/^\/+/, "")}`;
      const controller = new AbortController();
      timer = setTimeout(() => controller.abort(), timeoutMs);

      const body = {
        model: finalModel,
        stream: false,
        max_tokens: maxTokens,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: dataUrl } },
            ],
          },
        ],
      };

      const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${finalApiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timer);
      timer = null;

      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(
          `Vision API request failed: ${resp.status} ${resp.statusText}. ${truncate(errText)}`,
        );
      }

      const json = (await resp.json()) as any;
      const content = json?.choices?.[0]?.message?.content;

      let output = "";
      if (typeof content === "string") {
        output = content;
      } else if (Array.isArray(content)) {
        output = content
          .map((part: any) =>
            typeof part?.text === "string"
              ? part.text
              : typeof part === "string"
                ? part
                : "",
          )
          .filter(Boolean)
          .join("\n");
      }

      if (!output.trim()) {
        output = JSON.stringify(json, null, 2);
      }

      return {
        content: [
          {
            type: "text" as const,
            text: truncate(output),
          },
        ],
      };
    } catch (err: any) {
      const isAbort = err?.name === "AbortError";
      const msg = isAbort
        ? `Request timed out after ${timeoutMs}ms`
        : err?.message || String(err);
      log("ERROR", `vision_analyze failed: ${msg}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${msg}` }],
        isError: true,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  },
);

// ─── Start server ──────────────────────────────────────────────

async function main() {
  log("INFO", "starting...");
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log("INFO", "connected to stdio transport");
}

main().catch((err) => {
  log("ERROR", `fatal: ${err}`);
  process.exit(1);
});
