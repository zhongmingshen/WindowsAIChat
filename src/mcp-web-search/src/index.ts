import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as fs from "fs/promises";
import * as path from "path";

function log(level: "INFO" | "WARN" | "ERROR", message: string) {
  console.error(
    `[${new Date().toISOString()}] [${level}] [mcp-web-search] ${message}`,
  );
}

process.on("uncaughtException", (err) => {
  log("ERROR", `uncaughtException: ${err.stack || err.message}`);
});

process.on("unhandledRejection", (reason) => {
  log("ERROR", `unhandledRejection: ${String(reason)}`);
});

// SearXNG instance URL (configurable via env)
const SEARXNG_URL = process.env.SEARXNG_URL || "http://localhost:10280";
const MAX_FETCH_SIZE = 200_000; // 200KB max page content
const FALLBACK_TIMEOUT_MS = 15000;
const MAX_SEARCH_HISTORY = 200;

const server = new McpServer({
  name: "mcp-web-search",
  version: "1.0.0",
});

interface SearchEntry {
  query: string;
  timestamp: string;
  resultCount: number;
  provider: string;
}

const searchHistory: SearchEntry[] = [];

// ─── web_search ────────────────────────────────────────────
server.tool(
  "web_search",
  "Search the web using a self-hosted SearXNG instance. Returns search results with titles, URLs, and snippets.",
  {
    query: z.string().describe("Search query string"),
    categories: z
      .string()
      .optional()
      .default("general")
      .describe(
        "Search categories: general, images, videos, news, science, files, music",
      ),
    language: z
      .string()
      .optional()
      .default("auto")
      .describe("Search language, e.g. 'zh-CN', 'en-US', 'auto'"),
    maxResults: z
      .number()
      .optional()
      .default(10)
      .describe("Maximum number of results to return"),
  },
  async ({ query, categories, language, maxResults }) => {
    log(
      "INFO",
      `web_search start query=${query} categories=${categories} language=${language} maxResults=${maxResults}`,
    );
    try {
      try {
        const result = await searchWithSearxng(
          query,
          categories,
          language,
          maxResults,
        );
        appendSearchHistory(query, result.returned, result.provider);
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (primaryErr: any) {
        log(
          "WARN",
          `searxng primary failed: ${primaryErr?.message || primaryErr}`,
        );
        try {
          const htmlFallback = await searchWithSearxngHtml(
            query,
            categories,
            language,
            maxResults,
          );
          appendSearchHistory(
            query,
            htmlFallback.returned,
            htmlFallback.provider,
          );
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify(
                  {
                    ...htmlFallback,
                    warning:
                      `SearXNG JSON API unavailable at ${SEARXNG_URL}. ` +
                      `Used SearXNG HTML fallback parser. ` +
                      `Reason: ${primaryErr?.message || "unknown"}`,
                  },
                  null,
                  2,
                ),
              },
            ],
          };
        } catch (htmlErr: any) {
          log(
            "WARN",
            `searxng html fallback failed: ${htmlErr?.message || htmlErr}`,
          );
        }

        const fallback = await searchWithFallback(query, language, maxResults);
        appendSearchHistory(query, fallback.returned, fallback.provider);
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  ...fallback,
                  warning:
                    `SearXNG unavailable at ${SEARXNG_URL}. Used fallback search provider. ` +
                    `Reason: ${primaryErr?.message || "unknown"}`,
                },
                null,
                2,
              ),
            },
          ],
        };
      }
    } catch (err: any) {
      log("ERROR", `web_search failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── search_history ───────────────────────────────────────
server.tool(
  "search_history",
  "View web search history with optional text filter.",
  {
    limit: z
      .number()
      .optional()
      .default(20)
      .describe("Maximum number of records to return"),
    search: z
      .string()
      .optional()
      .describe("Optional keyword filter for query text"),
  },
  async ({ limit, search }) => {
    try {
      const keyword = search?.trim().toLowerCase();
      const filtered = searchHistory.filter((entry) => {
        if (!keyword) return true;
        return entry.query.toLowerCase().includes(keyword);
      });

      const items = filtered.slice().reverse().slice(0, Math.max(1, limit));

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                total: searchHistory.length,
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

// ─── search_filtered ──────────────────────────────────────
server.tool(
  "search_filtered",
  "Search with advanced filters including time range and excluded domains.",
  {
    query: z.string().describe("Search query"),
    timeRange: z
      .enum(["day", "week", "month", "year", "all"])
      .optional()
      .default("all")
      .describe("Time range filter"),
    language: z
      .string()
      .optional()
      .default("zh-CN")
      .describe("Search language"),
    maxResults: z.number().optional().default(10).describe("Maximum results"),
    excludeDomains: z
      .string()
      .optional()
      .describe("Comma-separated domains to exclude"),
  },
  async ({ query, timeRange, language, maxResults, excludeDomains }) => {
    log(
      "INFO",
      `search_filtered start query=${query} timeRange=${timeRange} language=${language} maxResults=${maxResults}`,
    );
    try {
      let result: SearchOutput;
      try {
        result = await searchWithSearxng(
          query,
          "general",
          language,
          maxResults,
          timeRange,
        );
      } catch {
        result = await searchWithFallback(query, language, maxResults);
      }

      const excluded = parseCommaSeparated(excludeDomains);
      const filteredResults =
        excluded.length === 0
          ? result.results
          : result.results.filter((item) => {
              try {
                const host = new URL(item.url).hostname.toLowerCase();
                return !excluded.some(
                  (domain) => host === domain || host.endsWith(`.${domain}`),
                );
              } catch {
                return true;
              }
            });

      const limited = filteredResults.slice(0, maxResults);
      appendSearchHistory(query, limited.length, `${result.provider}-filtered`);

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                query,
                timeRange,
                language,
                excludeDomains: excluded,
                provider: result.provider,
                totalResults: filteredResults.length,
                returned: limited.length,
                results: limited,
              },
              null,
              2,
            ),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `search_filtered failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── local_search ─────────────────────────────────────────
server.tool(
  "local_search",
  "Search content in local files across one or more directories.",
  {
    query: z.string().describe("Search text"),
    searchPaths: z
      .string()
      .describe("JSON array string of directories to search"),
    fileTypes: z
      .string()
      .optional()
      .describe("Optional extension filter, e.g. '.txt,.md,.json'"),
    maxResults: z
      .number()
      .optional()
      .default(20)
      .describe("Maximum matches to return"),
  },
  async ({ query, searchPaths, fileTypes, maxResults }) => {
    log(
      "INFO",
      `local_search start query=${query} fileTypes=${fileTypes || "<all>"} maxResults=${maxResults}`,
    );
    try {
      const roots = parseJsonStringArray(searchPaths, "searchPaths").map((p) =>
        path.resolve(p),
      );
      const extFilter = parseExtensions(fileTypes);
      const result: Array<{ path: string; lineNumber: number; line: string }> =
        [];
      const queryLower = query.toLowerCase();

      for (const root of roots) {
        await walkFiles(root, async (filePath) => {
          if (result.length >= maxResults) return;
          if (extFilter.size > 0) {
            const ext = path.extname(filePath).toLowerCase();
            if (!extFilter.has(ext)) {
              return;
            }
          }

          const stat = await fs.stat(filePath);
          if (stat.size > 2_000_000) {
            return;
          }

          let content: string;
          try {
            content = await fs.readFile(filePath, "utf-8");
          } catch {
            return;
          }

          const lines = content.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].toLowerCase().includes(queryLower)) {
              result.push({
                path: filePath,
                lineNumber: i + 1,
                line: lines[i].trim(),
              });
              if (result.length >= maxResults) {
                break;
              }
            }
          }
        });

        if (result.length >= maxResults) {
          break;
        }
      }

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                query,
                searchedPaths: roots,
                fileTypes: Array.from(extFilter),
                returned: result.length,
                matches: result,
              },
              null,
              2,
            ),
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `local_search failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── web_fetch ─────────────────────────────────────────────
server.tool(
  "web_fetch",
  "Fetch the content of a web page and extract its main text. Useful for reading articles, documentation, etc.",
  {
    url: z.string().url().describe("URL of the web page to fetch"),
    maxLength: z
      .number()
      .optional()
      .default(50000)
      .describe("Maximum characters of content to return"),
  },
  async ({ url, maxLength }) => {
    log("INFO", `web_fetch start url=${url} maxLength=${maxLength}`);
    try {
      const response = await fetch(url, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
        signal: AbortSignal.timeout(20000),
        redirect: "follow",
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const contentType = response.headers.get("content-type") || "";

      // Handle non-HTML content
      if (!contentType.includes("html") && !contentType.includes("text")) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Non-text content: ${contentType} (${response.headers.get("content-length") || "unknown"} bytes)`,
            },
          ],
        };
      }

      let html = await response.text();
      if (html.length > MAX_FETCH_SIZE) {
        html = html.slice(0, MAX_FETCH_SIZE);
      }

      // Extract text content from HTML
      const text = extractText(html);
      const truncated =
        text.length > maxLength
          ? text.slice(0, maxLength) + "\n... (truncated)"
          : text;

      return {
        content: [
          {
            type: "text" as const,
            text: `URL: ${url}\nContent-Type: ${contentType}\nLength: ${text.length} chars\n\n${truncated}`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `web_fetch failed: ${err?.message || err}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── Simple HTML text extractor ────────────────────────────
function extractText(html: string): string {
  // Remove script and style tags with content
  let text = html.replace(/<script[\s\S]*?<\/script>/gi, "");
  text = text.replace(/<style[\s\S]*?<\/style>/gi, "");
  text = text.replace(/<nav[\s\S]*?<\/nav>/gi, "");
  text = text.replace(/<header[\s\S]*?<\/header>/gi, "");
  text = text.replace(/<footer[\s\S]*?<\/footer>/gi, "");

  // Remove all HTML tags
  text = text.replace(/<[^>]+>/g, " ");

  // Decode common HTML entities
  text = text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");

  // Normalize whitespace
  text = text.replace(/\s+/g, " ").trim();

  // Split into lines and remove empty ones
  const lines = text.split(/\s{2,}/).filter((l) => l.trim().length > 0);

  return lines.join("\n");
}

// ─── Types ─────────────────────────────────────────────────
interface SearxngResponse {
  results: SearxngResult[];
  number_of_results?: number;
}

interface SearxngResult {
  title: string;
  url: string;
  content?: string;
  engine: string;
}

interface SearchOutput {
  query: string;
  totalResults: number;
  returned: number;
  provider: string;
  results: Array<{
    index: number;
    title: string;
    url: string;
    snippet: string;
    engine: string;
  }>;
}

async function searchWithSearxng(
  query: string,
  categories: string,
  language: string,
  maxResults: number,
  timeRange: "day" | "week" | "month" | "year" | "all" = "all",
): Promise<SearchOutput> {
  const params = new URLSearchParams({
    q: query,
    format: "json",
    categories: categories || "general",
    language: language || "auto",
  });

  if (timeRange && timeRange !== "all") {
    params.set("time_range", timeRange);
  }

  const response = await fetch(`${SEARXNG_URL}/search?${params}`, {
    headers: {
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(FALLBACK_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(
      `SearXNG returned ${response.status}: ${response.statusText}. ` +
        `Make sure SearXNG is running at ${SEARXNG_URL}`,
    );
  }

  const data = (await response.json()) as SearxngResponse;
  const results = (data.results || []).slice(0, maxResults);

  return {
    query,
    totalResults: data.number_of_results || results.length,
    returned: results.length,
    provider: "searxng",
    results: results.map((r, i) => ({
      index: i + 1,
      title: r.title,
      url: r.url,
      snippet: r.content || "",
      engine: r.engine,
    })),
  };
}

function appendSearchHistory(
  query: string,
  resultCount: number,
  provider: string,
): void {
  searchHistory.push({
    query,
    timestamp: new Date().toISOString(),
    resultCount,
    provider,
  });
  if (searchHistory.length > MAX_SEARCH_HISTORY) {
    searchHistory.splice(0, searchHistory.length - MAX_SEARCH_HISTORY);
  }
}

function parseCommaSeparated(value?: string): string[] {
  if (!value?.trim()) {
    return [];
  }
  return value
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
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

function parseExtensions(fileTypes?: string): Set<string> {
  if (!fileTypes?.trim()) {
    return new Set<string>();
  }
  const values = fileTypes
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
    .map((ext) => (ext.startsWith(".") ? ext : `.${ext}`));
  return new Set(values);
}

async function walkFiles(
  root: string,
  visitor: (filePath: string) => Promise<void>,
): Promise<void> {
  const stat = await fs.stat(root);
  if (!stat.isDirectory()) {
    return;
  }

  const entries = await fs.readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(full, visitor);
    } else if (entry.isFile()) {
      await visitor(full);
    }
  }
}

async function searchWithSearxngHtml(
  query: string,
  categories: string,
  language: string,
  maxResults: number,
): Promise<SearchOutput> {
  const params = new URLSearchParams({
    q: query,
    categories: categories || "general",
  });

  if (language && language !== "auto") {
    params.set("language", language);
  }

  const response = await fetch(`${SEARXNG_URL}/search?${params}`, {
    headers: {
      Accept: "text/html,application/xhtml+xml",
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    },
    signal: AbortSignal.timeout(FALLBACK_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(
      `SearXNG HTML returned ${response.status}: ${response.statusText}`,
    );
  }

  const html = await response.text();
  const resultLinks = extractSearxngHtmlLinks(html).slice(0, maxResults);

  if (resultLinks.length === 0) {
    throw new Error("SearXNG HTML fallback returned no links");
  }

  return {
    query,
    totalResults: resultLinks.length,
    returned: resultLinks.length,
    provider: "searxng-html",
    results: resultLinks.map((item, i) => ({
      index: i + 1,
      title: item.title,
      url: item.url,
      snippet: item.snippet,
      engine: "searxng-html",
    })),
  };
}

function extractSearxngHtmlLinks(html: string): Array<{
  title: string;
  url: string;
  snippet: string;
}> {
  // SearXNG wraps each result in <article class="result ..."> ... </article>
  // Use indexOf-based extraction for reliability across large HTML
  const results: Array<{ title: string; url: string; snippet: string }> = [];
  const seen = new Set<string>();
  let searchFrom = 0;

  while (true) {
    const artStart = html.indexOf("<article", searchFrom);
    if (artStart === -1) break;
    const artEnd = html.indexOf("</article>", artStart);
    if (artEnd === -1) break;
    searchFrom = artEnd + 10;

    const article = html.slice(artStart, artEnd + 10);

    // Only process result articles
    if (!article.includes('class="result')) continue;

    // Extract link from <h3><a href="..."> or <a class="url_header" href="...">
    const linkMatch =
      article.match(/<h[34][^>]*>\s*<a[^>]+href="(https?:\/\/[^"#]+)"/i) ||
      article.match(
        /<a[^>]+class="[^"]*url_header[^"]*"[^>]+href="(https?:\/\/[^"#]+)"/i,
      );

    if (!linkMatch) continue;
    const href = linkMatch[1];
    if (!href || seen.has(href)) continue;
    if (href.includes("web.archive.org")) continue;
    seen.add(href);

    // Extract title from <h3><a>...</a></h3>
    const titleMatch = article.match(
      /<h[34][^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>\s*<\/h[34]>/i,
    );
    const titleRaw = titleMatch
      ? titleMatch[1]
          .replace(/<[^>]*>/g, " ")
          .replace(/\s+/g, " ")
          .trim()
      : href;
    const title = decodeXml(titleRaw) || href;

    // Extract snippet from <p class="content">...</p>
    const snippetMatch = article.match(
      /<p[^>]*class="[^"]*content[^"]*"[^>]*>([\s\S]*?)<\/p>/i,
    );
    const snippet = snippetMatch
      ? decodeXml(
          snippetMatch[1]
            .replace(/<[^>]*>/g, " ")
            .replace(/\s+/g, " ")
            .trim(),
        )
      : "";

    results.push({ title, url: href, snippet });
  }

  return results;
}

async function searchWithFallback(
  query: string,
  language: string,
  maxResults: number,
): Promise<SearchOutput> {
  // 1) DuckDuckGo Instant Answer API
  try {
    const ddgParams = new URLSearchParams({
      q: query,
      format: "json",
      no_html: "1",
      skip_disambig: "1",
      kl: language && language !== "auto" ? language : "wt-wt",
    });

    const ddgResp = await fetch(`https://api.duckduckgo.com/?${ddgParams}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(FALLBACK_TIMEOUT_MS),
    });

    if (ddgResp.ok) {
      const data = (await ddgResp.json()) as any;
      const flatRelated: any[] = [];
      for (const item of data.RelatedTopics || []) {
        if (Array.isArray(item.Topics)) {
          flatRelated.push(...item.Topics);
        } else {
          flatRelated.push(item);
        }
      }

      const merged: Array<{ title: string; url: string; snippet: string }> = [];
      if (data.AbstractURL) {
        merged.push({
          title: data.Heading || data.AbstractSource || "DuckDuckGo",
          url: data.AbstractURL,
          snippet: data.AbstractText || "",
        });
      }

      for (const item of flatRelated) {
        if (item?.FirstURL) {
          merged.push({
            title: stripHtml(item.Text || item.FirstURL),
            url: item.FirstURL,
            snippet: stripHtml(item.Text || ""),
          });
        }
      }

      const limited = merged.slice(0, maxResults);
      if (limited.length > 0) {
        return {
          query,
          totalResults: limited.length,
          returned: limited.length,
          provider: "duckduckgo-instant",
          results: limited.map((item, i) => ({
            index: i + 1,
            title: item.title,
            url: item.url,
            snippet: item.snippet,
            engine: "duckduckgo",
          })),
        };
      }
    }
  } catch {
    // fall through to next fallback
  }

  // 2) Bing RSS fallback
  const bingParams = new URLSearchParams({ q: query, format: "rss" });
  const bingResp = await fetch(`https://www.bing.com/search?${bingParams}`, {
    headers: { Accept: "application/rss+xml, application/xml, text/xml" },
    signal: AbortSignal.timeout(FALLBACK_TIMEOUT_MS),
  });

  if (!bingResp.ok) {
    throw new Error(
      `Fallback search failed. Bing RSS returned ${bingResp.status}: ${bingResp.statusText}`,
    );
  }

  const xml = await bingResp.text();
  const items = parseRssItems(xml).slice(0, maxResults);
  if (items.length === 0) {
    throw new Error("Fallback search returned no results.");
  }

  return {
    query,
    totalResults: items.length,
    returned: items.length,
    provider: "bing-rss",
    results: items.map((item, i) => ({
      index: i + 1,
      title: item.title,
      url: item.link,
      snippet: item.description,
      engine: "bing",
    })),
  };
}

function parseRssItems(xml: string): Array<{
  title: string;
  link: string;
  description: string;
}> {
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  const result: Array<{ title: string; link: string; description: string }> =
    [];
  let match: RegExpExecArray | null;

  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];
    const title = decodeXml(stripHtml(extractTag(block, "title")));
    const link = decodeXml(extractTag(block, "link"));
    const description = decodeXml(stripHtml(extractTag(block, "description")));

    if (link) {
      result.push({ title: title || link, link, description });
    }
  }

  return result;
}

function extractTag(input: string, tag: string): string {
  const m = input.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return m?.[1]?.trim() || "";
}

function stripHtml(input: string): string {
  return (input || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeXml(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&nbsp;/g, " ");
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
