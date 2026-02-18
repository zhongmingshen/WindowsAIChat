import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as fs from "fs/promises";
import * as path from "path";
import { createHash } from "crypto";
import { spawn } from "child_process";
import { glob } from "glob";

function log(level: "INFO" | "WARN" | "ERROR", message: string) {
  console.error(
    `[${new Date().toISOString()}] [${level}] [mcp-filesystem] ${message}`,
  );
}

process.on("uncaughtException", (err) => {
  log("ERROR", `uncaughtException: ${err.stack || err.message}`);
});

process.on("unhandledRejection", (reason) => {
  log("ERROR", `unhandledRejection: ${String(reason)}`);
});

const server = new McpServer({
  name: "mcp-filesystem",
  version: "1.0.0",
});

const MAX_HEX_PREVIEW_BYTES = 256;
const POWERSHELL_TIMEOUT_MS = 30000;

// ─── file_search ───────────────────────────────────────────
server.tool(
  "file_search",
  "Search for files matching a glob pattern in a directory",
  {
    pattern: z.string().describe("Glob pattern to match files, e.g. '**/*.ts'"),
    directory: z
      .string()
      .describe("Root directory to search in (absolute path)"),
    maxResults: z
      .number()
      .optional()
      .default(50)
      .describe("Maximum number of results"),
  },
  async ({ pattern, directory, maxResults }) => {
    log(
      "INFO",
      `file_search start pattern=${pattern} directory=${directory} maxResults=${maxResults}`,
    );
    try {
      const resolvedDir = path.resolve(directory);
      await fs.access(resolvedDir);

      const matches = await glob(pattern, {
        cwd: resolvedDir,
        nodir: true,
        absolute: true,
        maxDepth: 20,
      });

      const limited = matches.slice(0, maxResults);
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                totalFound: matches.length,
                returned: limited.length,
                files: limited,
              },
              null,
              2,
            ),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `file_search failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── file_read ─────────────────────────────────────────────
server.tool(
  "file_read",
  "Read the contents of a file",
  {
    filePath: z.string().describe("Absolute path to the file to read"),
    encoding: z
      .string()
      .optional()
      .default("utf-8")
      .describe("File encoding, default utf-8"),
    startLine: z
      .number()
      .optional()
      .describe("Start line (1-based), omit to read entire file"),
    endLine: z
      .number()
      .optional()
      .describe("End line (1-based, inclusive), omit to read to end"),
  },
  async ({ filePath: fp, encoding, startLine, endLine }) => {
    log(
      "INFO",
      `file_read start filePath=${fp} startLine=${startLine ?? "<none>"} endLine=${endLine ?? "<none>"}`,
    );
    try {
      const resolvedPath = path.resolve(fp);
      const content = await fs.readFile(
        resolvedPath,
        encoding as BufferEncoding,
      );

      if (startLine !== undefined || endLine !== undefined) {
        const lines = content.split("\n");
        const start = (startLine ?? 1) - 1;
        const end = endLine ?? lines.length;
        const sliced = lines.slice(start, end);
        return {
          content: [
            {
              type: "text" as const,
              text: sliced.join("\n"),
            },
          ],
        };
      }

      return {
        content: [{ type: "text" as const, text: content }],
      };
    } catch (err: any) {
      log("ERROR", `file_read failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── folder_list ───────────────────────────────────────────
server.tool(
  "folder_list",
  "List the contents of a directory",
  {
    directory: z.string().describe("Absolute path to the directory"),
    recursive: z
      .boolean()
      .optional()
      .default(false)
      .describe("Whether to list recursively"),
    maxDepth: z
      .number()
      .optional()
      .default(3)
      .describe("Max depth for recursive listing"),
  },
  async ({ directory, recursive, maxDepth }) => {
    log(
      "INFO",
      `folder_list start directory=${directory} recursive=${recursive} maxDepth=${maxDepth}`,
    );
    try {
      const resolvedDir = path.resolve(directory);

      if (!recursive) {
        const entries = await fs.readdir(resolvedDir, { withFileTypes: true });
        const items = entries.map((e) => ({
          name: e.name,
          type: e.isDirectory() ? "directory" : "file",
        }));
        return {
          content: [
            { type: "text" as const, text: JSON.stringify(items, null, 2) },
          ],
        };
      }

      // Recursive listing
      const result: { path: string; type: string }[] = [];

      async function walk(dir: string, depth: number) {
        if (depth > maxDepth) return;
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          const fullPath = path.join(dir, entry.name);
          const relPath = path.relative(resolvedDir, fullPath);
          if (entry.isDirectory()) {
            result.push({ path: relPath, type: "directory" });
            await walk(fullPath, depth + 1);
          } else {
            result.push({ path: relPath, type: "file" });
          }
        }
      }

      await walk(resolvedDir, 1);
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 2) },
        ],
      };
    } catch (err: any) {
      log("ERROR", `folder_list failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── file_delete ───────────────────────────────────────────
server.tool(
  "file_delete",
  "Delete a file or directory by moving it to the recycle bin",
  {
    targetPath: z
      .string()
      .describe("Absolute path to the file or directory to delete"),
  },
  async ({ targetPath }) => {
    log("INFO", `file_delete start targetPath=${targetPath}`);
    try {
      const resolvedPath = path.resolve(targetPath);
      const stat = await fs.stat(resolvedPath);
      if (stat.isDirectory()) {
        throw new Error(
          "Deleting directories is not supported by file_delete. Please provide a file path.",
        );
      }

      const script = [
        `Add-Type -AssemblyName Microsoft.VisualBasic`,
        `$target = ${psQuote(resolvedPath)}`,
        `if (-not (Test-Path -LiteralPath $target)) { throw \"Path not found: $target\" }`,
        `$item = Get-Item -LiteralPath $target -Force`,
        `if ($item.PSIsContainer) { throw \"Deleting directories is not supported by file_delete.\" }`,
        `[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($target, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)`,
        `Write-Output (\"Successfully moved to recycle bin: \" + $target)`,
      ].join("\n");

      const result = await executePowerShell(script, POWERSHELL_TIMEOUT_MS);
      if (result.exitCode !== 0) {
        throw new Error(result.stderr || "Failed to delete file");
      }

      return {
        content: [
          {
            type: "text" as const,
            text:
              result.stdout ||
              `Successfully moved to recycle bin: ${resolvedPath}`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `file_delete failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── file_preview ─────────────────────────────────────────
server.tool(
  "file_preview",
  "Quickly preview file content with metadata. Supports text, image metadata, and binary hex preview.",
  {
    filePath: z.string().describe("Absolute path to the file"),
    maxLines: z
      .number()
      .optional()
      .default(50)
      .describe("Maximum lines to read for text files"),
  },
  async ({ filePath: fp, maxLines }) => {
    log("INFO", `file_preview start filePath=${fp} maxLines=${maxLines}`);
    try {
      const resolvedPath = path.resolve(fp);
      const stat = await fs.stat(resolvedPath);
      if (!stat.isFile()) {
        throw new Error("Target is not a file");
      }

      const ext = path.extname(resolvedPath).toLowerCase();
      const textExts = new Set([
        ".txt",
        ".log",
        ".json",
        ".xml",
        ".csv",
        ".md",
        ".ts",
        ".js",
        ".tsx",
        ".jsx",
        ".py",
        ".cs",
        ".html",
        ".css",
        ".yml",
        ".yaml",
        ".ini",
        ".env",
      ]);
      const imageExts = new Set([
        ".jpg",
        ".jpeg",
        ".png",
        ".gif",
        ".bmp",
        ".webp",
        ".tiff",
        ".ico",
      ]);

      const metadata = {
        path: resolvedPath,
        type: imageExts.has(ext)
          ? "image"
          : textExts.has(ext)
            ? "text"
            : "binary",
        size: stat.size,
        modifiedTime: stat.mtime.toISOString(),
        extension: ext || "",
      };

      if (imageExts.has(ext)) {
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  metadata,
                  preview: "Image file preview does not include pixel content.",
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      if (textExts.has(ext)) {
        const content = await fs.readFile(resolvedPath, "utf-8");
        const lines = content.split(/\r?\n/);
        const previewLines = lines.slice(0, Math.max(1, maxLines));
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  metadata,
                  totalLines: lines.length,
                  shownLines: previewLines.length,
                  preview: previewLines.join("\n"),
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      const handle = await fs.open(resolvedPath, "r");
      try {
        const length = Math.min(MAX_HEX_PREVIEW_BYTES, stat.size);
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, 0);
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  metadata,
                  previewBytes: length,
                  hexDump: toHexDump(buffer),
                },
                null,
                2,
              ),
            },
          ],
        };
      } finally {
        await handle.close();
      }
    } catch (err: any) {
      log("ERROR", `file_preview failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── file_batch_rename ────────────────────────────────────
server.tool(
  "file_batch_rename",
  "Batch rename files by glob pattern with dry-run support.",
  {
    directory: z.string().describe("Absolute directory path"),
    pattern: z.string().describe("Glob pattern, e.g. '*.jpg'"),
    replaceFrom: z
      .string()
      .describe("Source string or regex literal like /old/gi"),
    replaceTo: z.string().describe("Replacement string"),
    dryRun: z.boolean().optional().default(true).describe("Preview only"),
  },
  async ({ directory, pattern, replaceFrom, replaceTo, dryRun }) => {
    log(
      "INFO",
      `file_batch_rename start directory=${directory} pattern=${pattern} dryRun=${dryRun}`,
    );
    try {
      const resolvedDir = path.resolve(directory);
      await fs.access(resolvedDir);

      const files = await glob(pattern, {
        cwd: resolvedDir,
        nodir: true,
        absolute: true,
      });

      const replacement = createReplacementFunction(replaceFrom, replaceTo);
      const operations: Array<{
        from: string;
        to: string;
        status: "renamed" | "preview" | "skipped";
        reason?: string;
      }> = [];

      for (const file of files) {
        const dirName = path.dirname(file);
        const oldName = path.basename(file);
        const newName = replacement(oldName);
        if (newName === oldName) {
          operations.push({
            from: file,
            to: file,
            status: "skipped",
            reason: "No change after replacement",
          });
          continue;
        }
        const target = path.join(dirName, newName);

        if (dryRun) {
          operations.push({ from: file, to: target, status: "preview" });
        } else {
          await fs.rename(file, target);
          operations.push({ from: file, to: target, status: "renamed" });
        }
      }

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                dryRun,
                matched: files.length,
                changed: operations.filter((o) => o.status !== "skipped")
                  .length,
                operations,
              },
              null,
              2,
            ),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `file_batch_rename failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── file_batch_move ──────────────────────────────────────
server.tool(
  "file_batch_move",
  "Batch move or copy files/directories to a target directory.",
  {
    sourcePaths: z
      .string()
      .describe('JSON array string of source paths, e.g. ["C:/a.txt","C:/b"]'),
    targetDir: z.string().describe("Target directory"),
    action: z
      .enum(["move", "copy"])
      .optional()
      .default("move")
      .describe("Operation type"),
    overwrite: z
      .boolean()
      .optional()
      .default(false)
      .describe("Overwrite when destination exists"),
  },
  async ({ sourcePaths, targetDir, action, overwrite }) => {
    log(
      "INFO",
      `file_batch_move start targetDir=${targetDir} action=${action} overwrite=${overwrite}`,
    );
    try {
      const sources = parseJsonStringArray(sourcePaths, "sourcePaths");
      const resolvedTarget = path.resolve(targetDir);
      await fs.mkdir(resolvedTarget, { recursive: true });

      const results: Array<{
        source: string;
        destination: string;
        status: "moved" | "copied" | "skipped";
        reason?: string;
      }> = [];

      for (const item of sources) {
        const resolvedSource = path.resolve(item);
        const baseName = path.basename(resolvedSource);
        const destination = path.join(resolvedTarget, baseName);
        const sourceStat = await fs.stat(resolvedSource);

        const exists = await pathExists(destination);
        if (exists && !overwrite) {
          results.push({
            source: resolvedSource,
            destination,
            status: "skipped",
            reason: "Destination exists and overwrite=false",
          });
          continue;
        }

        if (action === "copy") {
          await fs.cp(resolvedSource, destination, {
            recursive: sourceStat.isDirectory(),
            force: overwrite,
          });
          results.push({
            source: resolvedSource,
            destination,
            status: "copied",
          });
        } else {
          if (exists && overwrite) {
            await fs.rm(destination, { recursive: true, force: true });
          }
          await fs.rename(resolvedSource, destination);
          results.push({
            source: resolvedSource,
            destination,
            status: "moved",
          });
        }
      }

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                action,
                targetDir: resolvedTarget,
                processed: results.length,
                results,
              },
              null,
              2,
            ),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `file_batch_move failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── file_compress ────────────────────────────────────────
server.tool(
  "file_compress",
  "Compress a file or directory into a zip archive using PowerShell Compress-Archive.",
  {
    sourcePath: z.string().describe("Source file or directory path"),
    outputPath: z.string().describe("Output zip file path"),
  },
  async ({ sourcePath, outputPath }) => {
    log(
      "INFO",
      `file_compress start sourcePath=${sourcePath} outputPath=${outputPath}`,
    );
    try {
      const resolvedSource = path.resolve(sourcePath);
      const resolvedOutput = path.resolve(outputPath);
      await fs.access(resolvedSource);

      const script = `Compress-Archive -Path ${psQuote(resolvedSource)} -DestinationPath ${psQuote(resolvedOutput)} -Force`;
      const result = await executePowerShell(script, POWERSHELL_TIMEOUT_MS);
      if (result.exitCode !== 0) {
        throw new Error(
          result.stderr ||
            `Compress-Archive failed with code ${result.exitCode}`,
        );
      }

      const stat = await fs.stat(resolvedOutput);
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                outputPath: resolvedOutput,
                size: stat.size,
              },
              null,
              2,
            ),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `file_compress failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── file_extract ─────────────────────────────────────────
server.tool(
  "file_extract",
  "Extract a zip archive to a directory using PowerShell Expand-Archive.",
  {
    archivePath: z.string().describe("Archive file path"),
    outputDir: z.string().describe("Output directory"),
  },
  async ({ archivePath, outputDir }) => {
    log(
      "INFO",
      `file_extract start archivePath=${archivePath} outputDir=${outputDir}`,
    );
    try {
      const resolvedArchive = path.resolve(archivePath);
      const resolvedOutputDir = path.resolve(outputDir);
      await fs.access(resolvedArchive);
      await fs.mkdir(resolvedOutputDir, { recursive: true });

      const script = `Expand-Archive -Path ${psQuote(resolvedArchive)} -DestinationPath ${psQuote(resolvedOutputDir)} -Force`;
      const result = await executePowerShell(script, POWERSHELL_TIMEOUT_MS);
      if (result.exitCode !== 0) {
        throw new Error(
          result.stderr || `Expand-Archive failed with code ${result.exitCode}`,
        );
      }

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                archivePath: resolvedArchive,
                outputDir: resolvedOutputDir,
                message: "Extraction completed",
              },
              null,
              2,
            ),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `file_extract failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── file_compare ─────────────────────────────────────────
server.tool(
  "file_compare",
  "Compare two files in text, binary, or summary mode.",
  {
    file1: z.string().describe("First file path"),
    file2: z.string().describe("Second file path"),
    mode: z
      .enum(["text", "binary", "summary"])
      .optional()
      .default("text")
      .describe("Compare mode"),
  },
  async ({ file1, file2, mode }) => {
    log(
      "INFO",
      `file_compare start file1=${file1} file2=${file2} mode=${mode}`,
    );
    try {
      const f1 = path.resolve(file1);
      const f2 = path.resolve(file2);

      if (mode === "summary") {
        const [s1, s2] = await Promise.all([fs.stat(f1), fs.stat(f2)]);
        const same = s1.size === s2.size;
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  file1: f1,
                  file2: f2,
                  same,
                  size1: s1.size,
                  size2: s2.size,
                  sizeDiff: s1.size - s2.size,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      if (mode === "binary") {
        const [b1, b2] = await Promise.all([fs.readFile(f1), fs.readFile(f2)]);
        const md51 = createHash("md5").update(b1).digest("hex");
        const md52 = createHash("md5").update(b2).digest("hex");
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  file1: f1,
                  file2: f2,
                  size1: b1.length,
                  size2: b2.length,
                  md5_1: md51,
                  md5_2: md52,
                  same: b1.length === b2.length && md51 === md52,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      const [t1, t2] = await Promise.all([
        fs.readFile(f1, "utf-8"),
        fs.readFile(f2, "utf-8"),
      ]);
      const diff = buildSimpleUnifiedDiff(
        t1,
        t2,
        path.basename(f1),
        path.basename(f2),
      );
      return {
        content: [
          {
            type: "text" as const,
            text: diff,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `file_compare failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── dir_compare ──────────────────────────────────────────
server.tool(
  "dir_compare",
  "Compare two directories and report missing or different-size files.",
  {
    dir1: z.string().describe("First directory path"),
    dir2: z.string().describe("Second directory path"),
  },
  async ({ dir1, dir2 }) => {
    log("INFO", `dir_compare start dir1=${dir1} dir2=${dir2}`);
    try {
      const d1 = path.resolve(dir1);
      const d2 = path.resolve(dir2);
      const [m1, m2] = await Promise.all([
        collectDirectoryFiles(d1),
        collectDirectoryFiles(d2),
      ]);

      const onlyInDir1: string[] = [];
      const onlyInDir2: string[] = [];
      const sizeDifferent: Array<{
        path: string;
        size1: number;
        size2: number;
      }> = [];

      for (const [rel, size1] of m1.entries()) {
        if (!m2.has(rel)) {
          onlyInDir1.push(rel);
          continue;
        }
        const size2 = m2.get(rel)!;
        if (size1 !== size2) {
          sizeDifferent.push({ path: rel, size1, size2 });
        }
      }

      for (const rel of m2.keys()) {
        if (!m1.has(rel)) {
          onlyInDir2.push(rel);
        }
      }

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                dir1: d1,
                dir2: d2,
                onlyInDir1,
                onlyInDir2,
                sizeDifferent,
              },
              null,
              2,
            ),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `dir_compare failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── file_attributes ──────────────────────────────────────
server.tool(
  "file_attributes",
  "Get or set file attributes (readonly, hidden, created/modified time).",
  {
    filePath: z.string().describe("Target file path"),
    action: z
      .enum(["get", "set"])
      .optional()
      .default("get")
      .describe("Get or set attributes"),
    readonly: z.boolean().optional().describe("Readonly flag for set action"),
    hidden: z.boolean().optional().describe("Hidden flag for set action"),
    createdTime: z
      .string()
      .optional()
      .describe("ISO timestamp for creation time in set action"),
    modifiedTime: z
      .string()
      .optional()
      .describe("ISO timestamp for modified time in set action"),
  },
  async ({
    filePath: fp,
    action,
    readonly,
    hidden,
    createdTime,
    modifiedTime,
  }) => {
    log("INFO", `file_attributes start filePath=${fp} action=${action}`);
    try {
      const resolvedPath = path.resolve(fp);
      await fs.access(resolvedPath);

      if (action === "get") {
        const script = [
          `$item = Get-Item -LiteralPath ${psQuote(resolvedPath)} -Force`,
          `$isHidden = $item.Attributes.ToString().Contains('Hidden')`,
          `[PSCustomObject]@{`,
          `  Path=$item.FullName;`,
          `  Readonly=$item.IsReadOnly;`,
          `  Hidden=$isHidden;`,
          `  CreatedTime=$item.CreationTime.ToString('o');`,
          `  ModifiedTime=$item.LastWriteTime.ToString('o');`,
          `  Attributes=$item.Attributes.ToString()`,
          `} | ConvertTo-Json -Compress`,
        ].join("\n");

        const result = await executePowerShell(script, POWERSHELL_TIMEOUT_MS);
        if (result.exitCode !== 0) {
          throw new Error(result.stderr || "Failed to get file attributes");
        }
        return {
          content: [{ type: "text" as const, text: result.stdout || "{}" }],
        };
      }

      const setLines = [
        `$item = Get-Item -LiteralPath ${psQuote(resolvedPath)} -Force`,
      ];

      if (typeof readonly === "boolean") {
        setLines.push(`$item.IsReadOnly = ${readonly ? "$true" : "$false"}`);
      }

      if (typeof hidden === "boolean") {
        if (hidden) {
          setLines.push(
            `$item.Attributes = $item.Attributes -bor [System.IO.FileAttributes]::Hidden`,
          );
        } else {
          setLines.push(
            `$item.Attributes = $item.Attributes -band (-bnot [System.IO.FileAttributes]::Hidden)`,
          );
        }
      }

      if (createdTime) {
        setLines.push(
          `$item.CreationTime = [datetime]::Parse(${psQuote(createdTime)})`,
        );
      }
      if (modifiedTime) {
        setLines.push(
          `$item.LastWriteTime = [datetime]::Parse(${psQuote(modifiedTime)})`,
        );
      }

      setLines.push(
        `$item = Get-Item -LiteralPath ${psQuote(resolvedPath)} -Force`,
        `$isHidden = $item.Attributes.ToString().Contains('Hidden')`,
        `[PSCustomObject]@{`,
        `  Path=$item.FullName;`,
        `  Readonly=$item.IsReadOnly;`,
        `  Hidden=$isHidden;`,
        `  CreatedTime=$item.CreationTime.ToString('o');`,
        `  ModifiedTime=$item.LastWriteTime.ToString('o');`,
        `  Attributes=$item.Attributes.ToString()`,
        `} | ConvertTo-Json -Compress`,
      );

      const result = await executePowerShell(
        setLines.join("\n"),
        POWERSHELL_TIMEOUT_MS,
      );
      if (result.exitCode !== 0) {
        throw new Error(result.stderr || "Failed to set file attributes");
      }

      return {
        content: [
          {
            type: "text" as const,
            text: `⚠ 文件属性已修改\n` + (result.stdout || "{}"),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `file_attributes failed: ${err?.message || err}`);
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
}

function executePowerShell(
  command: string,
  timeout: number,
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
    const timer = setTimeout(() => {
      proc.kill("SIGTERM");
    }, timeout);

    proc.stdout.on("data", (data: Buffer) => {
      stdout += data.toString();
    });
    proc.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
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
      });
    });
  });
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function parseJsonStringArray(input: string, fieldName: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    throw new Error(`${fieldName} must be a valid JSON array string`);
  }
  if (!Array.isArray(parsed) || parsed.some((v) => typeof v !== "string")) {
    throw new Error(`${fieldName} must be a JSON array of strings`);
  }
  return parsed as string[];
}

function createReplacementFunction(
  replaceFrom: string,
  replaceTo: string,
): (input: string) => string {
  const regexLiteral = /^\/(.*)\/([gimsuy]*)$/;
  const match = replaceFrom.match(regexLiteral);
  if (match) {
    const pattern = match[1];
    const flags = match[2] || "g";
    const regex = new RegExp(
      pattern,
      flags.includes("g") ? flags : `${flags}g`,
    );
    return (input: string) => input.replace(regex, replaceTo);
  }
  return (input: string) => input.split(replaceFrom).join(replaceTo);
}

function toHexDump(buffer: Buffer): string {
  const lines: string[] = [];
  for (let i = 0; i < buffer.length; i += 16) {
    const chunk = buffer.subarray(i, i + 16);
    const hex = Array.from(chunk)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(" ");
    const ascii = Array.from(chunk)
      .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : "."))
      .join("");
    lines.push(
      `${i.toString(16).padStart(8, "0")}  ${hex.padEnd(47, " ")}  ${ascii}`,
    );
  }
  return lines.join("\n");
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function buildSimpleUnifiedDiff(
  text1: string,
  text2: string,
  name1: string,
  name2: string,
): string {
  const a = text1.split(/\r?\n/);
  const b = text2.split(/\r?\n/);
  const max = Math.max(a.length, b.length);
  const lines: string[] = [`--- ${name1}`, `+++ ${name2}`];

  let diffCount = 0;
  for (let i = 0; i < max; i++) {
    const left = a[i];
    const right = b[i];
    if (left === right) {
      continue;
    }
    diffCount++;
    lines.push(`@@ line ${i + 1} @@`);
    if (left !== undefined) lines.push(`-${left}`);
    if (right !== undefined) lines.push(`+${right}`);
  }

  if (diffCount === 0) {
    lines.push("Files are identical.");
  }
  return lines.join("\n");
}

async function collectDirectoryFiles(
  rootDir: string,
): Promise<Map<string, number>> {
  const result = new Map<string, number>();

  async function walk(currentDir: string): Promise<void> {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const stat = await fs.stat(fullPath);
        const relative = path.relative(rootDir, fullPath).replace(/\\/g, "/");
        result.set(relative, stat.size);
      }
    }
  }

  await walk(rootDir);
  return result;
}

// ─── smart_file_search helpers ─────────────────────────────

interface SearchParams {
  keywords: string[];
  extensions: string[];
  dateRange: { from?: Date; to?: Date } | null;
  sizeRange: { min?: number; max?: number } | null;
  namePattern: string | null;
}

interface SearchResult {
  name: string;
  path: string;
  size: number;
  modified: string;
  summary?: string;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// ── Everything HTTP search ──
async function searchWithEverything(
  params: SearchParams,
  maxResults: number,
  scope?: string,
): Promise<SearchResult[]> {
  const parts: string[] = [];

  if (params.extensions.length > 0) {
    parts.push(
      `ext:${params.extensions.map((e) => e.replace(/^\./, "")).join(";")}`,
    );
  }

  if (params.dateRange?.from) {
    const from = params.dateRange.from;
    const fmtDate = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, "0")}-${String(from.getDate()).padStart(2, "0")}`;
    parts.push(`dm:>=${fmtDate}`);
  }

  if (params.dateRange?.to) {
    const to = params.dateRange.to;
    const fmtDate = `${to.getFullYear()}-${String(to.getMonth() + 1).padStart(2, "0")}-${String(to.getDate()).padStart(2, "0")}`;
    parts.push(`dm:<=${fmtDate}`);
  }

  if (params.sizeRange?.min) {
    parts.push(`size:>=${params.sizeRange.min}`);
  }

  if (params.sizeRange?.max) {
    parts.push(`size:<=${params.sizeRange.max}`);
  }

  if (params.namePattern) {
    parts.push(params.namePattern);
  }

  if (params.keywords.length > 0) {
    parts.push(params.keywords.join(" "));
  }

  if (scope) {
    parts.unshift(`"${scope}"`);
  }

  const query = parts.join(" ");
  log("INFO", `Everything query: ${query}`);

  const url = `http://localhost:8080/?search=${encodeURIComponent(query)}&json=1&count=${maxResults}&path_column=1&size_column=1&date_modified_column=1`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);

  try {
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);

    if (!resp.ok) {
      throw new Error(`Everything HTTP ${resp.status}`);
    }

    const data = (await resp.json()) as {
      results?: Array<{
        name: string;
        path: string;
        size?: number;
        date_modified?: number;
      }>;
    };

    if (!data.results) return [];

    return data.results.map((r) => ({
      name: r.name,
      path: path.join(r.path, r.name),
      size: r.size ?? 0,
      modified: r.date_modified
        ? new Date(r.date_modified * 1000).toISOString()
        : "unknown",
    }));
  } catch {
    throw new Error("Everything_not_available");
  }
}

// ── Glob fallback search ──
async function searchWithGlob(
  params: SearchParams,
  scope: string,
  maxResults: number,
): Promise<SearchResult[]> {
  const extPatterns =
    params.extensions.length > 0
      ? params.extensions.map((e) => `**/*${e.startsWith(".") ? e : "." + e}`)
      : ["**/*"];

  const allFiles: SearchResult[] = [];
  const SEARCH_TIMEOUT_MS = 30000;
  const startTime = Date.now();

  for (const pattern of extPatterns) {
    if (Date.now() - startTime > SEARCH_TIMEOUT_MS) {
      log("WARN", "Glob search timed out after 30s");
      break;
    }

    try {
      const matches = await glob(pattern, {
        cwd: scope,
        nodir: true,
        absolute: true,
        maxDepth: 15,
        ignore: [
          "**/node_modules/**",
          "**/.git/**",
          "**/dist/**",
          "**/bin/**",
          "**/obj/**",
          "**/$Recycle.Bin/**",
          "**/System Volume Information/**",
          "**/Windows/**",
          "**/Program Files/**",
          "**/Program Files (x86)/**",
          "**/AppData/Local/Temp/**",
        ],
      });

      for (const filePath of matches) {
        if (allFiles.length >= maxResults * 3) break;
        try {
          const stat = await fs.stat(filePath);
          allFiles.push({
            name: path.basename(filePath),
            path: filePath,
            size: stat.size,
            modified: stat.mtime.toISOString(),
          });
        } catch {
          // skip inaccessible files
        }
      }
    } catch (err: any) {
      log("WARN", `Glob pattern ${pattern} failed: ${err?.message}`);
    }
  }

  // ── Apply filters ──
  let filtered = allFiles;

  if (params.dateRange) {
    filtered = filtered.filter((f) => {
      const mod = new Date(f.modified);
      if (params.dateRange!.from && mod < params.dateRange!.from) return false;
      if (params.dateRange!.to && mod > params.dateRange!.to) return false;
      return true;
    });
  }

  if (params.sizeRange) {
    filtered = filtered.filter((f) => {
      if (params.sizeRange!.min && f.size < params.sizeRange!.min) return false;
      if (params.sizeRange!.max && f.size > params.sizeRange!.max) return false;
      return true;
    });
  }

  if (params.namePattern) {
    const pat = params.namePattern.toLowerCase();
    filtered = filtered.filter((f) => f.name.toLowerCase().includes(pat));
  }

  if (params.keywords.length > 0) {
    filtered = filtered.filter((f) => {
      const haystack = (f.name + " " + f.path).toLowerCase();
      return params.keywords.some((kw) => haystack.includes(kw.toLowerCase()));
    });
  }

  filtered.sort(
    (a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime(),
  );

  return filtered.slice(0, maxResults);
}

// ── File summary ──
async function getFileSummary(filePath: string): Promise<string> {
  try {
    const stat = await fs.stat(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const sizeStr = formatFileSize(stat.size);
    const modStr = stat.mtime.toLocaleDateString("zh-CN");

    switch (ext) {
      case ".txt":
      case ".md":
      case ".log":
      case ".csv":
      case ".json":
      case ".xml":
      case ".html":
      case ".htm":
      case ".js":
      case ".ts":
      case ".py":
      case ".cs":
      case ".java":
      case ".cpp":
      case ".c":
      case ".go":
      case ".vue":
      case ".jsx":
      case ".tsx":
      case ".yaml":
      case ".yml":
      case ".ini":
      case ".cfg":
      case ".toml": {
        try {
          const buf = Buffer.alloc(512);
          const fh = await fs.open(filePath, "r");
          const { bytesRead } = await fh.read(buf, 0, 512, 0);
          await fh.close();
          const preview = buf.subarray(0, bytesRead).toString("utf-8");
          const lines = preview.split(/\r?\n/).slice(0, 8).join("\n");
          return `[${ext} 文件] 大小: ${sizeStr}，修改于: ${modStr}\n--- 前几行预览 ---\n${lines}`;
        } catch {
          return `[${ext} 文件] 大小: ${sizeStr}，修改于: ${modStr}`;
        }
      }

      case ".pdf":
      case ".docx":
      case ".doc":
      case ".xlsx":
      case ".xls":
      case ".pptx":
      case ".ppt":
        return `[${ext} 文件] 大小: ${sizeStr}，修改于: ${modStr}（可调用 office-automation 工具进一步提取内容）`;

      case ".jpg":
      case ".jpeg":
      case ".png":
      case ".gif":
      case ".bmp":
      case ".webp":
      case ".svg":
        return `[图片 ${ext}] 大小: ${sizeStr}，修改于: ${modStr}`;

      case ".mp4":
      case ".avi":
      case ".mkv":
      case ".mov":
        return `[视频 ${ext}] 大小: ${sizeStr}，修改于: ${modStr}`;

      case ".mp3":
      case ".wav":
      case ".flac":
      case ".aac":
        return `[音频 ${ext}] 大小: ${sizeStr}，修改于: ${modStr}`;

      case ".zip":
      case ".rar":
      case ".7z":
      case ".tar":
      case ".gz":
        return `[压缩包 ${ext}] 大小: ${sizeStr}，修改于: ${modStr}`;

      default:
        return `[${ext || "无扩展名"} 文件] 大小: ${sizeStr}，修改于: ${modStr}`;
    }
  } catch (err: any) {
    return `[无法读取文件信息: ${err?.message || "unknown error"}]`;
  }
}

// ─── smart_file_search ─────────────────────────────────────
server.tool(
  "smart_file_search",
  "结构化文件搜索 — AI 将用户的自然语言需求拆解为结构化条件后调用此工具。支持按关键字、扩展名、日期范围、大小范围搜索文件。优先使用 Everything（毫秒级），未安装时自动退化为 glob 递归搜索。",
  {
    keywords: z
      .array(z.string())
      .optional()
      .default([])
      .describe("在文件名/路径中匹配的关键字列表，如 ['项目总结', '财务']"),
    extensions: z
      .array(z.string())
      .optional()
      .default([])
      .describe("要搜索的文件扩展名列表，如 ['.pdf', '.xlsx', '.docx']"),
    dateFrom: z
      .string()
      .optional()
      .describe("修改时间起始（ISO 8601 格式），如 '2026-02-08T00:00:00.000Z'"),
    dateTo: z
      .string()
      .optional()
      .describe("修改时间截止（ISO 8601 格式），如 '2026-02-15T23:59:59.999Z'"),
    minSize: z
      .number()
      .optional()
      .describe("最小文件大小（字节），如 1048576 表示 1MB"),
    maxSize: z.number().optional().describe("最大文件大小（字节）"),
    namePattern: z
      .string()
      .optional()
      .describe("文件名需包含的子串，如 '报告'"),
    scope: z
      .string()
      .optional()
      .describe(
        "搜索范围路径（绝对路径），不指定则全盘搜索（glob 模式默认 C:\\）",
      ),
    maxResults: z.number().optional().default(20).describe("最大返回结果数"),
    withSummary: z
      .boolean()
      .optional()
      .default(false)
      .describe("是否附带文件内容摘要（前 5 个结果）"),
  },
  async ({
    keywords,
    extensions,
    dateFrom,
    dateTo,
    minSize,
    maxSize,
    namePattern,
    scope,
    maxResults,
    withSummary,
  }) => {
    log(
      "INFO",
      `smart_file_search start keywords=${JSON.stringify(keywords)} extensions=${JSON.stringify(extensions)} dateFrom=${dateFrom} dateTo=${dateTo} namePattern=${namePattern} scope=${scope || "全盘"} maxResults=${maxResults}`,
    );
    try {
      const normalizedScope = scope ? path.resolve(scope) : undefined;
      if (normalizedScope) {
        let scopeStat;
        try {
          scopeStat = await fs.stat(normalizedScope);
        } catch (err: any) {
          throw new Error(
            `搜索范围不存在: ${normalizedScope} (${err?.message || "ENOENT"})`,
          );
        }
        if (!scopeStat.isDirectory()) {
          throw new Error(`搜索范围不是目录: ${normalizedScope}`);
        }
      }

      // Build structured SearchParams directly from AI-provided fields
      const params: SearchParams = {
        keywords: keywords ?? [],
        extensions: (extensions ?? []).map((e) =>
          e.startsWith(".") ? e : `.${e}`,
        ),
        dateRange:
          dateFrom || dateTo
            ? {
                from: dateFrom ? new Date(dateFrom) : undefined,
                to: dateTo ? new Date(dateTo) : undefined,
              }
            : null,
        sizeRange:
          minSize !== undefined || maxSize !== undefined
            ? { min: minSize, max: maxSize }
            : null,
        namePattern: namePattern ?? null,
      };

      let results: SearchResult[] = [];
      let searchEngine = "unknown";

      // Try Everything first, fallback to glob
      try {
        results = await searchWithEverything(
          params,
          maxResults,
          normalizedScope,
        );
        searchEngine = "Everything";
        log("INFO", `Everything returned ${results.length} results`);
      } catch {
        log("INFO", "Everything not available, falling back to glob search");
        const searchScope = normalizedScope || "C:\\";
        results = await searchWithGlob(params, searchScope, maxResults);
        searchEngine = "glob";
        log("INFO", `Glob returned ${results.length} results`);
      }

      // Optionally add file summaries (max 5)
      if (withSummary) {
        const summaryCount = Math.min(results.length, 5);
        for (let i = 0; i < summaryCount; i++) {
          results[i].summary = await getFileSummary(results[i].path);
        }
      }

      const output = {
        searchEngine,
        totalResults: results.length,
        results: results.map((r) => ({
          name: r.name,
          path: r.path,
          size: formatFileSize(r.size),
          sizeBytes: r.size,
          modified: r.modified,
          ...(r.summary ? { summary: r.summary } : {}),
        })),
      };

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(output, null, 2),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `smart_file_search failed: ${err?.message || err}`);
      return {
        content: [
          {
            type: "text" as const,
            text: `搜索失败: ${err?.message || String(err)}`,
          },
        ],
        isError: true,
      };
    }
  },
);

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
