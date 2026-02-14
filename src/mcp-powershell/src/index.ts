import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { spawn } from "child_process";

function log(level: "INFO" | "WARN" | "ERROR", message: string) {
  console.error(
    `[${new Date().toISOString()}] [${level}] [mcp-powershell] ${message}`,
  );
}

process.on("uncaughtException", (err) => {
  log("ERROR", `uncaughtException: ${err.stack || err.message}`);
});

process.on("unhandledRejection", (reason) => {
  log("ERROR", `unhandledRejection: ${String(reason)}`);
});

const server = new McpServer({
  name: "mcp-powershell",
  version: "1.0.0",
});

const DEFAULT_TIMEOUT = 30000; // 30 seconds
const MAX_OUTPUT = 100_000; // 100KB max output
const MIN_TIMEOUT = 10_000;
const MAX_TIMEOUT = 600_000;

interface HistoryEntry {
  id: number;
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  timestamp: string;
  durationMs: number;
}

const history: HistoryEntry[] = [];
let historyIdCounter = 1;

const commandTemplates = [
  {
    category: "maintenance",
    name: "Disk Cleanup Analysis",
    description: "Analyze recycle bin size and temporary folder usage.",
    command:
      "Get-ChildItem $env:TEMP -Recurse -ErrorAction SilentlyContinue | Measure-Object Length -Sum",
    parameters: "No parameters",
  },
  {
    category: "maintenance",
    name: "Check Windows Updates",
    description: "Check pending Windows updates quickly.",
    command:
      "(New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher().Search('IsInstalled=0').Updates.Count",
    parameters: "No parameters",
  },
  {
    category: "maintenance",
    name: "System File Checker",
    description: "Run system file integrity check.",
    command: "sfc /scannow",
    parameters: "Requires elevated PowerShell",
  },
  {
    category: "maintenance",
    name: "Defragment Drive",
    description: "Optimize drive C with verbose output.",
    command: "defrag C: /U /V",
    parameters: "Replace C: with target drive",
  },
  {
    category: "network",
    name: "Ping Test",
    description: "Test network connectivity to a host.",
    command: "Test-Connection -ComputerName {host} -Count 4",
    parameters: "host: target host name or IP",
  },
  {
    category: "network",
    name: "Port Check",
    description: "Check if remote port is reachable.",
    command: "Test-NetConnection -ComputerName {host} -Port {port}",
    parameters: "host, port",
  },
  {
    category: "network",
    name: "Flush DNS",
    description: "Clear local DNS cache.",
    command: "ipconfig /flushdns",
    parameters: "No parameters",
  },
  {
    category: "network",
    name: "IP Configuration",
    description: "Show complete network adapter configuration.",
    command: "ipconfig /all",
    parameters: "No parameters",
  },
  {
    category: "file",
    name: "Batch Rename",
    description: "Rename files by replacing part of the filename.",
    command:
      "Get-ChildItem -Path {dir} -File | Rename-Item -NewName { $_.Name -replace '{from}', '{to}' }",
    parameters: "dir, from, to",
  },
  {
    category: "file",
    name: "Find Large Files",
    description: "Find files larger than 100MB in a directory.",
    command:
      "Get-ChildItem -Path {dir} -Recurse -File | Where-Object { $_.Length -gt 100MB } | Sort-Object Length -Descending",
    parameters: "dir",
  },
  {
    category: "file",
    name: "Directory Size",
    description: "Calculate total size of a directory.",
    command:
      "(Get-ChildItem -Path {dir} -Recurse -File | Measure-Object Length -Sum).Sum / 1GB",
    parameters: "dir",
  },
  {
    category: "file",
    name: "Search File Content",
    description: "Search text content inside files.",
    command: "Get-ChildItem -Path {dir} -Recurse -File | Select-String -Pattern '{pattern}'",
    parameters: "dir, pattern",
  },
  {
    category: "process",
    name: "Find Process by Port",
    description: "Find process listening on a port.",
    command: "Get-NetTCPConnection -LocalPort {port} | Select-Object LocalPort, OwningProcess",
    parameters: "port",
  },
  {
    category: "process",
    name: "Top CPU Processes",
    description: "Get top processes by CPU usage.",
    command: "Get-Process | Sort-Object CPU -Descending | Select-Object -First 10 Name, Id, CPU",
    parameters: "No parameters",
  },
  {
    category: "process",
    name: "Top Memory Processes",
    description: "Get top processes by memory usage.",
    command:
      "Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 Name, Id, @{N='MemMB';E={[math]::Round($_.WorkingSet64/1MB,1)}}",
    parameters: "No parameters",
  },
] as const;

// ─── powershell_execute ────────────────────────────────────
server.tool(
  "powershell_execute",
  "Execute a PowerShell command or script. Returns stdout, stderr, and exit code. Use this for system operations, automation, and running programs.",
  {
    command: z.string().describe("PowerShell command or script to execute"),
    workingDirectory: z
      .string()
      .optional()
      .describe("Working directory for the command (absolute path)"),
    timeout: z
      .number()
      .optional()
      .default(DEFAULT_TIMEOUT)
      .describe(
        "Timeout in milliseconds. Tiered guidance: short commands 10000-30000, standard 30000-120000, long-running whitelist tasks up to 600000. Default 30000.",
      ),
  },
  async ({ command, workingDirectory, timeout }) => {
    const safeTimeout = normalizeTimeout(timeout);
    log(
      "INFO",
      `powershell_execute start cwd=${workingDirectory || "<default>"} timeout=${safeTimeout} cmdLen=${command.length}`,
    );
    const startedAt = Date.now();
    try {
      const result = await executePowerShell(
        command,
        workingDirectory,
        safeTimeout,
      );

      const durationMs = Date.now() - startedAt;
      appendHistory({
        command,
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        durationMs,
      });

      log(
        "INFO",
        `powershell_execute done exitCode=${result.exitCode} timedOut=${result.timedOut} stdoutLen=${result.stdout.length} stderrLen=${result.stderr.length}`,
      );

      const output = [
        `Exit Code: ${result.exitCode}`,
        result.stdout ? `\n--- STDOUT ---\n${truncate(result.stdout)}` : "",
        result.stderr ? `\n--- STDERR ---\n${truncate(result.stderr)}` : "",
        result.timedOut ? "\n⚠ Command timed out" : "",
      ]
        .filter(Boolean)
        .join("");

      return {
        content: [{ type: "text" as const, text: output }],
        isError: result.exitCode !== 0,
      };
    } catch (err: any) {
      const durationMs = Date.now() - startedAt;
      appendHistory({
        command,
        exitCode: -1,
        stdout: "",
        stderr: err?.message || String(err),
        durationMs,
      });
      log("ERROR", `powershell_execute failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

server.tool(
  "command_history",
  "View PowerShell execution history with filters by text and status.",
  {
    limit: z
      .number()
      .optional()
      .default(20)
      .describe("Maximum number of history entries to return"),
    search: z
      .string()
      .optional()
      .describe("Optional text filter for command content"),
    status: z
      .enum(["all", "success", "failed"])
      .optional()
      .default("all")
      .describe("Filter by execution status"),
  },
  async ({ limit, search, status }) => {
    try {
      const normalizedSearch = search?.trim().toLowerCase();
      const filtered = history.filter((entry) => {
        if (normalizedSearch && !entry.command.toLowerCase().includes(normalizedSearch)) {
          return false;
        }
        if (status === "success") {
          return entry.exitCode === 0;
        }
        if (status === "failed") {
          return entry.exitCode !== 0;
        }
        return true;
      });

      const items = filtered
        .slice()
        .sort((a, b) => b.id - a.id)
        .slice(0, Math.max(1, limit))
        .map((entry) => ({
          id: entry.id,
          timestamp: entry.timestamp,
          command: truncate(entry.command),
          status: entry.exitCode === 0 ? "success" : "failed",
          exitCode: entry.exitCode,
          durationMs: entry.durationMs,
        }));

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                total: history.length,
                matched: filtered.length,
                returned: items.length,
                items,
              },
              null,
              2,
            ),
          },
        ],
      };
    } catch (err: any) {
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

server.tool(
  "command_templates",
  "Get common PowerShell command templates by category.",
  {
    category: z
      .enum(["maintenance", "network", "file", "process", "all"])
      .optional()
      .default("all")
      .describe("Template category filter"),
  },
  async ({ category }) => {
    try {
      const templates =
        category === "all"
          ? commandTemplates
          : commandTemplates.filter((item) => item.category === category);

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                category,
                returned: templates.length,
                templates,
              },
              null,
              2,
            ),
          },
        ],
      };
    } catch (err: any) {
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

interface PsResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
}

function executePowerShell(
  command: string,
  cwd?: string,
  timeout: number = DEFAULT_TIMEOUT,
): Promise<PsResult> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      {
        cwd: cwd || undefined,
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

function normalizeTimeout(timeout?: number): number {
  const value = timeout ?? DEFAULT_TIMEOUT;
  if (!Number.isFinite(value)) {
    return DEFAULT_TIMEOUT;
  }
  return Math.min(MAX_TIMEOUT, Math.max(MIN_TIMEOUT, Math.floor(value)));
}

function appendHistory(entry: Omit<HistoryEntry, "id" | "timestamp">): void {
  history.push({
    id: historyIdCounter++,
    timestamp: new Date().toISOString(),
    ...entry,
    stdout: truncate(entry.stdout),
    stderr: truncate(entry.stderr),
  });
  if (history.length > 100) {
    history.splice(0, history.length - 100);
  }
}

// ─── Start server ──────────────────────────────────────────
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log("INFO", "server started");
}

main().catch((err) => {
  log("ERROR", `Fatal error: ${err?.stack || err?.message || err}`);
  process.exit(1);
});
