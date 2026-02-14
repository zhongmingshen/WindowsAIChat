import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as fs from "fs/promises";
import * as path from "path";

function log(level: "INFO" | "WARN" | "ERROR", message: string) {
  console.error(
    `[${new Date().toISOString()}] [${level}] [mcp-file-editor] ${message}`,
  );
}

process.on("uncaughtException", (err) => {
  log("ERROR", `uncaughtException: ${err.stack || err.message}`);
});

process.on("unhandledRejection", (reason) => {
  log("ERROR", `unhandledRejection: ${String(reason)}`);
});

const server = new McpServer({
  name: "mcp-file-editor",
  version: "1.0.0",
});

// ─── file_write ────────────────────────────────────────────
server.tool(
  "file_write",
  "Write content to a file, creating it and any parent directories if they don't exist. Overwrites existing content.",
  {
    filePath: z.string().describe("Absolute path to the file to write"),
    content: z.string().describe("The content to write to the file"),
    encoding: z
      .string()
      .optional()
      .default("utf-8")
      .describe("File encoding, default utf-8"),
  },
  async ({ filePath: fp, content, encoding }) => {
    log("INFO", `file_write start filePath=${fp} contentLen=${content.length}`);
    try {
      const resolvedPath = path.resolve(fp);
      await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
      await fs.writeFile(resolvedPath, content, encoding as BufferEncoding);

      return {
        content: [
          {
            type: "text" as const,
            text: `Successfully wrote ${content.length} characters to ${resolvedPath}`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `file_write failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── file_replace ──────────────────────────────────────────
server.tool(
  "file_replace",
  "Replace exact string occurrences in a file. The oldString must match exactly (including whitespace and indentation).",
  {
    filePath: z.string().describe("Absolute path to the file"),
    oldString: z.string().describe("The exact string to find and replace"),
    newString: z.string().describe("The string to replace with"),
    replaceAll: z
      .boolean()
      .optional()
      .default(false)
      .describe("Replace all occurrences (default: first only)"),
  },
  async ({ filePath: fp, oldString, newString, replaceAll }) => {
    log(
      "INFO",
      `file_replace start filePath=${fp} replaceAll=${replaceAll} oldLen=${oldString.length} newLen=${newString.length}`,
    );
    try {
      const resolvedPath = path.resolve(fp);
      let content = await fs.readFile(resolvedPath, "utf-8");

      const count = content.split(oldString).length - 1;
      if (count === 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Error: oldString not found in the file. Make sure it matches exactly including whitespace.",
            },
          ],
          isError: true,
        };
      }

      if (replaceAll) {
        content = content.replaceAll(oldString, newString);
      } else {
        content = content.replace(oldString, newString);
      }

      await fs.writeFile(resolvedPath, content, "utf-8");

      const replacedCount = replaceAll ? count : 1;
      return {
        content: [
          {
            type: "text" as const,
            text: `Successfully replaced ${replacedCount} occurrence(s) in ${resolvedPath}`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `file_replace failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── content_region_replace ────────────────────────────────
server.tool(
  "content_region_replace",
  "Replace content in a specific line range of a file (1-based, inclusive). Useful for replacing a block of code by line numbers.",
  {
    filePath: z.string().describe("Absolute path to the file"),
    startLine: z.number().describe("Start line number (1-based, inclusive)"),
    endLine: z.number().describe("End line number (1-based, inclusive)"),
    newContent: z
      .string()
      .describe(
        "The new content to insert in place of the specified line range",
      ),
  },
  async ({ filePath: fp, startLine, endLine, newContent }) => {
    log(
      "INFO",
      `content_region_replace start filePath=${fp} startLine=${startLine} endLine=${endLine} newLen=${newContent.length}`,
    );
    try {
      const resolvedPath = path.resolve(fp);
      const content = await fs.readFile(resolvedPath, "utf-8");
      const lines = content.split("\n");

      if (startLine < 1 || endLine < startLine || startLine > lines.length) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: Invalid line range. File has ${lines.length} lines. Requested: ${startLine}-${endLine}`,
            },
          ],
          isError: true,
        };
      }

      const clampedEnd = Math.min(endLine, lines.length);
      const before = lines.slice(0, startLine - 1);
      const after = lines.slice(clampedEnd);
      const newLines = newContent.split("\n");
      const result = [...before, ...newLines, ...after].join("\n");

      await fs.writeFile(resolvedPath, result, "utf-8");

      return {
        content: [
          {
            type: "text" as const,
            text: `Successfully replaced lines ${startLine}-${clampedEnd} (${clampedEnd - startLine + 1} lines) with ${newLines.length} lines in ${resolvedPath}`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `content_region_replace failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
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
