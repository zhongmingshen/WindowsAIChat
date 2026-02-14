import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { spawn } from "child_process";
import fs from "fs/promises";

function log(level: "INFO" | "WARN" | "ERROR", message: string) {
  console.error(
    `[${new Date().toISOString()}] [${level}] [mcp-dev-tools] ${message}`,
  );
}

process.on("uncaughtException", (err) => {
  log("ERROR", `uncaughtException: ${err.stack || err.message}`);
});

process.on("unhandledRejection", (reason) => {
  log("ERROR", `unhandledRejection: ${String(reason)}`);
});

const server = new McpServer({ name: "mcp-dev-tools", version: "1.0.0" });

const MAX_OUTPUT = 100_000;
const DEFAULT_TIMEOUT = 30_000;
const MIN_TIMEOUT = 1_000;
const MAX_TIMEOUT = 600_000;

interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
}

function normalizeTimeout(
  timeout: number | undefined,
  fallback: number = DEFAULT_TIMEOUT,
): number {
  if (typeof timeout !== "number" || Number.isNaN(timeout)) {
    return fallback;
  }
  return Math.min(MAX_TIMEOUT, Math.max(MIN_TIMEOUT, Math.floor(timeout)));
}

function appendWithLimit(
  current: string,
  chunk: string,
): { next: string; truncated: boolean } {
  if (current.length >= MAX_OUTPUT) {
    return { next: current, truncated: true };
  }
  const next = current + chunk;
  if (next.length <= MAX_OUTPUT) {
    return { next, truncated: false };
  }
  return { next: next.slice(0, MAX_OUTPUT), truncated: true };
}

function truncateOutput(text: string): string {
  if (text.length <= MAX_OUTPUT) {
    return text;
  }
  return `${text.slice(0, MAX_OUTPUT)}\n... (output truncated)`;
}

function executeCommand(
  executable: string,
  args: string[],
  options?: {
    cwd?: string;
    timeout?: number;
  },
): Promise<CommandResult> {
  const timeout = normalizeTimeout(options?.timeout, DEFAULT_TIMEOUT);
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    const proc = spawn(executable, args, {
      cwd: options?.cwd,
      windowsHide: true,
      env: { ...process.env },
    });

    let stdout = "";
    let stderr = "";
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill("SIGTERM");
      setTimeout(() => {
        if (!proc.killed) {
          proc.kill("SIGKILL");
        }
      }, 2_000);
    }, timeout);

    proc.stdout.on("data", (data: Buffer) => {
      const out = appendWithLimit(stdout, data.toString());
      stdout = out.next;
      stdoutTruncated = stdoutTruncated || out.truncated;
    });

    proc.stderr.on("data", (data: Buffer) => {
      const out = appendWithLimit(stderr, data.toString());
      stderr = out.next;
      stderrTruncated = stderrTruncated || out.truncated;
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
        durationMs: Date.now() - startedAt,
        stdoutTruncated,
        stderrTruncated,
      });
    });
  });
}

function executePowerShell(
  command: string,
  timeout: number = DEFAULT_TIMEOUT,
): Promise<CommandResult> {
  return executeCommand(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", command],
    { timeout },
  );
}

function psSingleQuoteEscape(value: string): string {
  return value.replace(/'/g, "''");
}

let gitAvailableCache: boolean | null = null;

async function ensureGitAvailable(): Promise<boolean> {
  if (gitAvailableCache !== null) {
    return gitAvailableCache;
  }

  try {
    const result = await executeCommand("git", ["--version"], {
      timeout: 10_000,
    });
    gitAvailableCache = result.exitCode === 0;
    return gitAvailableCache;
  } catch {
    gitAvailableCache = false;
    return false;
  }
}

function parseJsonObject(
  value: string | undefined,
  fieldName: string,
): Record<string, string> {
  if (!value?.trim()) {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${fieldName} must be a valid JSON object string.`);
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${fieldName} must be a JSON object.`);
  }

  const output: Record<string, string> = {};
  for (const [key, val] of Object.entries(parsed)) {
    output[String(key)] = typeof val === "string" ? val : JSON.stringify(val);
  }

  return output;
}

function parseJsonStringArray(value: string, fieldName: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${fieldName} must be a valid JSON string array.`);
  }

  if (
    !Array.isArray(parsed) ||
    parsed.some((item) => typeof item !== "string")
  ) {
    throw new Error(`${fieldName} must be a JSON array of strings.`);
  }

  return parsed;
}

server.tool(
  "code_run",
  "Run a code snippet in python, javascript, powershell, or batch with timeout and output truncation safeguards.",
  {
    code: z.string().describe("Code snippet content to execute"),
    language: z
      .enum(["python", "javascript", "powershell", "batch"])
      .describe("Execution language: python, javascript, powershell, or batch"),
    timeout: z
      .number()
      .optional()
      .default(DEFAULT_TIMEOUT)
      .describe("Execution timeout in milliseconds, default 30000"),
  },
  async ({ code, language, timeout }) => {
    const safeTimeout = normalizeTimeout(timeout, DEFAULT_TIMEOUT);
    log(
      "INFO",
      `code_run language=${language} timeout=${safeTimeout} codeLen=${code.length}`,
    );

    try {
      let executable = "";
      let args: string[] = [];

      if (language === "python") {
        executable = "python";
        args = ["-c", code];
      } else if (language === "javascript") {
        executable = "node";
        args = ["-e", code];
      } else if (language === "powershell") {
        executable = "powershell.exe";
        args = ["-NoProfile", "-NonInteractive", "-Command", code];
      } else {
        executable = "cmd.exe";
        args = ["/c", code];
      }

      const result = await executeCommand(executable, args, {
        timeout: safeTimeout,
      });

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                language,
                exitCode: result.exitCode,
                timedOut: result.timedOut,
                durationMs: result.durationMs,
                stdout: truncateOutput(result.stdout),
                stderr: truncateOutput(result.stderr),
                stdoutTruncated: result.stdoutTruncated,
                stderrTruncated: result.stderrTruncated,
              },
              null,
              2,
            ),
          },
        ],
        isError: result.exitCode !== 0 || result.timedOut,
      };
    } catch (err: any) {
      log("ERROR", `code_run failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

server.tool(
  "git_status",
  "Show git repository status including branch and changed files.",
  {
    path: z
      .string()
      .describe("Absolute or relative path to the git repository"),
  },
  async ({ path }) => {
    log("INFO", `git_status path=${path}`);
    try {
      if (!(await ensureGitAvailable())) {
        throw new Error("git is not available in PATH.");
      }
      const result = await executeCommand(
        "git",
        ["-C", path, "status", "--porcelain", "-b"],
        { timeout: 30_000 },
      );
      return {
        content: [
          {
            type: "text" as const,
            text: truncateOutput(
              result.stdout || result.stderr || "No status output.",
            ),
          },
        ],
        isError: result.exitCode !== 0,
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
  "git_log",
  "Show git commit history with optional oneline mode.",
  {
    path: z
      .string()
      .describe("Absolute or relative path to the git repository"),
    maxCount: z
      .number()
      .optional()
      .default(20)
      .describe("Maximum number of commits to return"),
    oneline: z
      .boolean()
      .optional()
      .default(true)
      .describe("Use one-line commit format when true"),
  },
  async ({ path, maxCount, oneline }) => {
    log("INFO", `git_log path=${path} maxCount=${maxCount} oneline=${oneline}`);
    try {
      if (!(await ensureGitAvailable())) {
        throw new Error("git is not available in PATH.");
      }

      const count = Math.max(1, Math.min(500, Math.floor(maxCount)));
      const args = ["-C", path, "log", "-n", String(count)];
      if (oneline) {
        args.push("--oneline");
      }

      const result = await executeCommand("git", args, { timeout: 30_000 });
      return {
        content: [
          {
            type: "text" as const,
            text: truncateOutput(
              result.stdout || result.stderr || "No commits found.",
            ),
          },
        ],
        isError: result.exitCode !== 0,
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
  "git_diff",
  "Show git diff for working tree or staged changes, optionally limited to one file.",
  {
    path: z
      .string()
      .describe("Absolute or relative path to the git repository"),
    staged: z
      .boolean()
      .optional()
      .default(false)
      .describe("Show staged diff when true, otherwise working tree diff"),
    file: z
      .string()
      .optional()
      .describe("Optional file path (relative to repository) to limit diff"),
  },
  async ({ path, staged, file }) => {
    log(
      "INFO",
      `git_diff path=${path} staged=${staged} file=${file ?? "<none>"}`,
    );
    try {
      if (!(await ensureGitAvailable())) {
        throw new Error("git is not available in PATH.");
      }

      const args = ["-C", path, "diff"];
      if (staged) {
        args.push("--staged");
      }
      if (file?.trim()) {
        args.push("--", file.trim());
      }

      const result = await executeCommand("git", args, { timeout: 30_000 });
      return {
        content: [
          {
            type: "text" as const,
            text: truncateOutput(result.stdout || result.stderr || "No diff."),
          },
        ],
        isError: result.exitCode !== 0,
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
  "git_commit",
  "Stage and commit changes in a git repository.",
  {
    path: z
      .string()
      .describe("Absolute or relative path to the git repository"),
    message: z.string().describe("Git commit message"),
    addAll: z
      .boolean()
      .optional()
      .default(true)
      .describe("Run git add -A before commit when true"),
  },
  async ({ path, message, addAll }) => {
    log("INFO", `git_commit path=${path} addAll=${addAll}`);
    try {
      if (!(await ensureGitAvailable())) {
        throw new Error("git is not available in PATH.");
      }

      if (addAll) {
        const addResult = await executeCommand(
          "git",
          ["-C", path, "add", "-A"],
          { timeout: 30_000 },
        );
        if (addResult.exitCode !== 0) {
          return {
            content: [
              {
                type: "text" as const,
                text: `Error: git add failed.\n${truncateOutput(addResult.stderr || addResult.stdout)}`,
              },
            ],
            isError: true,
          };
        }
      }

      const commitResult = await executeCommand(
        "git",
        ["-C", path, "commit", "-m", message],
        { timeout: 30_000 },
      );

      const output = [
        "⚠ Git操作已执行",
        truncateOutput(
          commitResult.stdout || commitResult.stderr || "No commit output.",
        ),
      ].join("\n");

      return {
        content: [{ type: "text" as const, text: output }],
        isError: commitResult.exitCode !== 0,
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
  "git_branch",
  "List, switch, or create git branches.",
  {
    path: z
      .string()
      .describe("Absolute or relative path to the git repository"),
    action: z
      .enum(["list", "switch", "create"])
      .describe("Branch action: list, switch, or create"),
    branchName: z
      .string()
      .optional()
      .describe("Branch name required for switch or create actions"),
  },
  async ({ path, action, branchName }) => {
    log(
      "INFO",
      `git_branch path=${path} action=${action} branch=${branchName ?? "<none>"}`,
    );
    try {
      if (!(await ensureGitAvailable())) {
        throw new Error("git is not available in PATH.");
      }

      let args: string[];
      if (action === "list") {
        args = ["-C", path, "branch"];
      } else if (action === "switch") {
        if (!branchName?.trim()) {
          throw new Error("branchName is required when action is switch.");
        }
        args = ["-C", path, "checkout", branchName.trim()];
      } else {
        if (!branchName?.trim()) {
          throw new Error("branchName is required when action is create.");
        }
        args = ["-C", path, "checkout", "-b", branchName.trim()];
      }

      const result = await executeCommand("git", args, { timeout: 30_000 });
      return {
        content: [
          {
            type: "text" as const,
            text: truncateOutput(
              result.stdout || result.stderr || "No output.",
            ),
          },
        ],
        isError: result.exitCode !== 0,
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
  "env_list",
  "List environment variables with optional name filter.",
  {
    filter: z
      .string()
      .optional()
      .describe(
        "Optional case-insensitive substring filter for variable names",
      ),
  },
  async ({ filter }) => {
    log("INFO", `env_list filter=${filter ?? "<none>"}`);
    try {
      const normalized = filter?.trim().toLowerCase();
      const items = Object.entries(process.env)
        .filter(
          ([key]) => !normalized || key.toLowerCase().includes(normalized),
        )
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, value]) => ({ name, value: value ?? "" }));

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                count: items.length,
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
  "env_get",
  "Get the value of a specific environment variable.",
  {
    name: z.string().describe("Environment variable name"),
  },
  async ({ name }) => {
    log("INFO", `env_get name=${name}`);
    try {
      const value = process.env[name];
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                name,
                exists: value !== undefined,
                value: value ?? null,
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
  "env_set",
  "Set an environment variable for process scope or permanently for user scope.",
  {
    name: z.string().describe("Environment variable name to set"),
    value: z.string().describe("Environment variable value to set"),
    scope: z
      .enum(["user", "process"])
      .optional()
      .default("process")
      .describe(
        "Scope: process for current server process, user for persistent user profile",
      ),
  },
  async ({ name, value, scope }) => {
    log("INFO", `env_set name=${name} scope=${scope}`);
    try {
      if (scope === "process") {
        process.env[name] = value;
        return {
          content: [
            {
              type: "text" as const,
              text: `Environment variable set for process scope: ${name}`,
            },
          ],
        };
      }

      const command = `[System.Environment]::SetEnvironmentVariable('${psSingleQuoteEscape(name)}', '${psSingleQuoteEscape(value)}', 'User')`;
      const result = await executePowerShell(command, 30_000);
      if (result.exitCode !== 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${truncateOutput(result.stderr || result.stdout || "Failed to set user environment variable")}`,
            },
          ],
          isError: true,
        };
      }

      return {
        content: [
          {
            type: "text" as const,
            text: `⚠ 环境变量已永久修改\nEnvironment variable set for user scope: ${name}`,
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
  "path_cleanup",
  "Analyze and optionally clean PATH variable: de-duplicate, sort, and remove non-existing directories.",
  {
    scope: z
      .enum(["user", "machine"])
      .optional()
      .default("user")
      .describe("PATH scope to inspect or modify"),
    dryRun: z
      .boolean()
      .optional()
      .default(true)
      .describe("When true, only analyze. When false, apply cleanup changes."),
  },
  async ({ scope, dryRun }) => {
    log("INFO", `path_cleanup scope=${scope} dryRun=${dryRun}`);
    try {
      const envScope = scope === "machine" ? "Machine" : "User";
      const getResult = await executePowerShell(
        `[System.Environment]::GetEnvironmentVariable('Path','${envScope}')`,
        30_000,
      );

      if (getResult.exitCode !== 0) {
        throw new Error(getResult.stderr || "Failed to read PATH value.");
      }

      const original = getResult.stdout ?? "";
      const parts = original
        .split(";")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);

      const seen = new Set<string>();
      const duplicates: string[] = [];
      const uniqueOrdered: string[] = [];

      for (const item of parts) {
        const key = item.toLowerCase();
        if (seen.has(key)) {
          duplicates.push(item);
          continue;
        }
        seen.add(key);
        uniqueOrdered.push(item);
      }

      const existenceResults = await Promise.all(
        uniqueOrdered.map(async (item) => {
          try {
            await fs.access(item);
            return { path: item, exists: true };
          } catch {
            return { path: item, exists: false };
          }
        }),
      );

      const existing = existenceResults
        .filter((x) => x.exists)
        .map((x) => x.path)
        .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

      const nonExisting = existenceResults
        .filter((x) => !x.exists)
        .map((x) => x.path);

      const cleanedPath = existing.join(";");

      if (!dryRun) {
        const setResult = await executePowerShell(
          `[System.Environment]::SetEnvironmentVariable('Path','${psSingleQuoteEscape(cleanedPath)}','${envScope}')`,
          30_000,
        );

        if (setResult.exitCode !== 0) {
          throw new Error(setResult.stderr || "Failed to update PATH.");
        }
      }

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                scope,
                dryRun,
                originalCount: parts.length,
                duplicateCount: duplicates.length,
                nonExistingCount: nonExisting.length,
                cleanedCount: existing.length,
                duplicates,
                nonExisting,
                cleanedPath,
                changed: !dryRun,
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
  "api_test",
  "Send HTTP requests for API testing with method, headers, body, and timeout.",
  {
    url: z.string().describe("Target URL for the HTTP request"),
    method: z
      .enum(["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD"])
      .optional()
      .default("GET")
      .describe("HTTP method to use"),
    headers: z
      .string()
      .optional()
      .describe("Optional headers as a JSON object string"),
    body: z
      .string()
      .optional()
      .describe("Optional request body text for non-GET/HEAD methods"),
    timeout: z
      .number()
      .optional()
      .default(DEFAULT_TIMEOUT)
      .describe("Request timeout in milliseconds, default 30000"),
  },
  async ({ url, method, headers, body, timeout }) => {
    const safeTimeout = normalizeTimeout(timeout, DEFAULT_TIMEOUT);
    log("INFO", `api_test method=${method} timeout=${safeTimeout} url=${url}`);

    try {
      const parsedHeaders = parseJsonObject(headers, "headers");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), safeTimeout);
      const startedAt = Date.now();

      let responseBody = "";
      try {
        const init: RequestInit = {
          method,
          headers: parsedHeaders,
          signal: controller.signal,
        };

        if (body !== undefined && method !== "GET" && method !== "HEAD") {
          init.body = body;
        }

        const response = await fetch(url, init);
        responseBody = await response.text();
        const responseHeaders = Object.fromEntries(response.headers.entries());

        clearTimeout(timer);

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  url,
                  method,
                  status: response.status,
                  ok: response.ok,
                  durationMs: Date.now() - startedAt,
                  headers: responseHeaders,
                  body: truncateOutput(responseBody),
                  bodyTruncated: responseBody.length > MAX_OUTPUT,
                },
                null,
                2,
              ),
            },
          ],
          isError: !response.ok,
        };
      } catch (err: any) {
        clearTimeout(timer);
        if (err?.name === "AbortError") {
          return {
            content: [
              {
                type: "text" as const,
                text: `Error: Request timed out after ${safeTimeout} ms`,
              },
            ],
            isError: true,
          };
        }
        throw err;
      }
    } catch (err: any) {
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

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
