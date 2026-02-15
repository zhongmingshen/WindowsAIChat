import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import path from "path";
import { promises as fs } from "fs";
import pdfParse from "pdf-parse";
import { PDFDocument } from "pdf-lib";
import * as xlsx from "xlsx/xlsx.mjs";
import mammoth from "mammoth";
import JSZip from "jszip";

function log(level: "INFO" | "WARN" | "ERROR", message: string) {
  console.error(
    `[${new Date().toISOString()}] [${level}] [mcp-office-automation] ${message}`,
  );
}

process.on("uncaughtException", (err) => {
  log("ERROR", `uncaughtException: ${err.stack || err.message}`);
});

process.on("unhandledRejection", (reason) => {
  log("ERROR", `unhandledRejection: ${String(reason)}`);
});

const server = new McpServer({
  name: "mcp-office-automation",
  version: "1.0.0",
});

const MAX_OUTPUT = 100_000;
const MAX_PDF_SIZE_BYTES = 50 * 1024 * 1024;

function truncateOutput(text: string): string {
  if (text.length <= MAX_OUTPUT) return text;
  return `${text.slice(0, MAX_OUTPUT)}\n... (output truncated to 100KB)`;
}

async function ensureFileExists(filePath: string): Promise<string> {
  const resolved = path.resolve(filePath);
  const stat = await fs.stat(resolved).catch(() => null);
  if (!stat) {
    throw new Error(`File not found: ${resolved}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Path is not a file: ${resolved}`);
  }
  return resolved;
}

async function ensurePdfWithinLimit(filePath: string): Promise<void> {
  const stat = await fs.stat(filePath);
  if (stat.size > MAX_PDF_SIZE_BYTES) {
    throw new Error(
      `PDF file too large: ${(stat.size / 1024 / 1024).toFixed(2)}MB. Maximum allowed is 50MB.`,
    );
  }
}

async function ensureDirectoryExists(dirPath: string): Promise<string> {
  const resolved = path.resolve(dirPath);
  await fs.mkdir(resolved, { recursive: true });
  return resolved;
}

function parsePageSpec(
  pageSpec: string | undefined,
  totalPages: number,
): number[] {
  if (!pageSpec || !pageSpec.trim()) {
    return Array.from({ length: totalPages }, (_, index) => index);
  }

  const pageSet = new Set<number>();
  const chunks = pageSpec
    .split(",")
    .map((chunk) => chunk.trim())
    .filter(Boolean);

  for (const chunk of chunks) {
    if (chunk.includes("-")) {
      const [startRaw, endRaw] = chunk.split("-").map((v) => v.trim());
      const start = Number.parseInt(startRaw, 10);
      const end = Number.parseInt(endRaw, 10);
      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 1 ||
        end < start
      ) {
        throw new Error(
          `Invalid page range: ${chunk}. Use formats like \"1-3\" or \"1,3,5\".`,
        );
      }
      for (let page = start; page <= end; page += 1) {
        if (page > totalPages) {
          throw new Error(
            `Page ${page} out of range. Total pages: ${totalPages}.`,
          );
        }
        pageSet.add(page - 1);
      }
      continue;
    }

    const single = Number.parseInt(chunk, 10);
    if (!Number.isInteger(single) || single < 1) {
      throw new Error(`Invalid page number: ${chunk}.`);
    }
    if (single > totalPages) {
      throw new Error(
        `Page ${single} out of range. Total pages: ${totalPages}.`,
      );
    }
    pageSet.add(single - 1);
  }

  return Array.from(pageSet).sort((a, b) => a - b);
}

function parseJsonArrayInput(input: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    throw new Error(
      'inputPaths must be a valid JSON array string, e.g. ["a.pdf","b.pdf"]',
    );
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("inputPaths must be a non-empty JSON array.");
  }

  if (
    !parsed.every((item) => typeof item === "string" && item.trim().length > 0)
  ) {
    throw new Error(
      "inputPaths must contain only non-empty string file paths.",
    );
  }

  return parsed.map((item) => path.resolve(item));
}

function resolveSheet(
  workbook: xlsx.WorkBook,
  sheetName?: string,
): xlsx.WorkSheet {
  const selectedName = sheetName?.trim() || workbook.SheetNames[0];
  if (!selectedName) {
    throw new Error("Workbook contains no worksheets.");
  }
  const sheet = workbook.Sheets[selectedName];
  if (!sheet) {
    throw new Error(`Worksheet not found: ${selectedName}`);
  }
  return sheet;
}

function toReadableTable(rows: unknown[][]): string {
  if (!rows.length) return "No rows found.";
  return rows
    .map((row) =>
      row
        .map((cell) => {
          if (cell === null || cell === undefined) return "";
          return String(cell)
            .replace(/[\r\n]+/g, " ")
            .trim();
        })
        .join("\t"),
    )
    .join("\n");
}

function normalizeValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function findColumnIndex(headers: string[], column: string): number {
  const trimmed = column.trim();
  if (!trimmed) {
    throw new Error("column cannot be empty.");
  }

  if (/^\d+$/.test(trimmed)) {
    const idx = Number.parseInt(trimmed, 10) - 1;
    if (idx < 0 || idx >= headers.length) {
      throw new Error(
        `Column index out of range: ${trimmed}. Total columns: ${headers.length}.`,
      );
    }
    return idx;
  }

  const lower = trimmed.toLowerCase();
  const idx = headers.findIndex((header) => header.toLowerCase() === lower);
  if (idx < 0) {
    throw new Error(`Column not found: ${column}`);
  }
  return idx;
}

function compareByOperator(
  left: string,
  right: string,
  operator: string,
): boolean {
  const leftNum = Number(left);
  const rightNum = Number(right);
  const numericComparable =
    Number.isFinite(leftNum) && Number.isFinite(rightNum);

  switch (operator) {
    case "equals":
      return left.toLowerCase() === right.toLowerCase();
    case "contains":
      return left.toLowerCase().includes(right.toLowerCase());
    case "gt":
      return numericComparable ? leftNum > rightNum : left > right;
    case "lt":
      return numericComparable ? leftNum < rightNum : left < right;
    case "gte":
      return numericComparable ? leftNum >= rightNum : left >= right;
    case "lte":
      return numericComparable ? leftNum <= rightNum : left <= right;
    default:
      return false;
  }
}

function stripSimpleHtml(html: string): string {
  return html
    .replace(/<(h[1-6]|p|div|li|br)[^>]*>/gi, "\n")
    .replace(/<\/[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const OPENXML_PPT_EXTENSIONS = new Set([
  ".pptx",
  ".pptm",
  ".ppsx",
  ".ppsm",
  ".potx",
  ".potm",
]);

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    );
}

function extractSlideTextsFromXml(slideXml: string): string {
  const normalized = slideXml.replace(/<a:br\s*\/\s*>/g, "\n");
  const closeTag = "</a:t>";
  const chunks: string[] = [];

  let cursor = 0;
  while (cursor < normalized.length) {
    const openTagStart = normalized.indexOf("<a:t", cursor);
    if (openTagStart < 0) break;

    const openTagEnd = normalized.indexOf(">", openTagStart);
    if (openTagEnd < 0) break;

    const closeTagStart = normalized.indexOf(closeTag, openTagEnd + 1);
    if (closeTagStart < 0) break;

    const raw = normalized.slice(openTagEnd + 1, closeTagStart);
    const content = decodeXmlEntities(raw).trim();
    if (content) {
      chunks.push(content);
    }

    cursor = closeTagStart + closeTag.length;
  }

  return chunks.join("\n");
}

async function withTimeout<T>(
  task: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([task, timeoutPromise]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function parseSlideSpec(
  slideSpec: string | undefined,
  totalSlides: number,
): number[] {
  if (!slideSpec || !slideSpec.trim()) {
    return Array.from({ length: totalSlides }, (_, index) => index);
  }

  const slideSet = new Set<number>();
  const chunks = slideSpec
    .split(",")
    .map((chunk) => chunk.trim())
    .filter(Boolean);

  for (const chunk of chunks) {
    if (chunk.includes("-")) {
      const [startRaw, endRaw] = chunk.split("-").map((v) => v.trim());
      const start = Number.parseInt(startRaw, 10);
      const end = Number.parseInt(endRaw, 10);
      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 1 ||
        end < start
      ) {
        throw new Error(
          `Invalid slide range: ${chunk}. Use formats like \"1-10\" or \"1,3,5\".`,
        );
      }
      for (let slide = start; slide <= end; slide += 1) {
        if (slide > totalSlides) {
          throw new Error(
            `Slide ${slide} out of range. Total slides: ${totalSlides}.`,
          );
        }
        slideSet.add(slide - 1);
      }
      continue;
    }

    const single = Number.parseInt(chunk, 10);
    if (!Number.isInteger(single) || single < 1) {
      throw new Error(`Invalid slide number: ${chunk}.`);
    }
    if (single > totalSlides) {
      throw new Error(
        `Slide ${single} out of range. Total slides: ${totalSlides}.`,
      );
    }
    slideSet.add(single - 1);
  }

  return Array.from(slideSet).sort((a, b) => a - b);
}

async function getPptSlides(
  filePath: string,
): Promise<{ slideFiles: string[]; zip: JSZip }> {
  const ext = path.extname(filePath).toLowerCase();
  if (!OPENXML_PPT_EXTENSIONS.has(ext)) {
    throw new Error(
      `Unsupported PowerPoint format: ${ext}. Supported: .pptx/.pptm/.ppsx/.ppsm/.potx/.potm`,
    );
  }

  const bytes = await fs.readFile(filePath);
  const zip = await JSZip.loadAsync(bytes);
  const slideFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const aNum = Number.parseInt(
        a.match(/slide(\d+)\.xml$/i)?.[1] || "0",
        10,
      );
      const bNum = Number.parseInt(
        b.match(/slide(\d+)\.xml$/i)?.[1] || "0",
        10,
      );
      return aNum - bNum;
    });

  if (slideFiles.length === 0) {
    throw new Error("No slide XML files found in this PowerPoint document.");
  }

  return { slideFiles, zip };
}

async function extractPptOpenXmlText(
  filePath: string,
  options?: {
    slideRange?: string;
    maxSlides?: number;
    applyOutputLimit?: boolean;
  },
): Promise<{
  text: string;
  totalSlides: number;
  returnedSlides: number[];
  hasMore: boolean;
  nextSlideStart: number | null;
  truncated: boolean;
}> {
  const { slideFiles, zip } = await getPptSlides(filePath);
  const totalSlides = slideFiles.length;
  const allSelectedSlides = parseSlideSpec(options?.slideRange, totalSlides);

  const maxSlides = Math.max(1, Math.min(options?.maxSlides ?? 20, 200));
  const selectedSlides = allSelectedSlides.slice(0, maxSlides);
  const hasMoreByCount = allSelectedSlides.length > selectedSlides.length;
  const nextByCount = hasMoreByCount
    ? allSelectedSlides[selectedSlides.length] + 1
    : null;

  const slideOutputs: string[] = [];
  for (const slideIndex of selectedSlides) {
    const entry = zip.file(slideFiles[slideIndex]);
    if (!entry) continue;
    const xml = await entry.async("string");
    const text = extractSlideTextsFromXml(xml);
    slideOutputs.push(
      `--- Slide ${slideIndex + 1} ---\n${text || "(No text)"}`,
    );
  }

  const combined = slideOutputs.join("\n\n");
  const applyOutputLimit = options?.applyOutputLimit ?? true;
  const truncated = applyOutputLimit && combined.length > MAX_OUTPUT;
  const text = truncated ? truncateOutput(combined) : combined;
  const nextByTruncation =
    !hasMoreByCount && truncated && selectedSlides.length > 0
      ? selectedSlides[selectedSlides.length - 1] + 2
      : null;

  return {
    text,
    totalSlides,
    returnedSlides: selectedSlides.map((index) => index + 1),
    hasMore: hasMoreByCount || truncated,
    nextSlideStart: nextByCount ?? nextByTruncation,
    truncated,
  };
}

async function extractPdfText(
  filePath: string,
  pages?: string,
): Promise<string> {
  await ensurePdfWithinLimit(filePath);
  const bytes = await fs.readFile(filePath);
  const sourcePdf = await PDFDocument.load(bytes);
  const totalPages = sourcePdf.getPageCount();
  const pageIndexes = parsePageSpec(pages, totalPages);

  if (pageIndexes.length === totalPages) {
    const parsed = await pdfParse(Buffer.from(bytes));
    return truncateOutput(parsed.text.trim());
  }

  const pageTexts: string[] = [];
  for (const pageIndex of pageIndexes) {
    const pageDoc = await PDFDocument.create();
    const [copiedPage] = await pageDoc.copyPages(sourcePdf, [pageIndex]);
    pageDoc.addPage(copiedPage);
    const singleBytes = await pageDoc.save();
    const parsed = await pdfParse(Buffer.from(singleBytes));
    pageTexts.push(`--- Page ${pageIndex + 1} ---\n${parsed.text.trim()}`);
  }

  return truncateOutput(pageTexts.join("\n\n"));
}

server.tool(
  "pdf_extract",
  "Extract text from a PDF file, optionally only from specific pages.",
  {
    filePath: z.string().describe("Absolute or relative path to the PDF file."),
    pages: z
      .string()
      .optional()
      .describe('Optional page selector like "1-5" or "1,3,5".'),
  },
  async ({ filePath, pages }) => {
    log("INFO", `pdf_extract filePath=${filePath} pages=${pages || "<all>"}`);
    try {
      const resolvedPath = await ensureFileExists(filePath);
      const text = await extractPdfText(resolvedPath, pages);
      return {
        content: [
          { type: "text" as const, text: text || "No extractable text found." },
        ],
      };
    } catch (err: any) {
      log("ERROR", `pdf_extract failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

server.tool(
  "pdf_merge",
  "Merge multiple PDF files into one output PDF.",
  {
    inputPaths: z
      .string()
      .describe('JSON array string of PDF paths, e.g. ["a.pdf","b.pdf"].'),
    outputPath: z.string().describe("Output path for merged PDF."),
  },
  async ({ inputPaths, outputPath }) => {
    log("INFO", `pdf_merge outputPath=${outputPath}`);
    try {
      const resolvedInputs = parseJsonArrayInput(inputPaths);
      const outputResolved = path.resolve(outputPath);
      await ensureDirectoryExists(path.dirname(outputResolved));

      const merged = await PDFDocument.create();
      let mergedPages = 0;

      for (const inputPath of resolvedInputs) {
        const resolved = await ensureFileExists(inputPath);
        await ensurePdfWithinLimit(resolved);
        const bytes = await fs.readFile(resolved);
        const doc = await PDFDocument.load(bytes);
        const indices = doc.getPageIndices();
        const pagesToCopy = await merged.copyPages(doc, indices);
        for (const page of pagesToCopy) {
          merged.addPage(page);
          mergedPages += 1;
        }
      }

      const mergedBytes = await merged.save();
      await fs.writeFile(outputResolved, mergedBytes);

      return {
        content: [
          {
            type: "text" as const,
            text: `Merged ${resolvedInputs.length} PDF file(s), total ${mergedPages} page(s). Output: ${outputResolved}`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `pdf_merge failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

server.tool(
  "pdf_split",
  "Split a PDF into single-page PDF files.",
  {
    filePath: z.string().describe("Path to the input PDF file."),
    outputDir: z
      .string()
      .describe("Directory where split pages will be written."),
    pages: z
      .string()
      .optional()
      .describe(
        'Optional page selector like "1-3". If omitted, split all pages.',
      ),
  },
  async ({ filePath, outputDir, pages }) => {
    log(
      "INFO",
      `pdf_split filePath=${filePath} outputDir=${outputDir} pages=${pages || "<all>"}`,
    );
    try {
      const resolved = await ensureFileExists(filePath);
      await ensurePdfWithinLimit(resolved);

      const outputResolved = await ensureDirectoryExists(outputDir);
      const bytes = await fs.readFile(resolved);
      const source = await PDFDocument.load(bytes);
      const totalPages = source.getPageCount();
      const pageIndexes = parsePageSpec(pages, totalPages);
      const baseName = path.basename(resolved, path.extname(resolved));

      const createdFiles: string[] = [];
      for (const pageIndex of pageIndexes) {
        const target = await PDFDocument.create();
        const [copied] = await target.copyPages(source, [pageIndex]);
        target.addPage(copied);
        const outputBytes = await target.save();
        const outputFile = path.join(
          outputResolved,
          `${baseName}_page_${pageIndex + 1}.pdf`,
        );
        await fs.writeFile(outputFile, outputBytes);
        createdFiles.push(outputFile);
      }

      const preview = createdFiles.slice(0, 20).join("\n");
      const more =
        createdFiles.length > 20
          ? `\n... and ${createdFiles.length - 20} more files`
          : "";
      return {
        content: [
          {
            type: "text" as const,
            text: `Created ${createdFiles.length} split PDF file(s) in ${outputResolved}\n${preview}${more}`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `pdf_split failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

server.tool(
  "excel_read",
  "Read worksheet data from Excel or CSV and return as JSON or table text.",
  {
    filePath: z.string().describe("Path to the Excel/CSV file."),
    sheetName: z
      .string()
      .optional()
      .describe("Optional worksheet name. Default is first worksheet."),
    range: z.string().optional().describe('Optional cell range like "A1:D10".'),
    asJson: z
      .boolean()
      .optional()
      .default(false)
      .describe("If true, return JSON array. If false, return table text."),
  },
  async ({ filePath, sheetName, range, asJson }) => {
    log(
      "INFO",
      `excel_read filePath=${filePath} sheetName=${sheetName || "<first>"} range=${range || "<all>"} asJson=${asJson}`,
    );
    try {
      const resolved = await ensureFileExists(filePath);
      const workbook = xlsx.readFile(resolved, { cellDates: true });
      const sheet = resolveSheet(workbook, sheetName);
      const selectedRange = range?.trim() ? range.trim() : undefined;

      if (asJson) {
        const data = xlsx.utils.sheet_to_json<Record<string, unknown>>(sheet, {
          range: selectedRange,
          defval: "",
          raw: false,
        });
        return {
          content: [
            {
              type: "text" as const,
              text: truncateOutput(JSON.stringify(data, null, 2)),
            },
          ],
        };
      }

      const rows = xlsx.utils.sheet_to_json<unknown[]>(sheet, {
        range: selectedRange,
        header: 1,
        defval: "",
        raw: false,
      });

      return {
        content: [
          {
            type: "text" as const,
            text: truncateOutput(toReadableTable(rows)),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `excel_read failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

server.tool(
  "excel_filter",
  "Filter and sort worksheet rows by a column condition.",
  {
    filePath: z.string().describe("Path to the Excel/CSV file."),
    sheetName: z
      .string()
      .optional()
      .describe("Optional worksheet name. Default is first worksheet."),
    column: z
      .string()
      .describe(
        "Column name from header row or 1-based column index as string.",
      ),
    operator: z
      .enum(["equals", "contains", "gt", "lt", "gte", "lte"])
      .describe("Comparison operator for filtering rows."),
    value: z.string().describe("Comparison value used for filtering."),
    sortBy: z
      .string()
      .optional()
      .describe("Optional column name or 1-based index to sort by."),
    sortOrder: z
      .enum(["asc", "desc"])
      .optional()
      .default("asc")
      .describe("Sort order when sortBy is provided."),
  },
  async ({
    filePath,
    sheetName,
    column,
    operator,
    value,
    sortBy,
    sortOrder,
  }) => {
    log(
      "INFO",
      `excel_filter filePath=${filePath} column=${column} operator=${operator} sortBy=${sortBy || "<none>"} sortOrder=${sortOrder}`,
    );
    try {
      const resolved = await ensureFileExists(filePath);
      const workbook = xlsx.readFile(resolved, { cellDates: true });
      const sheet = resolveSheet(workbook, sheetName);

      const rows = xlsx.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1,
        defval: "",
        raw: false,
      });

      if (rows.length === 0) {
        return {
          content: [
            { type: "text" as const, text: "No data found in worksheet." },
          ],
        };
      }

      const headers = (rows[0] as unknown[]).map((header, index) => {
        const normalized = normalizeValue(header);
        return normalized || `Column${index + 1}`;
      });

      const dataRows = rows.slice(1).map((row) => {
        const cells = row as unknown[];
        const fullCells = headers.map((_, index) =>
          normalizeValue(cells[index]),
        );
        return fullCells;
      });

      const filterIndex = findColumnIndex(headers, column);
      const filtered = dataRows.filter((row) =>
        compareByOperator(row[filterIndex], value, operator),
      );

      if (sortBy && sortBy.trim()) {
        const sortIndex = findColumnIndex(headers, sortBy);
        filtered.sort((a, b) => {
          const left = a[sortIndex];
          const right = b[sortIndex];

          const leftNum = Number(left);
          const rightNum = Number(right);
          const numericComparable =
            Number.isFinite(leftNum) && Number.isFinite(rightNum);

          const result = numericComparable
            ? leftNum - rightNum
            : left.localeCompare(right, "zh-CN");
          return sortOrder === "desc" ? -result : result;
        });
      }

      const outputRows = [headers, ...filtered];
      const tableText = toReadableTable(outputRows);

      return {
        content: [
          {
            type: "text" as const,
            text: truncateOutput(
              `Matched rows: ${filtered.length}\n\n${tableText}`,
            ),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `excel_filter failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

server.tool(
  "ppt_extract",
  "Extract text content from PowerPoint OpenXML files (.pptx/.pptm/.ppsx/.ppsm/.potx/.potm).",
  {
    filePath: z
      .string()
      .describe("Path to the PowerPoint file (OpenXML formats only)."),
    slideRange: z
      .string()
      .optional()
      .describe(
        'Optional slide selector like "1-20" or "1,3,5". If omitted, starts from the beginning.',
      ),
    maxSlides: z
      .number()
      .optional()
      .default(20)
      .describe(
        "Maximum number of slides to return in one call (default 20, max 200).",
      ),
  },
  async ({ filePath, slideRange, maxSlides }) => {
    log(
      "INFO",
      `ppt_extract filePath=${filePath} slideRange=${slideRange || "<auto>"} maxSlides=${maxSlides}`,
    );
    try {
      const resolved = await ensureFileExists(filePath);
      const startedAt = Date.now();
      const extraction = await withTimeout(
        extractPptOpenXmlText(resolved, {
          slideRange,
          maxSlides,
          applyOutputLimit: true,
        }),
        25_000,
        "ppt_extract",
      );
      log(
        "INFO",
        `ppt_extract done slides=${extraction.returnedSlides.length} total=${extraction.totalSlides} truncated=${extraction.truncated} hasMore=${extraction.hasMore} elapsedMs=${Date.now() - startedAt}`,
      );

      const result = {
        metadata: {
          filePath: resolved,
          totalSlides: extraction.totalSlides,
          returnedSlides: extraction.returnedSlides,
          requestedSlideRange: slideRange || "auto",
          maxSlides,
          hasMore: extraction.hasMore,
          nextSlideStart: extraction.nextSlideStart,
          truncated: extraction.truncated,
          outputLimitBytes: MAX_OUTPUT,
        },
        content: extraction.text || "No extractable text found.",
      };

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `ppt_extract failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

server.tool(
  "word_extract",
  "Extract text content from a DOCX file while preserving basic heading/paragraph structure.",
  {
    filePath: z.string().describe("Path to the .docx file."),
  },
  async ({ filePath }) => {
    log("INFO", `word_extract filePath=${filePath}`);
    try {
      const resolved = await ensureFileExists(filePath);
      if (path.extname(resolved).toLowerCase() !== ".docx") {
        throw new Error("word_extract only supports .docx files.");
      }

      const result = await mammoth.convertToHtml({ path: resolved });
      const text = stripSimpleHtml(result.value);

      return {
        content: [
          {
            type: "text" as const,
            text: truncateOutput(text || "No extractable text found."),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `word_extract failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

server.tool(
  "document_convert",
  "Convert office documents between supported formats: PDF->txt, DOCX->txt/html, PPT(OpenXML)->txt, XLSX/CSV->csv/json.",
  {
    inputPath: z.string().describe("Path to source document."),
    outputFormat: z
      .enum(["txt", "csv", "json", "html"])
      .describe("Output format."),
    outputPath: z
      .string()
      .optional()
      .describe(
        "Optional output file path. Defaults to same folder with changed extension.",
      ),
  },
  async ({ inputPath, outputFormat, outputPath }) => {
    log(
      "INFO",
      `document_convert inputPath=${inputPath} outputFormat=${outputFormat} outputPath=${outputPath || "<auto>"}`,
    );
    try {
      const resolvedInput = await ensureFileExists(inputPath);
      const inputExt = path.extname(resolvedInput).toLowerCase();
      const defaultOutput = path.join(
        path.dirname(resolvedInput),
        `${path.basename(resolvedInput, inputExt)}.${outputFormat}`,
      );
      const resolvedOutput = path.resolve(outputPath || defaultOutput);
      await ensureDirectoryExists(path.dirname(resolvedOutput));

      let outputContent = "";

      if (inputExt === ".pdf" && outputFormat === "txt") {
        outputContent = await extractPdfText(resolvedInput);
        await fs.writeFile(resolvedOutput, outputContent, "utf-8");
      } else if (
        OPENXML_PPT_EXTENSIONS.has(inputExt) &&
        outputFormat === "txt"
      ) {
        const extraction = await extractPptOpenXmlText(resolvedInput, {
          applyOutputLimit: false,
          maxSlides: 200,
        });
        outputContent = extraction.text;
        await fs.writeFile(resolvedOutput, outputContent, "utf-8");
      } else if (inputExt === ".docx" && outputFormat === "txt") {
        const result = await mammoth.extractRawText({ path: resolvedInput });
        outputContent = result.value.trim();
        await fs.writeFile(resolvedOutput, outputContent, "utf-8");
      } else if (inputExt === ".docx" && outputFormat === "html") {
        const result = await mammoth.convertToHtml({ path: resolvedInput });
        outputContent = result.value;
        await fs.writeFile(resolvedOutput, outputContent, "utf-8");
      } else if (
        [".xlsx", ".xls", ".csv"].includes(inputExt) &&
        outputFormat === "csv"
      ) {
        const workbook = xlsx.readFile(resolvedInput, { cellDates: true });
        const sheet = resolveSheet(workbook);
        outputContent = xlsx.utils.sheet_to_csv(sheet);
        await fs.writeFile(resolvedOutput, outputContent, "utf-8");
      } else if (
        [".xlsx", ".xls", ".csv"].includes(inputExt) &&
        outputFormat === "json"
      ) {
        const workbook = xlsx.readFile(resolvedInput, { cellDates: true });
        const sheet = resolveSheet(workbook);
        const jsonData = xlsx.utils.sheet_to_json<Record<string, unknown>>(
          sheet,
          {
            defval: "",
            raw: false,
          },
        );
        outputContent = JSON.stringify(jsonData, null, 2);
        await fs.writeFile(resolvedOutput, outputContent, "utf-8");
      } else {
        throw new Error(
          `Unsupported conversion: ${inputExt} -> ${outputFormat}. Supported: PDF->txt, DOCX->txt/html, PPT(OpenXML: .pptx/.pptm/.ppsx/.ppsm/.potx/.potm)->txt, XLSX/XLS/CSV->csv/json.`,
        );
      }

      return {
        content: [
          {
            type: "text" as const,
            text: `Converted successfully. Output: ${resolvedOutput}`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `document_convert failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── Excel Write ──────────────────────────────────────────────────

server.tool(
  "excel_write",
  "Create or update an Excel (.xlsx) file. Can create new files, add/overwrite sheets, or update specific cells in existing sheets.",
  {
    filePath: z
      .string()
      .describe(
        "Path to the Excel file (.xlsx). Will be created if it does not exist.",
      ),
    sheetName: z
      .string()
      .optional()
      .default("Sheet1")
      .describe("Worksheet name. Default is 'Sheet1'."),
    data: z
      .string()
      .describe(
        'Data to write. Supports two formats:\n1) JSON array of arrays: [[\"Name\",\"Age\"],[\"Alice\",30]]\n2) JSON array of objects: [{\"Name\":\"Alice\",\"Age\":30}]',
      ),
    startCell: z
      .string()
      .optional()
      .default("A1")
      .describe(
        "Top-left cell for writing data (e.g. 'A1', 'C5'). Default is 'A1'.",
      ),
    mode: z
      .enum(["overwrite", "append", "update"])
      .optional()
      .default("overwrite")
      .describe(
        "'overwrite': replace entire sheet (default). 'append': add rows after existing data. 'update': merge into existing sheet at startCell.",
      ),
  },
  async ({ filePath, sheetName, data, startCell, mode }) => {
    log(
      "INFO",
      `excel_write filePath=${filePath} sheet=${sheetName} mode=${mode} startCell=${startCell}`,
    );
    try {
      const resolved = path.resolve(filePath);
      await ensureDirectoryExists(path.dirname(resolved));

      let parsedData: unknown;
      try {
        parsedData = JSON.parse(data);
      } catch {
        throw new Error(
          "data must be a valid JSON string. Use array of arrays or array of objects.",
        );
      }

      if (!Array.isArray(parsedData) || parsedData.length === 0) {
        throw new Error("data must be a non-empty array.");
      }

      // Load existing workbook or create new
      let workbook: xlsx.WorkBook;
      const fileExists = await fs.stat(resolved).catch(() => null);
      if (fileExists) {
        workbook = xlsx.readFile(resolved, { cellDates: true });
      } else {
        workbook = xlsx.utils.book_new();
      }

      const sheetKey = sheetName || "Sheet1";

      if (mode === "overwrite" || !workbook.Sheets[sheetKey]) {
        // Create new sheet from data
        let newSheet: xlsx.WorkSheet;
        if (Array.isArray(parsedData[0])) {
          // Array of arrays
          newSheet = xlsx.utils.aoa_to_sheet(
            parsedData as unknown[][],
            {
              origin: startCell,
            } as any,
          );
        } else {
          // Array of objects
          newSheet = xlsx.utils.json_to_sheet(
            parsedData as Record<string, unknown>[],
            { origin: startCell } as any,
          );
        }

        if (workbook.SheetNames.includes(sheetKey)) {
          workbook.Sheets[sheetKey] = newSheet;
        } else {
          xlsx.utils.book_append_sheet(workbook, newSheet, sheetKey);
        }
      } else if (mode === "append") {
        // Append rows to existing sheet
        const existingSheet = workbook.Sheets[sheetKey];
        if (Array.isArray(parsedData[0])) {
          xlsx.utils.sheet_add_aoa(existingSheet, parsedData as unknown[][], {
            origin: -1, // append after last row
          });
        } else {
          xlsx.utils.sheet_add_json(
            existingSheet,
            parsedData as Record<string, unknown>[],
            { origin: -1, skipHeader: true },
          );
        }
      } else if (mode === "update") {
        // Update specific cells in existing sheet
        const existingSheet = workbook.Sheets[sheetKey];
        if (Array.isArray(parsedData[0])) {
          xlsx.utils.sheet_add_aoa(existingSheet, parsedData as unknown[][], {
            origin: startCell,
          });
        } else {
          xlsx.utils.sheet_add_json(
            existingSheet,
            parsedData as Record<string, unknown>[],
            { origin: startCell },
          );
        }
      }

      xlsx.writeFile(workbook, resolved);
      const rowCount = Array.isArray(parsedData) ? parsedData.length : 0;
      log(
        "INFO",
        `excel_write success: ${resolved}, rows=${rowCount}, mode=${mode}`,
      );

      return {
        content: [
          {
            type: "text" as const,
            text: `Successfully wrote ${rowCount} rows to ${resolved} (sheet: ${sheetKey}, mode: ${mode})`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `excel_write failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── Word Write ───────────────────────────────────────────────────

server.tool(
  "word_write",
  "Create a DOCX file from structured content. Supports headings, paragraphs, bold/italic text, and bullet lists.",
  {
    filePath: z
      .string()
      .describe(
        "Path to the output .docx file. Will be created or overwritten.",
      ),
    content: z
      .string()
      .describe(
        'JSON array of content blocks. Each block: { "type": "heading"|"paragraph"|"list", "text": "...", "level": 1-6 (for heading), "items": ["..."] (for list), "bold": true/false, "italic": true/false }. Example: [{"type":"heading","text":"Title","level":1},{"type":"paragraph","text":"Hello world"}]',
      ),
  },
  async ({ filePath, content }) => {
    log("INFO", `word_write filePath=${filePath}`);
    try {
      const resolved = path.resolve(filePath);
      await ensureDirectoryExists(path.dirname(resolved));

      if (path.extname(resolved).toLowerCase() !== ".docx") {
        throw new Error("word_write only supports .docx output files.");
      }

      let blocks: ContentBlock[];
      try {
        blocks = JSON.parse(content);
      } catch {
        throw new Error(
          "content must be a valid JSON array of content blocks.",
        );
      }

      if (!Array.isArray(blocks) || blocks.length === 0) {
        throw new Error("content must be a non-empty array of content blocks.");
      }

      // Build a minimal DOCX using JSZip (OpenXML format)
      const zip = new JSZip();

      // [Content_Types].xml
      zip.file(
        "[Content_Types].xml",
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          "</Types>",
      );

      // _rels/.rels
      zip.file(
        "_rels/.rels",
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
          "</Relationships>",
      );

      // word/_rels/document.xml.rels
      zip.file(
        "word/_rels/document.xml.rels",
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          "</Relationships>",
      );

      // Build document.xml body
      let bodyXml = "";
      for (const block of blocks) {
        if (block.type === "heading") {
          const level = Math.max(1, Math.min(block.level ?? 1, 6));
          bodyXml += `<w:p><w:pPr><w:pStyle w:val="Heading${level}"/></w:pPr>`;
          bodyXml += buildRunXml(block.text || "", block.bold, block.italic);
          bodyXml += "</w:p>";
        } else if (block.type === "list" && Array.isArray(block.items)) {
          for (const item of block.items) {
            bodyXml += `<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>`;
            bodyXml += buildRunXml(String(item), block.bold, block.italic);
            bodyXml += "</w:p>";
          }
        } else {
          // paragraph (default)
          bodyXml += "<w:p>";
          bodyXml += buildRunXml(block.text || "", block.bold, block.italic);
          bodyXml += "</w:p>";
        }
      }

      const documentXml =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<w:document xmlns:wpc="http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas" ' +
        'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
        'xmlns:o="urn:schemas-microsoft-com:office:office" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
        'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" ' +
        'xmlns:v="urn:schemas-microsoft-com:vml" ' +
        'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
        'xmlns:w10="urn:schemas-microsoft-com:office:word" ' +
        'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
        'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" ' +
        'xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" ' +
        'xmlns:wpi="http://schemas.microsoft.com/office/word/2010/wordprocessingInk" ' +
        'xmlns:wne="http://schemas.microsoft.com/office/word/2006/wordml" ' +
        'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ' +
        'mc:Ignorable="w14 wp14">' +
        "<w:body>" +
        bodyXml +
        "</w:body></w:document>";

      zip.file("word/document.xml", documentXml);

      const buffer = await zip.generateAsync({ type: "nodebuffer" });
      await fs.writeFile(resolved, buffer);

      log("INFO", `word_write success: ${resolved}, blocks=${blocks.length}`);
      return {
        content: [
          {
            type: "text" as const,
            text: `Successfully created DOCX with ${blocks.length} content blocks: ${resolved}`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `word_write failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

interface ContentBlock {
  type: "heading" | "paragraph" | "list";
  text?: string;
  level?: number;
  items?: string[];
  bold?: boolean;
  italic?: boolean;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildRunXml(text: string, bold?: boolean, italic?: boolean): string {
  let rPr = "";
  if (bold || italic) {
    rPr = "<w:rPr>";
    if (bold) rPr += "<w:b/>";
    if (italic) rPr += "<w:i/>";
    rPr += "</w:rPr>";
  }
  return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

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
