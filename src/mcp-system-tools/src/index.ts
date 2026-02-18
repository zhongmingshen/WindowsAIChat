import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { spawn } from "child_process";
import { mkdir, writeFile } from "fs/promises";
import path from "path";

function log(level: "INFO" | "WARN" | "ERROR", message: string) {
  console.error(
    `[${new Date().toISOString()}] [${level}] [mcp-system-tools] ${message}`,
  );
}

process.on("uncaughtException", (err) => {
  log("ERROR", `uncaughtException: ${err.stack || err.message}`);
});
process.on("unhandledRejection", (reason) => {
  log("ERROR", `unhandledRejection: ${String(reason)}`);
});

const MAX_OUTPUT = 100_000;

const MAX_SCHTASKS_TR_LEN = 261;

function sanitizeFileSegment(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_");
}

async function buildTaskCommand(
  command: string,
  taskName: string,
): Promise<{ runCommand: string; note?: string }> {
  if (command.length <= MAX_SCHTASKS_TR_LEN) {
    return { runCommand: command };
  }

  const scriptDir = "C:\\Users\\Public\\AIChatScripts";
  await mkdir(scriptDir, { recursive: true });

  const fileName = `${sanitizeFileSegment(taskName)}_${Date.now()}.cmd`;
  const scriptPath = path.join(scriptDir, fileName);
  const scriptContent = `@echo off\r\n${command}\r\n`;
  await writeFile(scriptPath, scriptContent, { encoding: "utf8" });

  return {
    runCommand: `cmd.exe /c "${scriptPath}"`,
    note: `Original command length ${command.length} exceeds /TR limit 261. Wrapped via: ${scriptPath}`,
  };
}

async function normalizePowerShellInlineCommand(
  command: string,
  taskName: string,
): Promise<{ command: string; note?: string }> {
  const inlineMatch = command.match(
    /^\s*(powershell(?:\.exe)?)(?:\s+(.*?))?\s+-Command\s+"([\s\S]*)"\s*$/i,
  );
  if (!inlineMatch) {
    return { command };
  }

  const exe = inlineMatch[1] || "powershell.exe";
  const beforeCommandArgs = (inlineMatch[2] || "").trim();
  const inlineScriptRaw = (inlineMatch[3] || "").trim();
  const inlineScript = inlineScriptRaw.replace(/\\"/g, '"');

  const scriptDir = "C:\\Users\\Public\\AIChatScripts";
  await mkdir(scriptDir, { recursive: true });

  const scriptName = `${sanitizeFileSegment(taskName)}_${Date.now()}.ps1`;
  const scriptPath = path.join(scriptDir, scriptName);
  await writeFile(scriptPath, `${inlineScript}\r\n`, { encoding: "utf8" });

  const hasExecutionPolicy = /-ExecutionPolicy\s+/i.test(beforeCommandArgs);
  const policyArg = hasExecutionPolicy ? "" : " -ExecutionPolicy Bypass";
  const prefix = beforeCommandArgs ? ` ${beforeCommandArgs}` : "";
  const converted = `${exe}${prefix}${policyArg} -File "${scriptPath}"`;

  return {
    command: converted,
    note: `Detected inline PowerShell -Command. Converted to script file: ${scriptPath}`,
  };
}

function truncateOutput(text: string): string {
  if (text.length <= MAX_OUTPUT) return text;
  return `${text.slice(0, MAX_OUTPUT)}\n... (output truncated to 100KB)`;
}

// ─── PowerShell Runner ──────────────────────────────────────────

function runPowerShell(
  command: string,
  timeoutMs = 30000,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );

    let stdout = "";
    let stderr = "";
    let killed = false;

    const timer = setTimeout(() => {
      killed = true;
      proc.kill("SIGKILL");
      reject(new Error(`PowerShell command timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.length > MAX_OUTPUT) {
        stdout = stdout.slice(0, MAX_OUTPUT);
      }
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > MAX_OUTPUT) {
        stderr = stderr.slice(0, MAX_OUTPUT);
      }
    });

    proc.on("close", (code) => {
      clearTimeout(timer);
      if (!killed) {
        resolve({
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          exitCode: code ?? 1,
        });
      }
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      if (!killed) reject(err);
    });
  });
}

function runProcess(
  file: string,
  args: string[],
  timeoutMs = 30000,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(file, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let killed = false;

    const timer = setTimeout(() => {
      killed = true;
      proc.kill("SIGKILL");
      reject(new Error(`${file} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.length > MAX_OUTPUT) {
        stdout = stdout.slice(0, MAX_OUTPUT);
      }
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > MAX_OUTPUT) {
        stderr = stderr.slice(0, MAX_OUTPUT);
      }
    });

    proc.on("close", (code) => {
      clearTimeout(timer);
      if (!killed) {
        resolve({
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          exitCode: code ?? 1,
        });
      }
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      if (!killed) reject(err);
    });
  });
}

// ─── MCP Server ─────────────────────────────────────────────────

const server = new McpServer({
  name: "mcp-system-tools",
  version: "1.0.0",
});

// ─── schedule_task ──────────────────────────────────────────────

server.tool(
  "schedule_task",
  "Create, modify, or delete a Windows scheduled task. Uses schtasks.exe under the hood.",
  {
    action: z
      .enum(["create", "delete", "enable", "disable", "run"])
      .describe(
        "'create': create a new scheduled task. 'delete': remove a task. 'enable'/'disable': toggle. 'run': run immediately.",
      ),
    name: z
      .string()
      .describe(
        "Task name (e.g. 'MyBackup'). Will be created under \\AIChat\\ folder.",
      ),
    command: z
      .string()
      .optional()
      .describe(
        "Command/program to execute (required for 'create'). E.g. 'notepad.exe' or 'powershell.exe -File C:\\script.ps1'.",
      ),
    schedule: z
      .enum(["once", "daily", "weekly", "monthly", "hourly", "minute"])
      .optional()
      .describe("Schedule frequency (required for 'create')."),
    startTime: z
      .string()
      .optional()
      .describe(
        "Start time in HH:mm format (e.g. '09:00'). Required for 'create' with daily/weekly/monthly.",
      ),
    startDate: z
      .string()
      .optional()
      .describe(
        "Start date in yyyy/MM/dd format (e.g. '2026/03/01'). For 'once' schedule.",
      ),
    interval: z
      .number()
      .optional()
      .describe(
        "Interval in minutes (for 'minute' schedule) or hours (for 'hourly' schedule). Default: 1.",
      ),
    daysOfWeek: z
      .string()
      .optional()
      .describe(
        "Days of week for 'weekly' schedule. Comma-separated: MON,TUE,WED,THU,FRI,SAT,SUN.",
      ),
    description: z.string().optional().describe("Task description."),
  },
  async ({
    action,
    name,
    command,
    schedule,
    startTime,
    startDate,
    interval,
    daysOfWeek,
    description,
  }) => {
    log("INFO", `schedule_task action=${action} name=${name}`);
    try {
      const taskPath = `\\AIChat\\${name}`;

      if (action === "create") {
        if (!command) {
          return {
            content: [
              {
                type: "text" as const,
                text: "Error: 'command' is required for create action.",
              },
            ],
            isError: true,
          };
        }
        if (!schedule) {
          return {
            content: [
              {
                type: "text" as const,
                text: "Error: 'schedule' is required for create action.",
              },
            ],
            isError: true,
          };
        }

        const normalized = await normalizePowerShellInlineCommand(
          command,
          name,
        );
        const prepared = await buildTaskCommand(normalized.command, name);

        // Build schtasks argument list (avoid manual quote escaping)
        const args: string[] = [
          "/Create",
          "/TN",
          taskPath,
          "/TR",
          prepared.runCommand,
          "/IT", // run in interactive user session (important for audible TTS)
          "/F", // force overwrite
        ];

        switch (schedule) {
          case "once":
            args.push("/SC", "ONCE");
            if (startTime) args.push("/ST", startTime);
            if (startDate) args.push("/SD", startDate);
            break;
          case "daily":
            args.push("/SC", "DAILY");
            if (startTime) args.push("/ST", startTime);
            break;
          case "weekly":
            args.push("/SC", "WEEKLY");
            if (startTime) args.push("/ST", startTime);
            if (daysOfWeek) args.push("/D", daysOfWeek);
            break;
          case "monthly":
            args.push("/SC", "MONTHLY");
            if (startTime) args.push("/ST", startTime);
            break;
          case "hourly":
            args.push("/SC", "HOURLY");
            if (interval) args.push("/MO", String(interval));
            if (startTime) args.push("/ST", startTime);
            break;
          case "minute":
            args.push("/SC", "MINUTE");
            args.push("/MO", String(interval || 1));
            break;
        }

        const result = await runProcess("schtasks.exe", args, 15000);

        let output = result.stdout || result.stderr;
        if (normalized.note) {
          output = `${normalized.note}\n${output}`;
        }
        if (prepared.note) {
          output = `${prepared.note}\n${output}`;
        }
        // Post-configure task metadata/settings and return runtime diagnostics
        const escapedDesc = (description || "").replace(/'/g, "''");
        const tuneCmd = `
$task = Get-ScheduledTask -TaskPath '\\AIChat\\' -TaskName '${name}' -ErrorAction SilentlyContinue
if ($task) {
  if ('${escapedDesc}' -ne '') { $task.Description = '${escapedDesc}' }
  if ($task.Settings) { $task.Settings.StartWhenAvailable = $true }
  Set-ScheduledTask -InputObject $task | Out-Null
  $info = Get-ScheduledTaskInfo -TaskPath '\\AIChat\\' -TaskName '${name}' -ErrorAction SilentlyContinue
  if ($info) {
    Write-Output "StartWhenAvailable set."
    Write-Output ("NextRunTime={0}" -f $info.NextRunTime)
    Write-Output ("LastRunTime={0}" -f $info.LastRunTime)
    Write-Output ("LastTaskResult={0}" -f $info.LastTaskResult)
  }
}
`;
        const tuneResult = await runPowerShell(tuneCmd, 12000);
        if (tuneResult.stdout) {
          output += `\n${tuneResult.stdout}`;
        }

        return {
          content: [
            {
              type: "text" as const,
              text: truncateOutput(
                `Task '${taskPath}' ${result.exitCode === 0 ? "created successfully" : "creation failed"}.\n${output}`,
              ),
            },
          ],
          isError: result.exitCode !== 0,
        };
      }

      if (action === "delete") {
        const result = await runProcess(
          "schtasks.exe",
          ["/Delete", "/TN", taskPath, "/F"],
          10000,
        );
        return {
          content: [
            {
              type: "text" as const,
              text:
                result.exitCode === 0
                  ? `Task '${taskPath}' deleted.`
                  : `Failed to delete task: ${result.stdout || result.stderr}`,
            },
          ],
          isError: result.exitCode !== 0,
        };
      }

      if (action === "enable") {
        const result = await runProcess(
          "schtasks.exe",
          ["/Change", "/TN", taskPath, "/ENABLE"],
          10000,
        );
        return {
          content: [
            {
              type: "text" as const,
              text:
                result.exitCode === 0
                  ? `Task '${taskPath}' enabled.`
                  : `Failed: ${result.stdout || result.stderr}`,
            },
          ],
          isError: result.exitCode !== 0,
        };
      }

      if (action === "disable") {
        const result = await runProcess(
          "schtasks.exe",
          ["/Change", "/TN", taskPath, "/DISABLE"],
          10000,
        );
        return {
          content: [
            {
              type: "text" as const,
              text:
                result.exitCode === 0
                  ? `Task '${taskPath}' disabled.`
                  : `Failed: ${result.stdout || result.stderr}`,
            },
          ],
          isError: result.exitCode !== 0,
        };
      }

      if (action === "run") {
        const result = await runProcess(
          "schtasks.exe",
          ["/Run", "/TN", taskPath],
          10000,
        );
        return {
          content: [
            {
              type: "text" as const,
              text:
                result.exitCode === 0
                  ? `Task '${taskPath}' triggered.`
                  : `Failed: ${result.stdout || result.stderr}`,
            },
          ],
          isError: result.exitCode !== 0,
        };
      }

      return {
        content: [{ type: "text" as const, text: `Unknown action: ${action}` }],
        isError: true,
      };
    } catch (err: any) {
      log("ERROR", `schedule_task failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── schedule_list ──────────────────────────────────────────────

server.tool(
  "schedule_list",
  "List scheduled tasks. By default lists only tasks under the \\AIChat\\ folder, or all tasks if 'all' is true.",
  {
    all: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "If true, list all system scheduled tasks. Default: only AIChat tasks.",
      ),
    format: z
      .enum(["table", "json"])
      .optional()
      .default("table")
      .describe("Output format: 'table' (human-readable) or 'json'."),
    filter: z
      .string()
      .optional()
      .describe("Filter task names containing this string (case-insensitive)."),
  },
  async ({ all, format, filter }) => {
    log("INFO", `schedule_list all=${all} format=${format}`);
    try {
      let cmd: string;
      if (all) {
        cmd = `Get-ScheduledTask | ForEach-Object { $t = $_; $i = Get-ScheduledTaskInfo -TaskName $t.TaskName -TaskPath $t.TaskPath -ErrorAction SilentlyContinue; [PSCustomObject]@{ TaskPath = $t.TaskPath; TaskName = $t.TaskName; State = $t.State; NextRunTime = if($i){$i.NextRunTime}else{$null}; LastRunTime = if($i){$i.LastRunTime}else{$null}; LastTaskResult = if($i){$i.LastTaskResult}else{$null}; Description = $t.Description } } | ConvertTo-Json -Compress`;
      } else {
        cmd = `Get-ScheduledTask -TaskPath '\\AIChat\\*' -ErrorAction SilentlyContinue | ForEach-Object { $t = $_; $i = Get-ScheduledTaskInfo -TaskName $t.TaskName -TaskPath $t.TaskPath -ErrorAction SilentlyContinue; [PSCustomObject]@{ TaskPath = $t.TaskPath; TaskName = $t.TaskName; State = $t.State; NextRunTime = if($i){$i.NextRunTime}else{$null}; LastRunTime = if($i){$i.LastRunTime}else{$null}; LastTaskResult = if($i){$i.LastTaskResult}else{$null}; Description = $t.Description } } | ConvertTo-Json -Compress`;
      }

      const result = await runPowerShell(cmd, 15000);

      if (result.exitCode !== 0 && result.stderr) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error listing tasks: ${result.stderr}`,
            },
          ],
          isError: true,
        };
      }

      if (!result.stdout || result.stdout === "") {
        return {
          content: [
            {
              type: "text" as const,
              text: all
                ? "No scheduled tasks found."
                : "No AIChat scheduled tasks found. Use schedule_task to create one, or set all=true to see all tasks.",
            },
          ],
        };
      }

      let tasks: any[];
      try {
        const parsed = JSON.parse(result.stdout);
        tasks = Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        return {
          content: [
            { type: "text" as const, text: truncateOutput(result.stdout) },
          ],
        };
      }

      // Apply filter
      if (filter) {
        const lowerFilter = filter.toLowerCase();
        tasks = tasks.filter(
          (t: any) =>
            t.TaskName?.toLowerCase().includes(lowerFilter) ||
            t.Description?.toLowerCase().includes(lowerFilter),
        );
      }

      if (format === "json") {
        return {
          content: [
            {
              type: "text" as const,
              text: truncateOutput(JSON.stringify(tasks, null, 2)),
            },
          ],
        };
      }

      // Table format
      if (tasks.length === 0) {
        return {
          content: [
            { type: "text" as const, text: "No tasks match the filter." },
          ],
        };
      }

      const lines = tasks.map(
        (t: any) =>
          `${t.TaskPath || ""}${t.TaskName || ""} | State: ${t.State || "Unknown"} | Next: ${t.NextRunTime || "N/A"} | Last: ${t.LastRunTime || "N/A"} | LastResult: ${t.LastTaskResult ?? "N/A"} | ${t.Description || ""}`,
      );
      return {
        content: [
          {
            type: "text" as const,
            text: truncateOutput(
              `Found ${tasks.length} task(s):\n${lines.join("\n")}`,
            ),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `schedule_list failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── audio_volume ───────────────────────────────────────────────

server.tool(
  "audio_volume",
  "Get or set the system audio volume, or mute/unmute. Uses Windows Core Audio API via PowerShell.",
  {
    action: z
      .enum(["get", "set", "mute", "unmute", "toggle_mute"])
      .describe(
        "'get': return current volume and mute state. 'set': set volume level. 'mute'/'unmute'/'toggle_mute': control mute.",
      ),
    level: z
      .number()
      .optional()
      .describe(
        "Volume level (0-100) for 'set' action. Values outside range are clamped.",
      ),
  },
  async ({ action, level }) => {
    log("INFO", `audio_volume action=${action} level=${level}`);
    try {
      // Core Audio API via PowerShell
      const coreAudioSetup = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public enum EDataFlow {
  eRender,
  eCapture,
  eAll,
  EDataFlow_enum_count
}

public enum ERole {
  eConsole,
  eMultimedia,
  eCommunications,
  ERole_enum_count
}

[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioEndpointVolume {
  int RegisterControlChangeNotify(IntPtr pNotify);
  int UnregisterControlChangeNotify(IntPtr pNotify);
  int GetChannelCount(out uint channelCount);
  int SetMasterVolumeLevel(float levelDB, Guid eventContext);
    int SetMasterVolumeLevelScalar(float fLevel, System.Guid pguidEventContext);
  int GetMasterVolumeLevel(out float levelDB);
    int GetMasterVolumeLevelScalar(out float pfLevel);
  int SetChannelVolumeLevel(uint channelNumber, float levelDB, Guid eventContext);
  int SetChannelVolumeLevelScalar(uint channelNumber, float level, Guid eventContext);
  int GetChannelVolumeLevel(uint channelNumber, out float levelDB);
  int GetChannelVolumeLevelScalar(uint channelNumber, out float level);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, System.Guid pguidEventContext);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
  int GetVolumeStepInfo(out uint step, out uint stepCount);
  int VolumeStepUp(Guid eventContext);
  int VolumeStepDown(Guid eventContext);
  int QueryHardwareSupport(out uint hardwareSupportMask);
  int GetVolumeRange(out float volumeMindB, out float volumeMaxdB, out float volumeIncrementdB);
}

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDevice {
  int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.Interface)] out IAudioEndpointVolume ppInterface);
}

[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceEnumerator {
  int NotImpl1();
  int GetDefaultAudioEndpoint(EDataFlow dataFlow, ERole role, out IMMDevice ppDevice);
}

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
public class MMDeviceEnumeratorComObject { }

public class AudioManager {
    public static IAudioEndpointVolume GetVolumeObject() {
        var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
        IMMDevice device;
    Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(EDataFlow.eRender, ERole.eMultimedia, out device));
        Guid iid = typeof(IAudioEndpointVolume).GUID;
    IAudioEndpointVolume obj;
    Marshal.ThrowExceptionForHR(device.Activate(ref iid, 23, IntPtr.Zero, out obj));
    return obj;
    }

    public static float GetVolume() {
        var vol = GetVolumeObject();
        float level;
    Marshal.ThrowExceptionForHR(vol.GetMasterVolumeLevelScalar(out level));
        return level;
    }

    public static void SetVolume(float level) {
        var vol = GetVolumeObject();
    Marshal.ThrowExceptionForHR(vol.SetMasterVolumeLevelScalar(level, Guid.Empty));
    }

    public static bool GetMute() {
        var vol = GetVolumeObject();
        bool mute;
    Marshal.ThrowExceptionForHR(vol.GetMute(out mute));
        return mute;
    }

    public static void SetMute(bool mute) {
        var vol = GetVolumeObject();
    Marshal.ThrowExceptionForHR(vol.SetMute(mute, Guid.Empty));
    }
}
"@ -ErrorAction Stop
`;

      let psCommand: string;

      switch (action) {
        case "get":
          psCommand = `${coreAudioSetup}
$vol = [AudioManager]::GetVolume()
$muted = [AudioManager]::GetMute()
Write-Output "volume=$([Math]::Round($vol * 100))"
Write-Output "muted=$($muted.ToString())"`;
          break;

        case "set": {
          const clamped = Math.max(0, Math.min(100, level ?? 50));
          const scalar = (clamped / 100).toFixed(2);
          psCommand = `${coreAudioSetup}
[AudioManager]::SetVolume(${scalar})
$vol = [AudioManager]::GetVolume()
Write-Output "volume=$([Math]::Round($vol * 100))"`;
          break;
        }

        case "mute":
          psCommand = `${coreAudioSetup}
[AudioManager]::SetMute($true)
Write-Output "muted=True"`;
          break;

        case "unmute":
          psCommand = `${coreAudioSetup}
[AudioManager]::SetMute($false)
Write-Output "muted=False"`;
          break;

        case "toggle_mute":
          psCommand = `${coreAudioSetup}
$current = [AudioManager]::GetMute()
[AudioManager]::SetMute(!$current)
Write-Output "muted=$(!$current)"`;
          break;

        default:
          return {
            content: [
              { type: "text" as const, text: `Unknown action: ${action}` },
            ],
            isError: true,
          };
      }

      const result = await runPowerShell(psCommand, 15000);

      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || result.stdout}`,
            },
          ],
          isError: true,
        };
      }

      return {
        content: [{ type: "text" as const, text: result.stdout || "Done." }],
      };
    } catch (err: any) {
      log("ERROR", `audio_volume failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── tts_speak ──────────────────────────────────────────────────

server.tool(
  "tts_speak",
  "Convert text to speech and play it or save to a WAV file. Uses Windows SAPI SpeechSynthesizer.",
  {
    text: z.string().describe("Text to speak."),
    save: z
      .string()
      .optional()
      .describe(
        "File path to save as WAV instead of playing through speakers. E.g. 'C:\\output\\speech.wav'.",
      ),
    rate: z
      .number()
      .optional()
      .default(0)
      .describe(
        "Speech rate from -10 (slowest) to 10 (fastest). Default: 0 (normal).",
      ),
    volume: z
      .number()
      .optional()
      .default(100)
      .describe("Speech volume from 0 to 100. Default: 100."),
    voice: z
      .string()
      .optional()
      .describe(
        "Voice name to use (partial match). E.g. 'Zira' (English), 'Huihui' (Chinese). Omit for system default.",
      ),
    async: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "If true, start speaking and return immediately without waiting. Default: false (wait until done).",
      ),
  },
  async ({ text, save, rate, volume, voice, async: isAsync }) => {
    log(
      "INFO",
      `tts_speak text="${text.slice(0, 50)}..." save=${save || "<speakers>"}`,
    );
    try {
      // Escape text for PowerShell
      const escapedText = text.replace(/'/g, "''").replace(/`/g, "``");

      const clampedRate = Math.max(-10, Math.min(10, rate));
      const clampedVol = Math.max(0, Math.min(100, volume));

      let voiceSelection = "";
      if (voice) {
        voiceSelection = `
$voices = $synth.GetInstalledVoices() | Where-Object { $_.Enabled }
$match = $voices | Where-Object { $_.VoiceInfo.Name -like '*${voice.replace(/'/g, "''")}*' } | Select-Object -First 1
if ($match) { $synth.SelectVoice($match.VoiceInfo.Name) }
else { Write-Output "Warning: Voice '${voice}' not found. Using default." }`;
      }

      let outputSetup = "";
      let speakLine: string;

      if (save) {
        const escapedSavePath = save.replace(/'/g, "''");
        outputSetup = `
      $outPath = '${escapedSavePath}'
      if (-not [System.IO.Path]::IsPathRooted($outPath)) { throw "Save path must be absolute: $outPath" }
      $root = [System.IO.Path]::GetPathRoot($outPath)
      if (-not $root -or -not (Test-Path $root)) { throw "Drive or root path does not exist: $root" }
      $dir = [System.IO.Path]::GetDirectoryName($outPath)
if ($dir -and !(Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
      $synth.SetOutputToWaveFile($outPath)`;
        speakLine = `$synth.Speak('${escapedText}')
$synth.SetOutputToNull()
      if (-not (Test-Path $outPath)) { throw "Speech file was not created: $outPath" }
      $fileInfo = Get-Item $outPath
      if ($fileInfo.Length -le 0) { throw "Speech file is empty: $outPath" }
      Write-Output "Saved speech to: $outPath"
      Write-Output "File size bytes: $($fileInfo.Length)"`;
      } else if (isAsync) {
        speakLine = `$synth.SpeakAsync('${escapedText}') | Out-Null
Write-Output "Speaking asynchronously..."`;
      } else {
        speakLine = `$synth.Speak('${escapedText}')
Write-Output "Speech completed."`;
      }

      const psCommand = `
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.Rate = ${clampedRate}
$synth.Volume = ${clampedVol}
${voiceSelection}
${outputSetup}
${speakLine}
$synth.Dispose()
`;

      // TTS can take a while for long text
      const timeoutMs = save ? 60000 : Math.max(30000, text.length * 100);
      const result = await runPowerShell(psCommand, timeoutMs);

      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${result.stderr || result.stdout}`,
            },
          ],
          isError: true,
        };
      }

      return {
        content: [
          {
            type: "text" as const,
            text: result.stdout || "Done.",
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `tts_speak failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── media_player_control ───────────────────────────────────────

server.tool(
  "media_player_control",
  "Control system media playback: play/pause, next/previous track, volume up/down, mute. Simulates media keyboard keys.",
  {
    action: z
      .enum([
        "play_pause",
        "next",
        "previous",
        "volume_up",
        "volume_down",
        "mute",
      ])
      .describe("Media control action to perform."),
  },
  async ({ action }) => {
    log("INFO", `media_player_control action=${action}`);
    try {
      const keyMap: Record<string, string> = {
        play_pause: "{MEDIA_PLAY_PAUSE}",
        next: "{MEDIA_NEXT_TRACK}",
        previous: "{MEDIA_PREV_TRACK}",
        volume_up: "{VOLUME_UP}",
        volume_down: "{VOLUME_DOWN}",
        mute: "{VOLUME_MUTE}",
      };

      const key = keyMap[action];
      if (!key) {
        return {
          content: [
            { type: "text" as const, text: `Unknown action: ${action}` },
          ],
          isError: true,
        };
      }

      const psCommand = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait("${key}")
Write-Output "Sent media key: ${action}"
`;

      const result = await runPowerShell(psCommand, 10000);

      return {
        content: [
          {
            type: "text" as const,
            text: result.stdout || `Media key sent: ${action}`,
          },
        ],
        isError: result.exitCode !== 0,
      };
    } catch (err: any) {
      log("ERROR", `media_player_control failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── Main ───────────────────────────────────────────────────────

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
