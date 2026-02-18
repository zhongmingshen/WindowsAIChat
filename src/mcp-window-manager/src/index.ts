import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { spawn } from "child_process";
import { mkdtemp, readFile, rm } from "fs/promises";
import os from "os";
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

const DPI_AWARENESS_PREAMBLE = String.raw`
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DpiAwarenessHelper {
  [DllImport("Shcore.dll")]
  private static extern int SetProcessDpiAwareness(int awareness);

  [DllImport("user32.dll")]
  private static extern bool SetProcessDPIAware();

  public static void Enable() {
    try {
      // PROCESS_PER_MONITOR_DPI_AWARE = 2
      int hr = SetProcessDpiAwareness(2);
      if (hr == 0) return;
    } catch {
      // Ignore and fallback.
    }

    try {
      SetProcessDPIAware();
    } catch {
      // Best effort only.
    }
  }
}
"@ -ErrorAction SilentlyContinue

[DpiAwarenessHelper]::Enable()
`;

function executePowerShell(
  command: string,
  timeout: number = DEFAULT_TIMEOUT,
): Promise<PsResult> {
  return new Promise((resolve, reject) => {
    const fullCommand = `${DPI_AWARENESS_PREAMBLE}\n${command}`;
    const proc = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", fullCommand],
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

interface OcrWord {
  text: string;
  conf: number;
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
  centerX: number;
  centerY: number;
  lineKey: string;
}

function parseTesseractTsv(tsvText: string): OcrWord[] {
  const lines = tsvText.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length <= 1) return [];

  const header = lines[0].split("\t");
  const idx = new Map<string, number>();
  header.forEach((h, i) => idx.set(h, i));

  const required = [
    "level",
    "page_num",
    "block_num",
    "par_num",
    "line_num",
    "word_num",
    "left",
    "top",
    "width",
    "height",
    "conf",
    "text",
  ];
  for (const k of required) {
    if (!idx.has(k)) return [];
  }

  const words: OcrWord[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split("\t");
    if (cols.length < header.length) continue;

    const level = Number(cols[idx.get("level") ?? -1]);
    if (level !== 5) continue;

    const text = (cols[idx.get("text") ?? -1] ?? "").trim();
    if (!text) continue;

    const left = Number(cols[idx.get("left") ?? -1]);
    const top = Number(cols[idx.get("top") ?? -1]);
    const width = Number(cols[idx.get("width") ?? -1]);
    const height = Number(cols[idx.get("height") ?? -1]);
    const conf = Number(cols[idx.get("conf") ?? -1]);
    if (
      !Number.isFinite(left) ||
      !Number.isFinite(top) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      continue;
    }

    const pageNum = cols[idx.get("page_num") ?? -1] ?? "0";
    const blockNum = cols[idx.get("block_num") ?? -1] ?? "0";
    const parNum = cols[idx.get("par_num") ?? -1] ?? "0";
    const lineNum = cols[idx.get("line_num") ?? -1] ?? "0";

    words.push({
      text,
      conf: Number.isFinite(conf) ? conf : -1,
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      centerX: Math.round(left + width / 2),
      centerY: Math.round(top + height / 2),
      lineKey: `${pageNum}-${blockNum}-${parNum}-${lineNum}`,
    });
  }

  return words;
}

function normalizeTextForMatch(
  raw: string,
  options: { ignoreCase: boolean; stripEmoji: boolean },
): string {
  let value = raw;
  if (options.stripEmoji) {
    value = value.replace(
      /\p{Extended_Pictographic}|\p{Emoji_Presentation}|\p{Emoji}\uFE0F?/gu,
      "",
    );
  }
  if (options.ignoreCase) {
    value = value.toLowerCase();
  }
  return value.replace(/\s+/g, "").trim();
}

async function runTesseractOcr(
  imagePath: string,
  options: { lang: string; psm: number; timeoutMs?: number },
): Promise<{ resolvedPath: string; words: OcrWord[]; fullText: string }> {
  const resolvedPath = path.resolve(imagePath);
  await readFile(resolvedPath);

  const tempDir = await mkdtemp(path.join(os.tmpdir(), "aichat-ocr-"));
  const outputBase = path.join(tempDir, "ocr_result");
  const escapedImage = psEscape(resolvedPath);
  const escapedOutput = psEscape(outputBase);
  const escapedLang = psEscape(options.lang);

  try {
    const cmd = `
$tesseractExe = $null

# 1) Explicit environment override
if (-not $tesseractExe -and $env:OCR_TESSERACT_PATH -and (Test-Path $env:OCR_TESSERACT_PATH)) {
  $tesseractExe = $env:OCR_TESSERACT_PATH
}
if (-not $tesseractExe -and $env:TESSERACT_PATH -and (Test-Path $env:TESSERACT_PATH)) {
  $tesseractExe = $env:TESSERACT_PATH
}

# 2) PATH lookup
if (-not $tesseractExe) {
  $cmdFound = Get-Command tesseract -ErrorAction SilentlyContinue
  if ($cmdFound) {
    $tesseractExe = $cmdFound.Source
  }
}

# 3) App Paths registry lookup
if (-not $tesseractExe) {
  $appPathKeys = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\tesseract.exe',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\tesseract.exe'
  )
  foreach ($k in $appPathKeys) {
    try {
      $reg = Get-ItemProperty -Path $k -ErrorAction SilentlyContinue
      $candidate = $reg.'(default)'
      if ($candidate -and (Test-Path $candidate)) {
        $tesseractExe = $candidate
        break
      }
    } catch {}
  }
}

# 4) Common install paths across all filesystem drives
if (-not $tesseractExe) {
  $drives = Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue
  foreach ($d in $drives) {
    $root = $d.Root
    $candidates = @(
      (Join-Path $root 'Program Files\Tesseract-OCR\tesseract.exe'),
      (Join-Path $root 'Program Files (x86)\Tesseract-OCR\tesseract.exe')
    )
    foreach ($c in $candidates) {
      if (Test-Path $c) {
        $tesseractExe = $c
        break
      }
    }
    if ($tesseractExe) { break }
  }
}

if (-not $tesseractExe) {
  Write-Output "OCR_ERROR:TESSERACT_NOT_FOUND"
  exit 127
}

& $tesseractExe '${escapedImage}' '${escapedOutput}' -l '${escapedLang}' --oem 1 --psm ${options.psm} tsv
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Output "OCR_OK"
`;

    const result = await executePowerShell(cmd, options.timeoutMs ?? 120_000);
    if (result.exitCode !== 0) {
      if ((result.stdout || "").includes("OCR_ERROR:TESSERACT_NOT_FOUND")) {
        throw new Error(
          "OCR_UNAVAILABLE_TESSERACT_NOT_INSTALLED: tesseract not found in PATH. 请安装 Tesseract OCR，或改用 vision_analyze（AI兜底）。",
        );
      }
      throw new Error(result.stderr || result.stdout || "Tesseract OCR failed");
    }

    const tsvPath = `${outputBase}.tsv`;
    const tsvText = await readFile(tsvPath, "utf-8");
    const words = parseTesseractTsv(tsvText);
    const fullText = words.map((w) => w.text).join(" ");
    return { resolvedPath, words, fullText };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

// ─── 0. screen_info ────────────────────────────────────────────

server.tool(
  "screen_info",
  "List all connected monitors/displays with their index, name, resolution, working area, DPI scale, and primary status.",
  {},
  async () => {
    log("INFO", "screen_info");
    try {
      const cmd = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$screens = [System.Windows.Forms.Screen]::AllScreens
$results = @()
$index = 0
foreach ($s in $screens) {
  $results += [PSCustomObject]@{
    Index = $index
    DeviceName = $s.DeviceName
    Primary = $s.Primary
    BoundsX = $s.Bounds.X
    BoundsY = $s.Bounds.Y
    BoundsWidth = $s.Bounds.Width
    BoundsHeight = $s.Bounds.Height
    WorkAreaX = $s.WorkingArea.X
    WorkAreaY = $s.WorkingArea.Y
    WorkAreaWidth = $s.WorkingArea.Width
    WorkAreaHeight = $s.WorkingArea.Height
    BitsPerPixel = $s.BitsPerPixel
  }
  $index++
}
$results | ConvertTo-Json -Compress
`;
      const result = await executePowerShell(cmd);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to get screen info"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `screen_info failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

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
  "Move/resize a window to a predefined screen layout position (split-screen, maximize, minimize, center, etc.). Supports multi-monitor via optional monitor index.",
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
    monitor: z
      .number()
      .optional()
      .describe(
        "Monitor index (0-based) to place the window on. Use screen_info to list monitors. Omit for primary screen.",
      ),
  },
  async ({ pid, layout, monitor }) => {
    log(
      "INFO",
      `window_layout pid=${pid} layout=${layout} monitor=${monitor ?? "primary"}`,
    );
    try {
      // Build screen selection: use specified monitor or primary
      const screenSelection =
        monitor !== undefined
          ? `$screen = [System.Windows.Forms.Screen]::AllScreens[${monitor}].WorkingArea`
          : `$screen = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea`;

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
${screenSelection}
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

// ─── 6. screenshot (enhanced: region mode + base64 return) ─────

server.tool(
  "screenshot",
  "Take a screenshot. Supports full screen, active window, or custom region. Can optionally return base64 image data directly for AI analysis without needing a separate file read step.",
  {
    savePath: z
      .string()
      .optional()
      .describe(
        "File path to save the screenshot. If omitted, a temp file is used (auto-cleaned when returnBase64=true).",
      ),
    mode: z
      .enum(["full", "active", "region"])
      .optional()
      .default("active")
      .describe(
        "Screenshot mode: 'full' for entire screen, 'active' for active-window crop, 'region' for custom rectangle. Coordinates inferred from 'active' image are relative to that window.",
      ),
    monitor: z
      .number()
      .optional()
      .describe(
        "Monitor index (0-based) for 'full' mode. Use screen_info to list monitors. Omit for primary screen.",
      ),
    regionX: z
      .number()
      .optional()
      .describe(
        "Region X coordinate in screen pixels (only for mode='region')",
      ),
    regionY: z
      .number()
      .optional()
      .describe(
        "Region Y coordinate in screen pixels (only for mode='region')",
      ),
    regionWidth: z
      .number()
      .optional()
      .describe("Region width in pixels (only for mode='region')"),
    regionHeight: z
      .number()
      .optional()
      .describe("Region height in pixels (only for mode='region')"),
    returnBase64: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "If true, return image as base64 data in the MCP response (useful for direct AI vision analysis)",
      ),
  },
  async ({
    savePath,
    mode,
    monitor,
    regionX,
    regionY,
    regionWidth,
    regionHeight,
    returnBase64,
  }) => {
    log(
      "INFO",
      `screenshot savePath=${savePath} mode=${mode} monitor=${monitor ?? "primary"} returnBase64=${returnBase64}`,
    );

    // Determine actual save path
    let actualPath = savePath;
    let tempDir: string | null = null;
    if (!actualPath) {
      tempDir = await mkdtemp(path.join(os.tmpdir(), "aichat-ss-"));
      actualPath = path.join(tempDir, "screenshot.png");
    }

    try {
      const escapedPath = psEscape(actualPath);

      let cmd: string;
      if (mode === "region") {
        if (
          regionX == null ||
          regionY == null ||
          regionWidth == null ||
          regionHeight == null
        ) {
          return {
            content: [
              {
                type: "text" as const,
                text: "Error: mode='region' requires regionX, regionY, regionWidth, regionHeight parameters",
              },
            ],
            isError: true,
          };
        }
        cmd = `
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$bmp = New-Object System.Drawing.Bitmap(${regionWidth}, ${regionHeight})
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen(${regionX}, ${regionY}, 0, 0, (New-Object System.Drawing.Size(${regionWidth}, ${regionHeight})))
$bmp.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Png)
$dpiX = [math]::Round($g.DpiX, 2)
$dpiY = [math]::Round($g.DpiY, 2)
$scaleX = [math]::Round($g.DpiX / 96.0, 4)
$scaleY = [math]::Round($g.DpiY / 96.0, 4)
$g.Dispose(); $bmp.Dispose()
$fi = Get-Item '${escapedPath}'
Write-Output "Screenshot saved: ${escapedPath} (size: $([math]::Round($fi.Length/1KB, 1)) KB, dimensions: ${regionWidth}x${regionHeight}, region: ${regionX},${regionY}-$([int]${regionX}+[int]${regionWidth}),$([int]${regionY}+[int]${regionHeight}), dpi: $dpiX/$dpiY, scale: $scaleX/$scaleY)"
`;
      } else if (mode === "active") {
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
Add-Type -AssemblyName System.Windows.Forms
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
$dpiX = [math]::Round($g.DpiX, 2)
$dpiY = [math]::Round($g.DpiY, 2)
$scaleX = [math]::Round($g.DpiX / 96.0, 4)
$scaleY = [math]::Round($g.DpiY / 96.0, 4)
$primary = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$g.Dispose(); $bmp.Dispose()
$fi = Get-Item '${escapedPath}'
Write-Output "Screenshot saved: ${escapedPath} (size: $([math]::Round($fi.Length/1KB, 1)) KB, dimensions: $($width)x$($height), dpi: $dpiX/$dpiY, scale: $scaleX/$scaleY, windowRect: $($rect.Left),$($rect.Top)-$($rect.Right),$($rect.Bottom), primaryBounds: $($primary.Width)x$($primary.Height))"
`;
      } else {
        const screenSelector =
          monitor !== undefined
            ? `$screen = [System.Windows.Forms.Screen]::AllScreens[${monitor}].Bounds`
            : `$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds`;
        const workAreaSelector =
          monitor !== undefined
            ? `$working = [System.Windows.Forms.Screen]::AllScreens[${monitor}].WorkingArea`
            : `$working = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea`;
        cmd = `
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
${screenSelector}
$bmp = New-Object System.Drawing.Bitmap($screen.Width, $screen.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($screen.Location, [System.Drawing.Point]::Empty, $screen.Size)
$bmp.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Png)
$dpiX = [math]::Round($g.DpiX, 2)
$dpiY = [math]::Round($g.DpiY, 2)
$scaleX = [math]::Round($g.DpiX / 96.0, 4)
$scaleY = [math]::Round($g.DpiY / 96.0, 4)
${workAreaSelector}
$g.Dispose(); $bmp.Dispose()
$fi = Get-Item '${escapedPath}'
Write-Output "Screenshot saved: ${escapedPath} (size: $([math]::Round($fi.Length/1KB, 1)) KB, dimensions: $($screen.Width)x$($screen.Height), dpi: $dpiX/$dpiY, scale: $scaleX/$scaleY, screenBounds: $($screen.X),$($screen.Y)-$($screen.Width)x$($screen.Height), workingArea: $($working.Width)x$($working.Height))"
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

      // Return base64 image data if requested
      if (returnBase64) {
        const imageBuffer = await readFile(actualPath);
        const base64 = imageBuffer.toString("base64");
        const contentParts: Array<
          | { type: "text"; text: string }
          | { type: "image"; data: string; mimeType: string }
        > = [
          { type: "image" as const, data: base64, mimeType: "image/png" },
          { type: "text" as const, text: result.stdout },
        ];
        // Clean up temp file if no explicit savePath
        if (!savePath && tempDir) {
          await rm(tempDir, { recursive: true, force: true }).catch(() => {});
          tempDir = null;
        }
        return { content: contentParts };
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
    } finally {
      // Clean up temp dir if base64 was not requested but we used a temp
      if (tempDir && !savePath) {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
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
  "ocr_extract",
  "[非AI工具] 使用本地 Tesseract OCR 提取图片文字与坐标框（不调用大模型）。",
  {
    imagePath: z
      .string()
      .describe("Absolute or relative path to a local image file"),
    lang: z
      .string()
      .optional()
      .default("chi_sim+eng")
      .describe("Tesseract language(s), e.g. chi_sim+eng"),
    psm: z
      .number()
      .int()
      .min(3)
      .max(13)
      .optional()
      .default(6)
      .describe("Tesseract page segmentation mode, default 6"),
    minConfidence: z
      .number()
      .min(-1)
      .max(100)
      .optional()
      .default(40)
      .describe("Minimum word confidence to keep, default 40"),
  },
  async ({ imagePath, lang, psm, minConfidence }) => {
    log(
      "INFO",
      `[NON-AI] ocr_extract imagePath=${imagePath} lang=${lang} psm=${psm}`,
    );
    try {
      const { resolvedPath, words, fullText } = await runTesseractOcr(
        imagePath,
        {
          lang,
          psm,
        },
      );

      const filtered = words.filter((w) => w.conf >= minConfidence);
      const limited = filtered.slice(0, 500);
      const payload = {
        engine: "tesseract",
        mode: "non-ai",
        imagePath: resolvedPath,
        lang,
        psm,
        minConfidence,
        totalWords: words.length,
        returnedWords: limited.length,
        truncated: filtered.length > limited.length,
        fullTextPreview: fullText.slice(0, 800),
        words: limited,
      };

      return {
        content: [
          {
            type: "text" as const,
            text: truncate(JSON.stringify(payload, null, 2)),
          },
        ],
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      log("ERROR", `ocr_extract failed: ${msg}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${msg}` }],
        isError: true,
      };
    }
  },
);

server.tool(
  "ocr_find_text",
  "[非AI工具] 使用本地 OCR 在图片中定位目标文本，返回文本框与中心点坐标（不调用大模型）。",
  {
    imagePath: z
      .string()
      .describe("Absolute or relative path to a local image file"),
    targetText: z.string().describe("Text to find in image"),
    lang: z
      .string()
      .optional()
      .default("chi_sim+eng")
      .describe("Tesseract language(s), e.g. chi_sim+eng"),
    psm: z
      .number()
      .int()
      .min(3)
      .max(13)
      .optional()
      .default(6)
      .describe("Tesseract page segmentation mode, default 6"),
    ignoreCase: z
      .boolean()
      .optional()
      .default(true)
      .describe("Whether to ignore case when matching"),
    stripEmoji: z
      .boolean()
      .optional()
      .default(true)
      .describe("Whether to strip emoji for fuzzy matching"),
    minConfidence: z
      .number()
      .min(-1)
      .max(100)
      .optional()
      .default(30)
      .describe("Minimum OCR confidence to consider, default 30"),
  },
  async ({
    imagePath,
    targetText,
    lang,
    psm,
    ignoreCase,
    stripEmoji,
    minConfidence,
  }) => {
    log(
      "INFO",
      `[NON-AI] ocr_find_text imagePath=${imagePath} target=${targetText}`,
    );
    try {
      const { resolvedPath, words } = await runTesseractOcr(imagePath, {
        lang,
        psm,
      });

      const normalizedTarget = normalizeTextForMatch(targetText, {
        ignoreCase,
        stripEmoji,
      });

      if (!normalizedTarget) {
        throw new Error(
          "targetText is empty after normalization; please provide a valid targetText.",
        );
      }

      const candidates = words
        .filter((w) => w.conf >= minConfidence)
        .map((w) => {
          const normalized = normalizeTextForMatch(w.text, {
            ignoreCase,
            stripEmoji,
          });
          let score = 0;
          if (!normalized) {
            return { word: w, normalized, score };
          }
          if (normalized === normalizedTarget) score = 100;
          else if (normalized.includes(normalizedTarget)) score = 80;
          else if (normalizedTarget.includes(normalized)) score = 60;
          score += Math.max(0, Math.min(20, Math.round(w.conf / 5)));
          return { word: w, normalized, score };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || b.word.conf - a.word.conf);

      if (candidates.length === 0) {
        const sample = words
          .filter((w) => w.conf >= minConfidence)
          .slice(0, 20)
          .map((w) => w.text);
        const payload = {
          engine: "tesseract",
          mode: "non-ai",
          found: false,
          imagePath: resolvedPath,
          targetText,
          normalizedTarget,
          message: "No matching text found by OCR.",
          sampleTexts: sample,
        };
        return {
          content: [
            { type: "text" as const, text: JSON.stringify(payload, null, 2) },
          ],
        };
      }

      const best = candidates[0];
      const payload = {
        engine: "tesseract",
        mode: "non-ai",
        found: true,
        imagePath: resolvedPath,
        targetText,
        normalizedTarget,
        matchedText: best.word.text,
        confidence: best.word.conf,
        matchScore: best.score,
        coordinates: {
          left: best.word.left,
          top: best.word.top,
          right: best.word.right,
          bottom: best.word.bottom,
          centerX: best.word.centerX,
          centerY: best.word.centerY,
        },
        note: "Coordinates are relative to the provided image. For full-screen image they are absolute screen coordinates.",
      };

      return {
        content: [
          { type: "text" as const, text: JSON.stringify(payload, null, 2) },
        ],
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      log("ERROR", `ocr_find_text failed: ${msg}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${msg}` }],
        isError: true,
      };
    }
  },
);

server.tool(
  "vision_analyze",
  "[AI工具-兜底] 使用 OpenAI-compatible 视觉模型分析图片。当非AI工具（如 OCR）无法满足需求时再调用。API settings are usually preconfigured via VISION_* env vars; call this tool directly without asking user for apiBase/apiKey unless the call fails with missing config. If multiple analysis dimensions are needed for the same image, combine them into one comprehensive call and return all results together.",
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

// ─── 16. clipboard_read ────────────────────────────────────────

server.tool(
  "clipboard_read",
  "Read the current content from the Windows clipboard. Returns text content, or indicates if the clipboard contains an image or other format.",
  {
    format: z
      .enum(["text", "image", "auto"])
      .optional()
      .default("auto")
      .describe(
        "Format to read: 'text' for text only, 'image' to save clipboard image, 'auto' to detect",
      ),
    imageSavePath: z
      .string()
      .optional()
      .describe(
        "When format='image' or auto-detected as image, save the clipboard image to this path",
      ),
  },
  async ({ format, imageSavePath }) => {
    log("INFO", `clipboard_read format=${format}`);
    try {
      let cmd: string;
      if (format === "image" || (format === "auto" && imageSavePath)) {
        const saveTo = imageSavePath ? psEscape(imageSavePath) : "";
        cmd = `
Add-Type -AssemblyName System.Windows.Forms
$cb = [System.Windows.Forms.Clipboard]::GetDataObject()
if ($cb.GetDataPresent([System.Windows.Forms.DataFormats]::Bitmap)) {
  $img = $cb.GetData([System.Windows.Forms.DataFormats]::Bitmap)
  ${saveTo ? `$img.Save('${saveTo}', [System.Drawing.Imaging.ImageFormat]::Png); Write-Output "CLIPBOARD_IMAGE_SAVED:${saveTo}"` : `Write-Output "CLIPBOARD_CONTAINS_IMAGE:$($img.Width)x$($img.Height)"`}
} elseif ($cb.GetDataPresent([System.Windows.Forms.DataFormats]::UnicodeText)) {
  $text = $cb.GetData([System.Windows.Forms.DataFormats]::UnicodeText)
  Write-Output "CLIPBOARD_TEXT:$text"
} else {
  $formats = $cb.GetFormats() -join ', '
  Write-Output "CLIPBOARD_OTHER_FORMATS:$formats"
}
`;
      } else {
        cmd = `Get-Clipboard -ErrorAction Stop`;
      }

      const result = await executePowerShell(cmd, 10_000);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to read clipboard"}`,
            },
          ],
          isError: true,
        };
      }

      // If image was saved, also return it as base64
      if (imageSavePath && result.stdout.includes("CLIPBOARD_IMAGE_SAVED")) {
        try {
          const imageBuffer = await readFile(imageSavePath);
          const base64 = imageBuffer.toString("base64");
          return {
            content: [
              { type: "image" as const, data: base64, mimeType: "image/png" },
              { type: "text" as const, text: result.stdout },
            ],
          };
        } catch {
          // Fall through to text result
        }
      }

      return {
        content: [
          {
            type: "text" as const,
            text: result.stdout || "(clipboard is empty)",
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `clipboard_read failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 17. clipboard_write ───────────────────────────────────────

server.tool(
  "clipboard_write",
  "Write content to the Windows clipboard. Supports text and image file paths.",
  {
    text: z.string().optional().describe("Text content to write to clipboard"),
    imagePath: z
      .string()
      .optional()
      .describe(
        "Path to an image file to copy to clipboard (overrides text if both provided)",
      ),
  },
  async ({ text, imagePath }) => {
    log(
      "INFO",
      `clipboard_write text=${text?.length ?? 0}chars imagePath=${imagePath}`,
    );
    try {
      if (!text && !imagePath) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Error: Provide either 'text' or 'imagePath'",
            },
          ],
          isError: true,
        };
      }

      let cmd: string;
      if (imagePath) {
        const escapedImgPath = psEscape(path.resolve(imagePath));
        cmd = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile('${escapedImgPath}')
[System.Windows.Forms.Clipboard]::SetImage($img)
$img.Dispose()
Write-Output "Copied image to clipboard: ${escapedImgPath}"
`;
      } else {
        const escapedText = psEscape(text!);
        cmd = `Set-Clipboard -Value '${escapedText}'; Write-Output "Copied ${text!.length} characters to clipboard"`;
      }

      const result = await executePowerShell(cmd, 10_000);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to write clipboard"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `clipboard_write failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 18. ui_scroll ─────────────────────────────────────────────

server.tool(
  "ui_scroll",
  "Simulate mouse wheel scrolling at the current cursor position or specified coordinates. Positive delta scrolls up, negative scrolls down. ⚠ UI automation operation.",
  {
    delta: z
      .number()
      .describe(
        "Scroll amount: positive = scroll up, negative = scroll down. Typical values: 3 (one page up), -3 (one page down), 1/-1 for single line",
      ),
    x: z
      .number()
      .optional()
      .describe("Optional: move cursor to this X coordinate before scrolling"),
    y: z
      .number()
      .optional()
      .describe("Optional: move cursor to this Y coordinate before scrolling"),
  },
  async ({ delta, x, y }) => {
    log("INFO", `ui_scroll delta=${delta} x=${x} y=${y}`);
    try {
      // Each 'click' of the wheel is 120 units in Windows
      const wheelDelta = delta * 120;
      const moveCmd =
        x != null && y != null
          ? `[WinScroll]::SetCursorPos(${x}, ${y}) | Out-Null`
          : "";

      const cmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinScroll {
  [DllImport("user32.dll")]
  public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")]
  public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, int dwExtraInfo);
  public const uint MOUSEEVENTF_WHEEL = 0x0800;
}
"@
${moveCmd}
[WinScroll]::mouse_event([WinScroll]::MOUSEEVENTF_WHEEL, 0, 0, ${wheelDelta}, 0)
Write-Output "⚠ UI自动化操作已执行: Scrolled delta=${delta} (wheelDelta=${wheelDelta})${x != null ? ` at (${x}, ${y})` : " at current cursor position"}"
`;
      const result = await executePowerShell(cmd);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to scroll"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `ui_scroll failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 19. ui_drag ───────────────────────────────────────────────

server.tool(
  "ui_drag",
  "Simulate a mouse drag operation from one point to another (press-move-release). Useful for dragging files, resizing windows, or moving elements. ⚠ UI automation operation.",
  {
    fromX: z.number().describe("Starting X coordinate (absolute screen)"),
    fromY: z.number().describe("Starting Y coordinate (absolute screen)"),
    toX: z.number().describe("Ending X coordinate (absolute screen)"),
    toY: z.number().describe("Ending Y coordinate (absolute screen)"),
    button: z
      .enum(["left", "right"])
      .optional()
      .default("left")
      .describe("Mouse button to use for dragging"),
    steps: z
      .number()
      .int()
      .min(2)
      .max(100)
      .optional()
      .default(20)
      .describe(
        "Number of intermediate steps for smooth drag movement, default 20",
      ),
    durationMs: z
      .number()
      .int()
      .min(100)
      .max(5000)
      .optional()
      .default(500)
      .describe("Total drag duration in milliseconds, default 500"),
  },
  async ({ fromX, fromY, toX, toY, button, steps, durationMs }) => {
    log(
      "INFO",
      `ui_drag from=(${fromX},${fromY}) to=(${toX},${toY}) button=${button} steps=${steps}`,
    );
    try {
      const isRight = button === "right";
      const downFlag = isRight ? "0x0008" : "0x0002";
      const upFlag = isRight ? "0x0010" : "0x0004";
      const stepDelay = Math.round(durationMs / steps);

      const cmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinDrag {
  [DllImport("user32.dll")]
  public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")]
  public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, int dwExtraInfo);
}
"@
# Move to start position
[WinDrag]::SetCursorPos(${fromX}, ${fromY}) | Out-Null
Start-Sleep -Milliseconds 50

# Press mouse button
[WinDrag]::mouse_event(${downFlag}, 0, 0, 0, 0)
Start-Sleep -Milliseconds 50

# Smooth drag movement
for ($i = 1; $i -le ${steps}; $i++) {
  $progress = $i / ${steps}
  $cx = [int](${fromX} + (${toX} - ${fromX}) * $progress)
  $cy = [int](${fromY} + (${toY} - ${fromY}) * $progress)
  [WinDrag]::SetCursorPos($cx, $cy) | Out-Null
  Start-Sleep -Milliseconds ${stepDelay}
}

# Release mouse button
[WinDrag]::mouse_event(${upFlag}, 0, 0, 0, 0)
Write-Output "⚠ UI自动化操作已执行: ${button} drag from (${fromX}, ${fromY}) to (${toX}, ${toY}) in ${steps} steps over ${durationMs}ms"
`;
      const timeout = Math.max(DEFAULT_TIMEOUT, durationMs + 10000);
      const result = await executePowerShell(cmd, timeout);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to drag"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `ui_drag failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 20. ui_mouse_move ─────────────────────────────────────────

server.tool(
  "ui_mouse_move",
  "Move the mouse cursor to specified coordinates without clicking. Useful for triggering hover menus, tooltips, or highlighting. ⚠ UI automation operation.",
  {
    x: z.number().describe("Target X coordinate (absolute screen)"),
    y: z.number().describe("Target Y coordinate (absolute screen)"),
    smooth: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "If true, animate the cursor movement smoothly instead of jumping",
      ),
  },
  async ({ x, y, smooth }) => {
    log("INFO", `ui_mouse_move x=${x} y=${y} smooth=${smooth}`);
    try {
      let moveLogic: string;
      if (smooth) {
        moveLogic = `
$cursorInfo = New-Object WinMove+POINT
[WinMove]::GetCursorPos([ref]$cursorInfo) | Out-Null
$startX = $cursorInfo.X
$startY = $cursorInfo.Y
$steps = 15
for ($i = 1; $i -le $steps; $i++) {
  $progress = $i / $steps
  $cx = [int]($startX + (${x} - $startX) * $progress)
  $cy = [int]($startY + (${y} - $startY) * $progress)
  [WinMove]::SetCursorPos($cx, $cy) | Out-Null
  Start-Sleep -Milliseconds 15
}`;
      } else {
        moveLogic = `[WinMove]::SetCursorPos(${x}, ${y}) | Out-Null`;
      }

      const cmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinMove {
  [DllImport("user32.dll")]
  public static extern bool SetCursorPos(int X, int Y);
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")]
  public static extern bool GetCursorPos(ref POINT lpPoint);
}
"@
${moveLogic}
Write-Output "⚠ UI自动化操作已执行: Mouse moved to (${x}, ${y})${smooth ? " (smooth animation)" : ""}"
`;
      const result = await executePowerShell(cmd);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to move mouse"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `ui_mouse_move failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 21. ui_inspect ────────────────────────────────────────────

server.tool(
  "ui_inspect",
  "Inspect the UI Automation element tree of a window. Returns a structured tree of all interactive elements (buttons, text fields, menus, etc.) with their names, types, and bounding rectangles. This enables precise element-based interaction instead of coordinate guessing.",
  {
    pid: z
      .number()
      .optional()
      .describe(
        "Process ID of the target window. If omitted, inspects the active foreground window.",
      ),
    maxDepth: z
      .number()
      .int()
      .min(1)
      .max(10)
      .optional()
      .default(4)
      .describe("Maximum depth of the UI tree to traverse, default 4"),
    maxElements: z
      .number()
      .int()
      .min(10)
      .max(500)
      .optional()
      .default(150)
      .describe("Maximum number of elements to return, default 150"),
  },
  async ({ pid, maxDepth, maxElements }) => {
    log(
      "INFO",
      `ui_inspect pid=${pid ?? "active"} maxDepth=${maxDepth} maxElements=${maxElements}`,
    );
    try {
      const pidClause = pid
        ? `$proc = Get-Process -Id ${pid} -ErrorAction Stop; $hwnd = $proc.MainWindowHandle`
        : `$hwnd = [UiaHelper]::GetForegroundWindow()`;

      const cmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class UiaHelper {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
}
"@
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

${pidClause}
if ($hwnd -eq [IntPtr]::Zero) {
  Write-Error "No valid window handle found"
  exit 1
}

$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$count = 0
$maxCount = ${maxElements}
$maxD = ${maxDepth}

function Get-UiaTree {
  param($element, $depth)
  if ($depth -gt $maxD -or $script:count -ge $maxCount) { return $null }
  $script:count++

  $current = $element.Current
  $rect = $current.BoundingRectangle
  $node = [ordered]@{
    name = $current.Name
    type = $current.ControlType.ProgrammaticName -replace 'ControlType\\.', ''
    automationId = $current.AutomationId
    className = $current.ClassName
    isEnabled = $current.IsEnabled
    bounds = @{
      x = [int]$rect.X
      y = [int]$rect.Y
      width = [int]$rect.Width
      height = [int]$rect.Height
      centerX = [int]($rect.X + $rect.Width / 2)
      centerY = [int]($rect.Y + $rect.Height / 2)
    }
  }

  # Get supported patterns
  $patterns = @()
  try {
    $supported = $element.GetSupportedPatterns()
    foreach ($p in $supported) {
      $patterns += $p.ProgrammaticName -replace 'Pattern$', ''
    }
  } catch {}
  if ($patterns.Count -gt 0) { $node.patterns = $patterns }

  # Recurse children
  $children = @()
  $child = $walker.GetFirstChild($element)
  while ($child -ne $null -and $script:count -lt $maxCount) {
    $childNode = Get-UiaTree -element $child -depth ($depth + 1)
    if ($childNode) { $children += $childNode }
    $child = $walker.GetNextSibling($child)
  }
  if ($children.Count -gt 0) { $node.children = $children }

  return $node
}

$tree = Get-UiaTree -element $root -depth 0
$result = @{
  windowTitle = $root.Current.Name
  processId = $root.Current.ProcessId
  totalElements = $script:count
  maxDepth = $maxD
  truncated = $script:count -ge $maxCount
  tree = $tree
}
$result | ConvertTo-Json -Depth 20 -Compress
`;

      const result = await executePowerShell(cmd, 30_000);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to inspect UI"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: truncate(result.stdout) }],
      };
    } catch (err: any) {
      log("ERROR", `ui_inspect failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 22. ui_find_element ───────────────────────────────────────

server.tool(
  "ui_find_element",
  "Find a specific UI element in a window by name, automationId, or control type using Windows UI Automation. Returns the element's properties and coordinates for precise interaction.",
  {
    pid: z
      .number()
      .optional()
      .describe(
        "Process ID of target window. If omitted, uses the active foreground window.",
      ),
    name: z
      .string()
      .optional()
      .describe("Element name to search for (partial match supported)"),
    automationId: z
      .string()
      .optional()
      .describe("Exact AutomationId to search for"),
    controlType: z
      .string()
      .optional()
      .describe(
        "Control type to filter by: Button, Edit, Text, CheckBox, ComboBox, ListItem, MenuItem, TabItem, TreeItem, Hyperlink, etc.",
      ),
    maxResults: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .default(10)
      .describe("Maximum number of matching elements to return, default 10"),
  },
  async ({ pid, name, automationId, controlType, maxResults }) => {
    log(
      "INFO",
      `ui_find_element pid=${pid ?? "active"} name=${name} automationId=${automationId} controlType=${controlType}`,
    );
    try {
      if (!name && !automationId && !controlType) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Error: Provide at least one search criterion: name, automationId, or controlType",
            },
          ],
          isError: true,
        };
      }

      const pidClause = pid
        ? `$proc = Get-Process -Id ${pid} -ErrorAction Stop; $hwnd = $proc.MainWindowHandle`
        : `$hwnd = [UiaHelper]::GetForegroundWindow()`;

      // Build conditions
      const conditions: string[] = [];
      if (automationId) {
        conditions.push(
          `New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, '${psEscape(automationId)}')`,
        );
      }
      if (controlType) {
        conditions.push(
          `New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::${controlType})`,
        );
      }

      let conditionCode: string;
      if (conditions.length === 0) {
        // Name-only search: use TrueCondition and filter manually
        conditionCode = `$condition = [System.Windows.Automation.Condition]::TrueCondition`;
      } else if (conditions.length === 1) {
        conditionCode = `$condition = ${conditions[0]}`;
      } else {
        conditionCode = `$condition = New-Object System.Windows.Automation.AndCondition(${conditions.join(", ")})`;
      }

      const nameFilter = name
        ? `$elements = $elements | Where-Object { $_.Current.Name -like '*${psEscape(name)}*' }`
        : "";

      const cmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class UiaHelper {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
}
"@
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

${pidClause}
if ($hwnd -eq [IntPtr]::Zero) {
  Write-Error "No valid window handle found"
  exit 1
}

$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
${conditionCode}
$elements = @($root.FindAll([System.Windows.Automation.TreeScope]::Subtree, $condition))
${nameFilter}

$results = @()
$count = 0
foreach ($el in $elements) {
  if ($count -ge ${maxResults}) { break }
  $c = $el.Current
  $rect = $c.BoundingRectangle
  if ($rect.Width -le 0 -or $rect.Height -le 0) { continue }

  $patterns = @()
  try {
    $supported = $el.GetSupportedPatterns()
    foreach ($p in $supported) {
      $patterns += $p.ProgrammaticName -replace 'Pattern$', ''
    }
  } catch {}

  $results += [ordered]@{
    name = $c.Name
    type = $c.ControlType.ProgrammaticName -replace 'ControlType\\.', ''
    automationId = $c.AutomationId
    className = $c.ClassName
    isEnabled = $c.IsEnabled
    bounds = @{
      x = [int]$rect.X
      y = [int]$rect.Y
      width = [int]$rect.Width
      height = [int]$rect.Height
      centerX = [int]($rect.X + $rect.Width / 2)
      centerY = [int]($rect.Y + $rect.Height / 2)
    }
    patterns = $patterns
  }
  $count++
}

$output = @{
  windowTitle = $root.Current.Name
  processId = $root.Current.ProcessId
  searchCriteria = @{ name = '${psEscape(name ?? "")}'; automationId = '${psEscape(automationId ?? "")}'; controlType = '${psEscape(controlType ?? "")}' }
  totalFound = $elements.Count
  returned = $results.Count
  elements = $results
}
$output | ConvertTo-Json -Depth 10 -Compress
`;

      const result = await executePowerShell(cmd, 30_000);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to find elements"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: truncate(result.stdout) }],
      };
    } catch (err: any) {
      log("ERROR", `ui_find_element failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 23. ui_element_action ─────────────────────────────────────

server.tool(
  "ui_element_action",
  "Perform an action on a UI element found by name or automationId. Supports clicking buttons, typing in text fields, toggling checkboxes, selecting items, etc. Uses Windows UI Automation patterns for reliable interaction. ⚠ UI automation operation.",
  {
    pid: z
      .number()
      .optional()
      .describe(
        "Process ID of target window. If omitted, uses the active foreground window.",
      ),
    name: z.string().optional().describe("Element name to find and act on"),
    automationId: z
      .string()
      .optional()
      .describe("Element AutomationId to find and act on"),
    controlType: z
      .string()
      .optional()
      .describe(
        "Control type filter: Button, Edit, CheckBox, ComboBox, MenuItem, etc.",
      ),
    action: z
      .enum([
        "click",
        "invoke",
        "setValue",
        "toggle",
        "select",
        "expand",
        "collapse",
        "scrollIntoView",
      ])
      .describe("Action to perform on the element"),
    value: z
      .string()
      .optional()
      .describe(
        "Value to set (required for 'setValue' action, e.g. text to type into an Edit control)",
      ),
  },
  async ({ pid, name, automationId, controlType, action, value }) => {
    log(
      "INFO",
      `ui_element_action pid=${pid ?? "active"} name=${name} automationId=${automationId} action=${action}`,
    );
    try {
      if (!name && !automationId) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Error: Provide at least 'name' or 'automationId' to identify the element",
            },
          ],
          isError: true,
        };
      }

      const pidClause = pid
        ? `$proc = Get-Process -Id ${pid} -ErrorAction Stop; $hwnd = $proc.MainWindowHandle`
        : `$hwnd = [UiaHelper]::GetForegroundWindow()`;

      // Build search conditions
      const conditions: string[] = [];
      if (automationId) {
        conditions.push(
          `New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, '${psEscape(automationId)}')`,
        );
      }
      if (controlType) {
        conditions.push(
          `New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::${controlType})`,
        );
      }

      let conditionCode: string;
      if (conditions.length === 0) {
        conditionCode = `$condition = [System.Windows.Automation.Condition]::TrueCondition`;
      } else if (conditions.length === 1) {
        conditionCode = `$condition = ${conditions[0]}`;
      } else {
        conditionCode = `$condition = New-Object System.Windows.Automation.AndCondition(${conditions.join(", ")})`;
      }

      const nameFilter = name
        ? `$elements = @($elements | Where-Object { $_.Current.Name -like '*${psEscape(name)}*' })`
        : `$elements = @($elements)`;

      // Build action code based on action type
      let actionCode: string;
      switch (action) {
        case "invoke":
        case "click":
          actionCode = `
$invokePattern = $null
try {
  $invokePattern = $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
} catch {}
if ($invokePattern) {
  $invokePattern.Invoke()
  Write-Output "Invoked element: $($element.Current.Name) [$($element.Current.ControlType.ProgrammaticName)]"
} else {
  # Fallback: click at element center
  $rect = $element.Current.BoundingRectangle
  $cx = [int]($rect.X + $rect.Width / 2)
  $cy = [int]($rect.Y + $rect.Height / 2)
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ClickHelper {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, int dwExtraInfo);
}
"@
  [ClickHelper]::SetCursorPos($cx, $cy) | Out-Null
  [ClickHelper]::mouse_event(0x0002, 0, 0, 0, 0)
  [ClickHelper]::mouse_event(0x0004, 0, 0, 0, 0)
  Write-Output "Clicked element at ($cx, $cy): $($element.Current.Name)"
}`;
          break;
        case "setValue":
          actionCode = `
try {
  $valuePattern = $element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
  $valuePattern.SetValue('${psEscape(value ?? "")}')
  Write-Output "Set value on element: $($element.Current.Name) = '${psEscape(value ?? "")}'"
} catch {
  Write-Error "Element does not support ValuePattern: $_"
  exit 1
}`;
          break;
        case "toggle":
          actionCode = `
try {
  $togglePattern = $element.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
  $togglePattern.Toggle()
  $newState = $togglePattern.Current.ToggleState
  Write-Output "Toggled element: $($element.Current.Name), new state: $newState"
} catch {
  Write-Error "Element does not support TogglePattern: $_"
  exit 1
}`;
          break;
        case "select":
          actionCode = `
try {
  $selectPattern = $element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
  $selectPattern.Select()
  Write-Output "Selected element: $($element.Current.Name)"
} catch {
  Write-Error "Element does not support SelectionItemPattern: $_"
  exit 1
}`;
          break;
        case "expand":
          actionCode = `
try {
  $expandPattern = $element.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
  $expandPattern.Expand()
  Write-Output "Expanded element: $($element.Current.Name)"
} catch {
  Write-Error "Element does not support ExpandCollapsePattern: $_"
  exit 1
}`;
          break;
        case "collapse":
          actionCode = `
try {
  $expandPattern = $element.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
  $expandPattern.Collapse()
  Write-Output "Collapsed element: $($element.Current.Name)"
} catch {
  Write-Error "Element does not support ExpandCollapsePattern: $_"
  exit 1
}`;
          break;
        case "scrollIntoView":
          actionCode = `
try {
  $scrollItemPattern = $element.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern)
  $scrollItemPattern.ScrollIntoView()
  Write-Output "Scrolled element into view: $($element.Current.Name)"
} catch {
  Write-Error "Element does not support ScrollItemPattern: $_"
  exit 1
}`;
          break;
        default:
          actionCode = `Write-Error "Unknown action: ${action}"; exit 1`;
      }

      const cmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class UiaHelper {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
}
"@
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

${pidClause}
if ($hwnd -eq [IntPtr]::Zero) {
  Write-Error "No valid window handle found"
  exit 1
}

$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
${conditionCode}
$elements = $root.FindAll([System.Windows.Automation.TreeScope]::Subtree, $condition)
${nameFilter}

if ($elements.Count -eq 0) {
  Write-Error "No matching element found with name='${psEscape(name ?? "")}' automationId='${psEscape(automationId ?? "")}' controlType='${psEscape(controlType ?? "")}'"
  exit 1
}

$element = $elements[0]
${actionCode}
`;

      const result = await executePowerShell(cmd, 20_000);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to perform action on element"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [
          {
            type: "text" as const,
            text: `⚠ UI自动化操作已执行: ${result.stdout}`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `ui_element_action failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 24. process_list ──────────────────────────────────────────

server.tool(
  "process_list",
  "List running processes with CPU and memory usage. Optionally filter by name or sort by resource usage.",
  {
    filter: z
      .string()
      .optional()
      .describe("Filter processes by name (partial match, case-insensitive)"),
    sortBy: z
      .enum(["cpu", "memory", "name", "pid"])
      .optional()
      .default("memory")
      .describe("Sort by: cpu, memory, name, or pid"),
    top: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .default(25)
      .describe("Number of top processes to return, default 25"),
  },
  async ({ filter, sortBy, top }) => {
    log("INFO", `process_list filter=${filter} sortBy=${sortBy} top=${top}`);
    try {
      const sortMap: Record<string, string> = {
        cpu: "CPU",
        memory: "WorkingSet64",
        name: "ProcessName",
        pid: "Id",
      };
      const sortProp = sortMap[sortBy] || "WorkingSet64";
      const descending =
        sortBy !== "name" && sortBy !== "pid" ? "-Descending" : "";
      const filterClause = filter
        ? `| Where-Object { $_.ProcessName -like '*${psEscape(filter)}*' }`
        : "";

      const cmd = `
Get-Process ${filterClause} | Sort-Object ${sortProp} ${descending} | Select-Object -First ${top} | ForEach-Object {
  [PSCustomObject]@{
    PID = $_.Id
    Name = $_.ProcessName
    'Memory(MB)' = [math]::Round($_.WorkingSet64 / 1MB, 1)
    'CPU(s)' = if ($_.CPU) { [math]::Round($_.CPU, 1) } else { 0 }
    Title = $_.MainWindowTitle
    Responding = $_.Responding
  }
} | Format-Table -AutoSize | Out-String -Width 200
`;
      const result = await executePowerShell(cmd, 15_000);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to list processes"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [
          {
            type: "text" as const,
            text: truncate(result.stdout || "No processes found."),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `process_list failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 25. process_kill ──────────────────────────────────────────

server.tool(
  "process_kill",
  "Terminate a process by PID or name. ⚠ Destructive operation - use with caution.",
  {
    pid: z.number().optional().describe("Process ID to terminate"),
    name: z
      .string()
      .optional()
      .describe("Process name to terminate (all instances). Use with caution."),
    force: z
      .boolean()
      .optional()
      .default(false)
      .describe("Force termination (equivalent to taskkill /F)"),
  },
  async ({ pid, name, force }) => {
    log("INFO", `process_kill pid=${pid} name=${name} force=${force}`);
    try {
      if (!pid && !name) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Error: Provide either 'pid' or 'name' to identify the process",
            },
          ],
          isError: true,
        };
      }

      let cmd: string;
      if (pid) {
        cmd = force
          ? `Stop-Process -Id ${pid} -Force -ErrorAction Stop; Write-Output "⚠ 已强制终止进程 PID=${pid}"`
          : `Stop-Process -Id ${pid} -ErrorAction Stop; Write-Output "⚠ 已终止进程 PID=${pid}"`;
      } else {
        cmd = force
          ? `$procs = Get-Process -Name '${psEscape(name!)}' -ErrorAction Stop; $count = $procs.Count; Stop-Process -Name '${psEscape(name!)}' -Force -ErrorAction Stop; Write-Output "⚠ 已强制终止 $count 个 '${psEscape(name!)}' 进程"`
          : `$procs = Get-Process -Name '${psEscape(name!)}' -ErrorAction Stop; $count = $procs.Count; Stop-Process -Name '${psEscape(name!)}' -ErrorAction Stop; Write-Output "⚠ 已终止 $count 个 '${psEscape(name!)}' 进程"`;
      }

      const result = await executePowerShell(cmd, 15_000);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to kill process"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `process_kill failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 26. system_info ───────────────────────────────────────────

server.tool(
  "system_info",
  "Get comprehensive system information including CPU, memory, disk, network, OS version, and battery status.",
  {
    category: z
      .enum(["all", "cpu", "memory", "disk", "network", "os", "battery"])
      .optional()
      .default("all")
      .describe("Information category to retrieve, default 'all'"),
  },
  async ({ category }) => {
    log("INFO", `system_info category=${category}`);
    try {
      const sections: string[] = [];

      if (category === "all" || category === "os") {
        sections.push(`
Write-Output "=== OS ==="
$os = Get-CimInstance Win32_OperatingSystem
Write-Output "Name: $($os.Caption)"
Write-Output "Version: $($os.Version)"
Write-Output "Build: $($os.BuildNumber)"
Write-Output "Architecture: $($os.OSArchitecture)"
Write-Output "Install Date: $($os.InstallDate)"
Write-Output "Last Boot: $($os.LastBootUpTime)"
Write-Output "Computer: $($env:COMPUTERNAME)"
Write-Output "User: $($env:USERNAME)"
`);
      }

      if (category === "all" || category === "cpu") {
        sections.push(`
Write-Output "=== CPU ==="
$cpu = Get-CimInstance Win32_Processor
Write-Output "Name: $($cpu.Name)"
Write-Output "Cores: $($cpu.NumberOfCores) / Threads: $($cpu.NumberOfLogicalProcessors)"
Write-Output "Max Clock: $($cpu.MaxClockSpeed) MHz"
$cpuLoad = (Get-CimInstance Win32_Processor).LoadPercentage
Write-Output "Current Load: $cpuLoad%"
`);
      }

      if (category === "all" || category === "memory") {
        sections.push(`
Write-Output "=== Memory ==="
$os = Get-CimInstance Win32_OperatingSystem
$totalGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 2)
$freeGB = [math]::Round($os.FreePhysicalMemory / 1MB, 2)
$usedGB = [math]::Round($totalGB - $freeGB, 2)
$usedPercent = [math]::Round(($usedGB / $totalGB) * 100, 1)
Write-Output "Total: $($totalGB) GB"
Write-Output "Used: $($usedGB) GB ($usedPercent%)"
Write-Output "Free: $($freeGB) GB"
`);
      }

      if (category === "all" || category === "disk") {
        sections.push(`
Write-Output "=== Disk ==="
Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object {
  $totalGB = [math]::Round($_.Size / 1GB, 2)
  $freeGB = [math]::Round($_.FreeSpace / 1GB, 2)
  $usedGB = [math]::Round($totalGB - $freeGB, 2)
  $usedPercent = if ($totalGB -gt 0) { [math]::Round(($usedGB / $totalGB) * 100, 1) } else { 0 }
  Write-Output "$($_.DeviceID) Total: $($totalGB)GB, Used: $($usedGB)GB ($usedPercent%), Free: $($freeGB)GB"
}
`);
      }

      if (category === "all" || category === "network") {
        sections.push(`
Write-Output "=== Network ==="
Get-NetAdapter | Where-Object Status -eq Up | ForEach-Object {
  $ip = (Get-NetIPAddress -InterfaceIndex $_.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue).IPAddress
  Write-Output "$($_.Name): $($_.InterfaceDescription) - $ip - Speed: $([math]::Round($_.LinkSpeed.Replace(' Gbps','').Replace(' Mbps','') * 1, 0)) $($_.LinkSpeed -replace '[0-9. ]','')"
}
`);
      }

      if (category === "all" || category === "battery") {
        sections.push(`
Write-Output "=== Battery ==="
$battery = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue
if ($battery) {
  Write-Output "Status: $($battery.Status)"
  Write-Output "Charge: $($battery.EstimatedChargeRemaining)%"
  $runtime = $battery.EstimatedRunTime
  if ($runtime -and $runtime -lt 71582788) {
    Write-Output "Runtime: $([math]::Round($runtime / 60, 1)) hours"
  }
} else {
  Write-Output "No battery detected (desktop)"
}
`);
      }

      const cmd = sections.join("\n");
      const result = await executePowerShell(cmd, 20_000);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to get system info"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: result.stdout }],
      };
    } catch (err: any) {
      log("ERROR", `system_info failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── 27. screen_understand ──────────────────────────────────────

server.tool(
  "screen_understand",
  "Capture and analyze the current screen or active window to understand its content. Combines screenshot, UI Automation element tree, and optional OCR into a single comprehensive result. Returns a base64 screenshot image (for multimodal AI analysis) along with structured UI element data and OCR text. Use this when the user asks about what's on screen, what a button/dialog means, or needs help understanding a UI. ⚠ Requires user authorization to access screen content.",
  {
    target: z
      .enum(["active_window", "screen", "region"])
      .optional()
      .default("active_window")
      .describe(
        "What to capture: 'active_window' for the focused window, 'screen' for entire primary screen, 'region' for a custom rectangle.",
      ),
    question: z
      .string()
      .optional()
      .describe(
        "The user's question about the screen content, e.g. 'What does this dialog mean?' or 'What is this button for?'. Included in the result for downstream AI reasoning.",
      ),
    regionX: z
      .number()
      .optional()
      .describe(
        "Region X coordinate in screen pixels (only for target='region')",
      ),
    regionY: z
      .number()
      .optional()
      .describe(
        "Region Y coordinate in screen pixels (only for target='region')",
      ),
    regionWidth: z
      .number()
      .optional()
      .describe("Region width in pixels (only for target='region')"),
    regionHeight: z
      .number()
      .optional()
      .describe("Region height in pixels (only for target='region')"),
    enableOcr: z
      .boolean()
      .optional()
      .default(true)
      .describe(
        "Whether to run Tesseract OCR to extract visible text. Set false to skip OCR (faster).",
      ),
    enableUia: z
      .boolean()
      .optional()
      .default(true)
      .describe(
        "Whether to collect UI Automation element tree. Set false to skip UIA inspection.",
      ),
    ocrLang: z
      .string()
      .optional()
      .default("chi_sim+eng")
      .describe("Tesseract language(s) for OCR, e.g. chi_sim+eng"),
    uiaMaxDepth: z
      .number()
      .int()
      .min(1)
      .max(8)
      .optional()
      .default(3)
      .describe("Maximum depth of UI element tree, default 3"),
    uiaMaxElements: z
      .number()
      .int()
      .min(10)
      .max(300)
      .optional()
      .default(100)
      .describe("Maximum number of UI elements to return, default 100"),
    monitor: z
      .number()
      .optional()
      .describe(
        "Monitor index (0-based) for target='screen'. Omit for primary screen.",
      ),
  },
  async ({
    target,
    question,
    regionX,
    regionY,
    regionWidth,
    regionHeight,
    enableOcr,
    enableUia,
    ocrLang,
    uiaMaxDepth,
    uiaMaxElements,
    monitor,
  }) => {
    log(
      "INFO",
      `screen_understand target=${target} question=${question?.slice(0, 50)} enableOcr=${enableOcr} enableUia=${enableUia}`,
    );

    let tempDir: string | null = null;

    try {
      // ── Step 1: Take screenshot ──
      tempDir = await mkdtemp(path.join(os.tmpdir(), "aichat-su-"));
      const screenshotPath = path.join(tempDir, "capture.png");
      const escapedPath = psEscape(screenshotPath);

      let screenshotCmd: string;
      let windowInfoCmd: string;

      if (target === "region") {
        if (
          regionX == null ||
          regionY == null ||
          regionWidth == null ||
          regionHeight == null
        ) {
          return {
            content: [
              {
                type: "text" as const,
                text: "Error: target='region' requires regionX, regionY, regionWidth, regionHeight parameters",
              },
            ],
            isError: true,
          };
        }
        screenshotCmd = `
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$bmp = New-Object System.Drawing.Bitmap(${regionWidth}, ${regionHeight})
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen(${regionX}, ${regionY}, 0, 0, (New-Object System.Drawing.Size(${regionWidth}, ${regionHeight})))
$bmp.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
`;
        windowInfoCmd = `
Write-Output "WINDOW_INFO:region|${regionX},${regionY},${regionWidth},${regionHeight}|Region capture|0"
`;
      } else if (target === "active_window") {
        screenshotCmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Drawing;
using System.Text;
public class WinCaptureHelper {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);
}
"@
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$hwnd = [WinCaptureHelper]::GetForegroundWindow()
$rect = New-Object WinCaptureHelper+RECT
[WinCaptureHelper]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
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

# Get window info
$titleBuf = New-Object System.Text.StringBuilder 512
[WinCaptureHelper]::GetWindowText($hwnd, $titleBuf, 512) | Out-Null
$classBuf = New-Object System.Text.StringBuilder 256
[WinCaptureHelper]::GetClassName($hwnd, $classBuf, 256) | Out-Null
$pid = 0
[WinCaptureHelper]::GetWindowThreadProcessId($hwnd, [ref]$pid) | Out-Null
$procName = ""
try { $procName = (Get-Process -Id $pid -ErrorAction SilentlyContinue).ProcessName } catch {}
`;
        windowInfoCmd = `
Write-Output "WINDOW_INFO:$($titleBuf.ToString())|$($rect.Left),$($rect.Top),$($width),$($height)|$procName|$pid|$($classBuf.ToString())"
`;
      } else {
        // full screen
        const screenSelector =
          monitor !== undefined
            ? `$screen = [System.Windows.Forms.Screen]::AllScreens[${monitor}].Bounds`
            : `$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds`;
        screenshotCmd = `
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
${screenSelector}
$bmp = New-Object System.Drawing.Bitmap($screen.Width, $screen.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($screen.Location, [System.Drawing.Point]::Empty, $screen.Size)
$bmp.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
`;
        windowInfoCmd = `
Write-Output "WINDOW_INFO:Full Screen|$($screen.X),$($screen.Y),$($screen.Width),$($screen.Height)|screen|0"
`;
      }

      const captureResult = await executePowerShell(
        screenshotCmd + windowInfoCmd,
        DEFAULT_TIMEOUT,
      );
      if (captureResult.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error capturing screen: ${captureResult.stderr || "Screenshot failed"}`,
            },
          ],
          isError: true,
        };
      }

      // Parse window info
      const windowInfoLine = captureResult.stdout
        .split(/\r?\n/)
        .find((l) => l.startsWith("WINDOW_INFO:"));
      const windowInfoParts = windowInfoLine
        ? windowInfoLine.replace("WINDOW_INFO:", "").split("|")
        : [];
      const windowInfo = {
        title: windowInfoParts[0] || "Unknown",
        bounds: windowInfoParts[1] || "",
        processName: windowInfoParts[2] || "",
        pid: parseInt(windowInfoParts[3] || "0", 10),
        className: windowInfoParts[4] || "",
      };

      // Read screenshot as base64
      const imageBuffer = await readFile(screenshotPath);
      const base64Image = imageBuffer.toString("base64");

      // ── Step 2: UI Automation (parallel with OCR) ──
      const tasks: Promise<any>[] = [];

      // UIA task
      let uiaResult: string | null = null as string | null;
      if (enableUia && target !== "region") {
        const uiaPidClause =
          target === "active_window" && windowInfo.pid > 0
            ? `$proc = Get-Process -Id ${windowInfo.pid} -ErrorAction Stop; $hwnd = $proc.MainWindowHandle`
            : `$hwnd = [UiaHelper2]::GetForegroundWindow()`;

        const uiaCmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class UiaHelper2 {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
}
"@
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

${uiaPidClause}
if ($hwnd -eq [IntPtr]::Zero) {
  Write-Output "UIA_ERROR:No valid window handle"
  exit 0
}

$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$count = 0
$maxCount = ${uiaMaxElements}
$maxD = ${uiaMaxDepth}

function Get-UiaTree2 {
  param($element, $depth)
  if ($depth -gt $maxD -or $script:count -ge $maxCount) { return $null }
  $script:count++

  $current = $element.Current
  $rect = $current.BoundingRectangle
  $node = [ordered]@{
    name = $current.Name
    type = $current.ControlType.ProgrammaticName -replace 'ControlType\\.', ''
    automationId = $current.AutomationId
    isEnabled = $current.IsEnabled
  }
  if ($rect.Width -gt 0 -and $rect.Height -gt 0) {
    $node.bounds = @{
      x = [int]$rect.X; y = [int]$rect.Y
      w = [int]$rect.Width; h = [int]$rect.Height
      cx = [int]($rect.X + $rect.Width / 2)
      cy = [int]($rect.Y + $rect.Height / 2)
    }
  }

  $children = @()
  $child = $walker.GetFirstChild($element)
  while ($child -ne $null -and $script:count -lt $maxCount) {
    $childNode = Get-UiaTree2 -element $child -depth ($depth + 1)
    if ($childNode) { $children += $childNode }
    $child = $walker.GetNextSibling($child)
  }
  if ($children.Count -gt 0) { $node.children = $children }
  return $node
}

$tree = Get-UiaTree2 -element $root -depth 0
$uiaOutput = @{
  elements = $script:count
  truncated = $script:count -ge $maxCount
  tree = $tree
} | ConvertTo-Json -Depth 20 -Compress
Write-Output "UIA_DATA:$uiaOutput"
`;
        tasks.push(
          executePowerShell(uiaCmd, 20_000)
            .then((r) => {
              const dataLine = r.stdout
                .split(/\r?\n/)
                .find((l: string) => l.startsWith("UIA_DATA:"));
              if (dataLine) {
                uiaResult = dataLine.replace("UIA_DATA:", "");
              } else if (r.stdout.includes("UIA_ERROR:")) {
                uiaResult = JSON.stringify({ error: r.stdout });
              }
            })
            .catch((e) => {
              log("WARN", `UIA collection failed: ${e.message}`);
            }),
        );
      }

      // OCR task
      let ocrText: string | null = null as string | null;
      let ocrWordCount = 0;
      if (enableOcr) {
        tasks.push(
          runTesseractOcr(screenshotPath, { lang: ocrLang, psm: 6 })
            .then(({ fullText, words }) => {
              ocrText = fullText;
              ocrWordCount = words.length;
            })
            .catch((e) => {
              log("WARN", `OCR failed (non-fatal): ${e.message}`);
              ocrText = `[OCR unavailable: ${e.message}]`;
            }),
        );
      }

      // Wait for parallel tasks
      await Promise.all(tasks);

      // ── Step 3: Assemble result ──
      const contextParts: string[] = [];

      contextParts.push(`## Screen Understanding Result`);
      contextParts.push(``);
      contextParts.push(`### Window Info`);
      contextParts.push(`- Title: ${windowInfo.title}`);
      contextParts.push(
        `- Process: ${windowInfo.processName} (PID: ${windowInfo.pid})`,
      );
      contextParts.push(`- Class: ${windowInfo.className}`);
      contextParts.push(`- Bounds: ${windowInfo.bounds}`);
      contextParts.push(`- Capture Target: ${target}`);

      if (question) {
        contextParts.push(``);
        contextParts.push(`### User Question`);
        contextParts.push(question);
      }

      if (ocrText !== null) {
        contextParts.push(``);
        contextParts.push(`### OCR Extracted Text (${ocrWordCount} words)`);
        contextParts.push(ocrText.slice(0, 5000));
        if (ocrText.length > 5000) {
          contextParts.push(`... (truncated, total ${ocrText.length} chars)`);
        }
      }

      if (uiaResult !== null) {
        contextParts.push(``);
        contextParts.push(`### UI Automation Element Tree`);
        // Limit UIA JSON output size
        const uiaStr =
          uiaResult.length > 15000
            ? uiaResult.slice(0, 15000) + "..."
            : uiaResult;
        contextParts.push(uiaStr);
      }

      contextParts.push(``);
      contextParts.push(`### Instructions for AI`);
      contextParts.push(
        `A screenshot image is attached above. Use it together with the OCR text and UI element tree to answer the user's question. ` +
          `Focus on what is visible on screen. Identify UI elements, dialogs, buttons, text, and images. ` +
          `If the user asked about a specific element, locate it using both the screenshot and the UI tree data.`,
      );

      const contentParts: Array<
        | { type: "text"; text: string }
        | { type: "image"; data: string; mimeType: string }
      > = [
        { type: "image" as const, data: base64Image, mimeType: "image/png" },
        { type: "text" as const, text: contextParts.join("\n") },
      ];

      return { content: contentParts };
    } catch (err: any) {
      log("ERROR", `screen_understand failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    } finally {
      if (tempDir) {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  },
);

// ─── 28. ui_element_at ─────────────────────────────────────────

server.tool(
  "ui_element_at",
  "Get detailed UI Automation information about the element at a specific screen coordinate. Returns the element's name, type, value, description, supported patterns, and parent chain. Useful to identify what a specific button, label, or control does.",
  {
    x: z.number().describe("Screen X coordinate to inspect"),
    y: z.number().describe("Screen Y coordinate to inspect"),
    includeParents: z
      .boolean()
      .optional()
      .default(true)
      .describe(
        "Whether to include parent element chain for context, default true",
      ),
    maxParents: z
      .number()
      .int()
      .min(0)
      .max(10)
      .optional()
      .default(3)
      .describe("Maximum number of parent elements to include, default 3"),
  },
  async ({ x, y, includeParents, maxParents }) => {
    log("INFO", `ui_element_at x=${x} y=${y} includeParents=${includeParents}`);
    try {
      const cmd = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
    Add-Type -AssemblyName WindowsBase

try {
  $point = New-Object System.Windows.Point(${x}, ${y})
  $element = [System.Windows.Automation.AutomationElement]::FromPoint($point)
} catch {
  Write-Error "No UI element found at (${x}, ${y}): $_"
  exit 1
}

$c = $element.Current
$rect = $c.BoundingRectangle

# Get supported patterns and current values
$patterns = @()
$valueInfo = @{}
try {
  $supported = $element.GetSupportedPatterns()
  foreach ($p in $supported) {
    $patternName = $p.ProgrammaticName -replace 'Pattern$', ''
    $patterns += $patternName

    # Try to get value from common patterns
    switch ($patternName) {
      'Value' {
        try {
          $vp = $element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
          $valueInfo.value = $vp.Current.Value
          $valueInfo.isReadOnly = $vp.Current.IsReadOnly
        } catch {}
      }
      'Toggle' {
        try {
          $tp = $element.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
          $valueInfo.toggleState = $tp.Current.ToggleState.ToString()
        } catch {}
      }
      'RangeValue' {
        try {
          $rp = $element.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern)
          $valueInfo.rangeValue = $rp.Current.Value
          $valueInfo.rangeMin = $rp.Current.Minimum
          $valueInfo.rangeMax = $rp.Current.Maximum
        } catch {}
      }
      'Selection' {
        try {
          $sp = $element.GetCurrentPattern([System.Windows.Automation.SelectionPattern]::Pattern)
          $selected = $sp.Current.GetSelection()
          $valueInfo.selectedItems = @($selected | ForEach-Object { $_.Current.Name })
        } catch {}
      }
    }
  }
} catch {}

$result = [ordered]@{
  name = $c.Name
  type = $c.ControlType.ProgrammaticName -replace 'ControlType\\.', ''
  automationId = $c.AutomationId
  className = $c.ClassName
  isEnabled = $c.IsEnabled
  isKeyboardFocusable = $c.IsKeyboardFocusable
  hasKeyboardFocus = $c.HasKeyboardFocus
  helpText = $c.HelpText
  itemType = $c.ItemType
  accessKey = $c.AccessKey
  acceleratorKey = $c.AcceleratorKey
  processId = $c.ProcessId
  bounds = @{
    x = [int]$rect.X; y = [int]$rect.Y
    width = [int]$rect.Width; height = [int]$rect.Height
    centerX = [int]($rect.X + $rect.Width / 2)
    centerY = [int]($rect.Y + $rect.Height / 2)
  }
  patterns = $patterns
}

if ($valueInfo.Count -gt 0) {
  $result.currentValues = $valueInfo
}

# Parent chain
${
  includeParents
    ? `
$parentChain = @()
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$parent = $walker.GetParent($element)
$parentCount = 0
while ($parent -ne $null -and $parentCount -lt ${maxParents}) {
  $pc = $parent.Current
  $pr = $pc.BoundingRectangle
  $parentChain += [ordered]@{
    name = $pc.Name
    type = $pc.ControlType.ProgrammaticName -replace 'ControlType\\.', ''
    automationId = $pc.AutomationId
    bounds = @{ x = [int]$pr.X; y = [int]$pr.Y; w = [int]$pr.Width; h = [int]$pr.Height }
  }
  $parent = $walker.GetParent($parent)
  $parentCount++
}
if ($parentChain.Count -gt 0) { $result.parentChain = $parentChain }
`
    : ""
}

$result | ConvertTo-Json -Depth 10 -Compress
`;

      const result = await executePowerShell(cmd, 15_000);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || "Failed to inspect element at coordinates"}`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: truncate(result.stdout) }],
      };
    } catch (err: any) {
      log("ERROR", `ui_element_at failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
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
