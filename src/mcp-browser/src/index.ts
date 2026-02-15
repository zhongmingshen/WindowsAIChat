import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright";
import path from "path";
import { promises as fs } from "fs";

function log(level: "INFO" | "WARN" | "ERROR", message: string) {
  console.error(
    `[${new Date().toISOString()}] [${level}] [mcp-browser] ${message}`,
  );
}

process.on("uncaughtException", (err) => {
  log("ERROR", `uncaughtException: ${err.stack || err.message}`);
});
process.on("unhandledRejection", (reason) => {
  log("ERROR", `unhandledRejection: ${String(reason)}`);
});

const MAX_OUTPUT = 100_000;

function truncateOutput(text: string): string {
  if (text.length <= MAX_OUTPUT) return text;
  return `${text.slice(0, MAX_OUTPUT)}\n... (output truncated to 100KB)`;
}

// ─── Browser State ──────────────────────────────────────────────

let browser: Browser | null = null;
let context: BrowserContext | null = null;
const pages = new Map<string, Page>();
let pageIdCounter = 0;
let activePage: string | null = null;

async function ensureBrowser(): Promise<BrowserContext> {
  if (!browser || !browser.isConnected()) {
    log("INFO", "Launching Chromium browser...");
    browser = await chromium.launch({
      headless: false,
      args: [
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-infobars",
      ],
    });
    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    });
    log("INFO", "Browser launched.");
  }
  return context!;
}

function getPage(pageId?: string): Page {
  const id = pageId || activePage;
  if (!id) throw new Error("No active page. Use browser_open first.");
  const page = pages.get(id);
  if (!page)
    throw new Error(
      `Page not found: ${id}. Available: ${[...pages.keys()].join(", ")}`,
    );
  return page;
}

async function ensureDirectoryExists(dirPath: string): Promise<void> {
  await fs.mkdir(path.resolve(dirPath), { recursive: true });
}

// ─── MCP Server ─────────────────────────────────────────────────

const server = new McpServer({
  name: "mcp-browser",
  version: "1.0.0",
});

// ─── browser_open ───────────────────────────────────────────────

server.tool(
  "browser_open",
  "Open a new browser tab and navigate to a URL. Returns a page ID for subsequent operations.",
  {
    url: z
      .string()
      .describe("URL to navigate to (e.g. 'https://example.com')."),
    waitUntil: z
      .enum(["load", "domcontentloaded", "networkidle", "commit"])
      .optional()
      .default("domcontentloaded")
      .describe(
        "When to consider navigation complete. Default: 'domcontentloaded'.",
      ),
    timeout: z
      .number()
      .optional()
      .default(30000)
      .describe("Navigation timeout in milliseconds. Default: 30000."),
  },
  async ({ url, waitUntil, timeout }) => {
    log("INFO", `browser_open url=${url}`);
    try {
      const ctx = await ensureBrowser();
      const page = await ctx.newPage();
      const pageId = `page_${++pageIdCounter}`;
      pages.set(pageId, page);
      activePage = pageId;

      // Clean up on close
      page.on("close", () => {
        pages.delete(pageId);
        if (activePage === pageId) {
          activePage = pages.size > 0 ? [...pages.keys()].pop()! : null;
        }
        log("INFO", `Page ${pageId} closed.`);
      });

      await page.goto(url, { waitUntil, timeout });
      const title = await page.title();

      return {
        content: [
          {
            type: "text" as const,
            text: `Opened page: ${pageId}\nURL: ${page.url()}\nTitle: ${title}`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `browser_open failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── browser_navigate ───────────────────────────────────────────

server.tool(
  "browser_navigate",
  "Navigate an existing browser tab to a new URL, or go back/forward in history.",
  {
    pageId: z
      .string()
      .optional()
      .describe("Target page ID. Uses active page if omitted."),
    url: z
      .string()
      .optional()
      .describe("URL to navigate to. Omit to use action instead."),
    action: z
      .enum(["back", "forward", "reload"])
      .optional()
      .describe(
        "Browser navigation action. Only used when url is not provided.",
      ),
    waitUntil: z
      .enum(["load", "domcontentloaded", "networkidle", "commit"])
      .optional()
      .default("domcontentloaded")
      .describe("When to consider navigation complete."),
    timeout: z
      .number()
      .optional()
      .default(30000)
      .describe("Navigation timeout in ms."),
  },
  async ({ pageId, url, action, waitUntil, timeout }) => {
    log(
      "INFO",
      `browser_navigate url=${url || "<action>"} action=${action || "<url>"}`,
    );
    try {
      const page = getPage(pageId);

      if (url) {
        await page.goto(url, { waitUntil, timeout });
      } else if (action === "back") {
        await page.goBack({ waitUntil, timeout });
      } else if (action === "forward") {
        await page.goForward({ waitUntil, timeout });
      } else if (action === "reload") {
        await page.reload({ waitUntil, timeout });
      } else {
        return {
          content: [
            {
              type: "text" as const,
              text: "Error: Either url or action must be provided.",
            },
          ],
          isError: true,
        };
      }

      const title = await page.title();
      return {
        content: [
          {
            type: "text" as const,
            text: `Navigated to: ${page.url()}\nTitle: ${title}`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `browser_navigate failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── browser_click ──────────────────────────────────────────────

server.tool(
  "browser_click",
  "Click an element on the page using a CSS selector or exact coordinates.",
  {
    pageId: z.string().optional().describe("Target page ID."),
    selector: z
      .string()
      .optional()
      .describe(
        "CSS selector to click (e.g. 'button.submit', '#login', 'a[href=\"/about\"]'). Either selector or x/y must be provided.",
      ),
    x: z
      .number()
      .optional()
      .describe("X coordinate to click (viewport pixels)."),
    y: z
      .number()
      .optional()
      .describe("Y coordinate to click (viewport pixels)."),
    button: z
      .enum(["left", "right", "middle"])
      .optional()
      .default("left")
      .describe("Mouse button."),
    clickCount: z
      .number()
      .optional()
      .default(1)
      .describe("Number of clicks (2 for double-click)."),
    timeout: z
      .number()
      .optional()
      .default(10000)
      .describe("Timeout waiting for selector in ms."),
  },
  async ({ pageId, selector, x, y, button, clickCount, timeout }) => {
    log("INFO", `browser_click selector=${selector} x=${x} y=${y}`);
    try {
      const page = getPage(pageId);

      if (selector) {
        await page.click(selector, { button, clickCount, timeout });
        return {
          content: [
            {
              type: "text" as const,
              text: `Clicked: ${selector} (button=${button}, count=${clickCount})`,
            },
          ],
        };
      } else if (x !== undefined && y !== undefined) {
        await page.mouse.click(x, y, { button, clickCount });
        return {
          content: [
            {
              type: "text" as const,
              text: `Clicked at (${x}, ${y}) (button=${button}, count=${clickCount})`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text" as const,
            text: "Error: Either selector or x/y coordinates must be provided.",
          },
        ],
        isError: true,
      };
    } catch (err: any) {
      log("ERROR", `browser_click failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── browser_input ──────────────────────────────────────────────

server.tool(
  "browser_input",
  "Type text into an input element, or press keyboard keys.",
  {
    pageId: z.string().optional().describe("Target page ID."),
    selector: z
      .string()
      .optional()
      .describe(
        "CSS selector of input element to fill (e.g. 'input[name=q]', '#search'). Required for 'fill' and 'type' action.",
      ),
    text: z.string().optional().describe("Text to type or fill."),
    action: z
      .enum(["fill", "type", "press", "clear"])
      .optional()
      .default("fill")
      .describe(
        "'fill': instantly set input value (default). 'type': simulate keystroke by keystroke. 'press': press a key (e.g. 'Enter', 'Tab'). 'clear': clear the field.",
      ),
    key: z
      .string()
      .optional()
      .describe(
        "Key to press when action='press' (e.g. 'Enter', 'Tab', 'Escape', 'ArrowDown').",
      ),
    delay: z
      .number()
      .optional()
      .default(0)
      .describe("Delay between keystrokes in ms (for 'type' action)."),
    timeout: z
      .number()
      .optional()
      .default(10000)
      .describe("Timeout waiting for selector in ms."),
  },
  async ({ pageId, selector, text, action, key, delay, timeout }) => {
    log(
      "INFO",
      `browser_input action=${action} selector=${selector} key=${key}`,
    );
    try {
      const page = getPage(pageId);

      if (action === "press") {
        const pressKey = key || text;
        if (!pressKey) {
          return {
            content: [
              {
                type: "text" as const,
                text: "Error: 'key' or 'text' is required for press action.",
              },
            ],
            isError: true,
          };
        }
        await page.keyboard.press(pressKey);
        return {
          content: [
            { type: "text" as const, text: `Pressed key: ${pressKey}` },
          ],
        };
      }

      if (!selector) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Error: 'selector' is required for fill/type/clear actions.",
            },
          ],
          isError: true,
        };
      }

      if (action === "clear") {
        await page.fill(selector, "", { timeout });
        return {
          content: [{ type: "text" as const, text: `Cleared: ${selector}` }],
        };
      }

      if (!text) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Error: 'text' is required for fill/type actions.",
            },
          ],
          isError: true,
        };
      }

      if (action === "type") {
        await page.click(selector, { timeout });
        await page.keyboard.type(text, { delay });
        return {
          content: [
            {
              type: "text" as const,
              text: `Typed into ${selector}: "${text.length > 100 ? text.slice(0, 100) + "..." : text}"`,
            },
          ],
        };
      }

      // fill (default)
      await page.fill(selector, text, { timeout });
      return {
        content: [
          {
            type: "text" as const,
            text: `Filled ${selector}: "${text.length > 100 ? text.slice(0, 100) + "..." : text}"`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `browser_input failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── browser_screenshot ─────────────────────────────────────────

server.tool(
  "browser_screenshot",
  "Take a screenshot of the current page or a specific element.",
  {
    pageId: z.string().optional().describe("Target page ID."),
    savePath: z
      .string()
      .optional()
      .describe(
        "File path to save the screenshot. If omitted, returns base64.",
      ),
    selector: z
      .string()
      .optional()
      .describe(
        "CSS selector to screenshot a specific element instead of the full page.",
      ),
    fullPage: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "Capture the full scrollable page. Default: false (viewport only).",
      ),
    quality: z
      .number()
      .optional()
      .describe(
        "JPEG quality (0-100). Only applies when savePath ends in .jpg/.jpeg.",
      ),
  },
  async ({ pageId, savePath, selector, fullPage, quality }) => {
    log(
      "INFO",
      `browser_screenshot savePath=${savePath || "<base64>"} selector=${selector || "<page>"}`,
    );
    try {
      const page = getPage(pageId);
      const screenshotOptions: any = { fullPage };

      if (savePath) {
        const resolved = path.resolve(savePath);
        await ensureDirectoryExists(path.dirname(resolved));
        screenshotOptions.path = resolved;
        const ext = path.extname(resolved).toLowerCase();
        if (ext === ".jpg" || ext === ".jpeg") {
          screenshotOptions.type = "jpeg";
          if (quality !== undefined) screenshotOptions.quality = quality;
        }
      }

      let buffer: Buffer;
      if (selector) {
        const element = await page.$(selector);
        if (!element) {
          return {
            content: [
              {
                type: "text" as const,
                text: `Error: Element not found: ${selector}`,
              },
            ],
            isError: true,
          };
        }
        buffer = await element.screenshot(screenshotOptions);
      } else {
        buffer = await page.screenshot(screenshotOptions);
      }

      if (savePath) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Screenshot saved: ${path.resolve(savePath)} (${(buffer.length / 1024).toFixed(1)} KB)`,
            },
          ],
        };
      }

      // Return base64
      const base64 = buffer.toString("base64");
      return {
        content: [
          {
            type: "image" as const,
            data: base64,
            mimeType: "image/png",
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `browser_screenshot failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── browser_extract ────────────────────────────────────────────

server.tool(
  "browser_extract",
  "Extract content from the current page: text, HTML, attribute values, or evaluate JavaScript.",
  {
    pageId: z.string().optional().describe("Target page ID."),
    mode: z
      .enum(["text", "html", "attribute", "evaluate", "links", "tables"])
      .describe(
        "'text': visible text of element/page. 'html': innerHTML. 'attribute': element attribute value. 'evaluate': execute JS. 'links': all links on page. 'tables': extract table data.",
      ),
    selector: z
      .string()
      .optional()
      .describe(
        "CSS selector for text/html/attribute modes. If omitted, uses entire page body.",
      ),
    attribute: z
      .string()
      .optional()
      .describe("Attribute name to extract (for 'attribute' mode)."),
    script: z
      .string()
      .optional()
      .describe(
        "JavaScript to evaluate in page context (for 'evaluate' mode). Must return a serializable value.",
      ),
    timeout: z.number().optional().default(10000).describe("Timeout in ms."),
  },
  async ({ pageId, mode, selector, attribute, script, timeout }) => {
    log(
      "INFO",
      `browser_extract mode=${mode} selector=${selector || "<page>"}`,
    );
    try {
      const page = getPage(pageId);
      let result = "";

      switch (mode) {
        case "text": {
          if (selector) {
            await page.waitForSelector(selector, { timeout });
            result = (await page.textContent(selector)) || "";
          } else {
            result = (await page.textContent("body")) || "";
          }
          // Clean up whitespace
          result = result.replace(/\s+/g, " ").trim();
          break;
        }

        case "html": {
          if (selector) {
            await page.waitForSelector(selector, { timeout });
            result = await page.innerHTML(selector);
          } else {
            result = await page.innerHTML("body");
          }
          break;
        }

        case "attribute": {
          if (!selector || !attribute) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: "Error: 'selector' and 'attribute' are required for attribute mode.",
                },
              ],
              isError: true,
            };
          }
          await page.waitForSelector(selector, { timeout });
          result =
            (await page.getAttribute(selector, attribute)) ||
            "(attribute not found)";
          break;
        }

        case "evaluate": {
          if (!script) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: "Error: 'script' is required for evaluate mode.",
                },
              ],
              isError: true,
            };
          }
          const evalResult = await page.evaluate(script);
          result =
            typeof evalResult === "string"
              ? evalResult
              : JSON.stringify(evalResult, null, 2);
          break;
        }

        case "links": {
          const links = await page.evaluate(() => {
            return Array.from(document.querySelectorAll("a[href]")).map(
              (a) => ({
                text: a.textContent?.trim().slice(0, 100) || "",
                href: (a as HTMLAnchorElement).href,
              }),
            );
          });
          result = links
            .map(
              (l: { text: string; href: string }, i: number) =>
                `[${i + 1}] ${l.text} → ${l.href}`,
            )
            .join("\n");
          break;
        }

        case "tables": {
          const sel = selector || "table";
          const tables = await page.evaluate((tableSel: string) => {
            const results: string[][][] = [];
            document.querySelectorAll(tableSel).forEach((table) => {
              const rows: string[][] = [];
              table.querySelectorAll("tr").forEach((tr) => {
                const cells: string[] = [];
                tr.querySelectorAll("th, td").forEach((cell) => {
                  cells.push(cell.textContent?.trim() || "");
                });
                if (cells.length > 0) rows.push(cells);
              });
              if (rows.length > 0) results.push(rows);
            });
            return results;
          }, sel);

          if (tables.length === 0) {
            result = "No tables found.";
          } else {
            const parts: string[] = [];
            tables.forEach((table: string[][], i: number) => {
              parts.push(`--- Table ${i + 1} ---`);
              table.forEach((row: string[]) => {
                parts.push(row.join("\t"));
              });
            });
            result = parts.join("\n");
          }
          break;
        }
      }

      return {
        content: [
          { type: "text" as const, text: truncateOutput(result || "(empty)") },
        ],
      };
    } catch (err: any) {
      log("ERROR", `browser_extract failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── browser_wait ───────────────────────────────────────────────

server.tool(
  "browser_wait",
  "Wait for a selector to appear, for navigation, or for a fixed delay.",
  {
    pageId: z.string().optional().describe("Target page ID."),
    selector: z.string().optional().describe("CSS selector to wait for."),
    state: z
      .enum(["visible", "hidden", "attached", "detached"])
      .optional()
      .default("visible")
      .describe("State to wait for when using selector."),
    timeout: z.number().optional().default(15000).describe("Timeout in ms."),
    delay: z
      .number()
      .optional()
      .describe("Fixed delay in ms (if no selector provided). Max 30000."),
  },
  async ({ pageId, selector, state, timeout, delay }) => {
    log(
      "INFO",
      `browser_wait selector=${selector || "<delay>"} delay=${delay}`,
    );
    try {
      const page = getPage(pageId);

      if (selector) {
        await page.waitForSelector(selector, { state, timeout });
        return {
          content: [
            {
              type: "text" as const,
              text: `Element ${selector} is now ${state}.`,
            },
          ],
        };
      }

      if (delay !== undefined) {
        const clampedDelay = Math.min(Math.max(0, delay), 30000);
        await page.waitForTimeout(clampedDelay);
        return {
          content: [
            {
              type: "text" as const,
              text: `Waited ${clampedDelay}ms.`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text" as const,
            text: "Error: Either 'selector' or 'delay' must be provided.",
          },
        ],
        isError: true,
      };
    } catch (err: any) {
      log("ERROR", `browser_wait failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── browser_tabs ───────────────────────────────────────────────

server.tool(
  "browser_tabs",
  "List open browser tabs, switch active tab, or close a tab.",
  {
    action: z.enum(["list", "switch", "close"]).describe("Action to perform."),
    pageId: z.string().optional().describe("Page ID for switch/close actions."),
  },
  async ({ action, pageId }) => {
    log("INFO", `browser_tabs action=${action} pageId=${pageId || "<none>"}`);
    try {
      if (action === "list") {
        const items: string[] = [];
        for (const [id, page] of pages) {
          const title = await page.title().catch(() => "(untitled)");
          const url = page.url();
          const marker = id === activePage ? " [ACTIVE]" : "";
          items.push(`${id}${marker}: ${title} — ${url}`);
        }
        if (items.length === 0) {
          return {
            content: [{ type: "text" as const, text: "No open tabs." }],
          };
        }
        return {
          content: [{ type: "text" as const, text: items.join("\n") }],
        };
      }

      if (action === "switch") {
        if (!pageId || !pages.has(pageId)) {
          return {
            content: [
              {
                type: "text" as const,
                text: `Error: Page not found: ${pageId}. Available: ${[...pages.keys()].join(", ")}`,
              },
            ],
            isError: true,
          };
        }
        activePage = pageId;
        const title = await pages.get(pageId)!.title();
        return {
          content: [
            {
              type: "text" as const,
              text: `Switched to ${pageId}: ${title}`,
            },
          ],
        };
      }

      if (action === "close") {
        if (!pageId || !pages.has(pageId)) {
          return {
            content: [
              {
                type: "text" as const,
                text: `Error: Page not found: ${pageId}`,
              },
            ],
            isError: true,
          };
        }
        await pages.get(pageId)!.close();
        // cleanup happens in the 'close' event handler
        return {
          content: [
            {
              type: "text" as const,
              text: `Closed tab: ${pageId}. Active: ${activePage || "none"}`,
            },
          ],
        };
      }

      return {
        content: [{ type: "text" as const, text: "Error: Invalid action." }],
        isError: true,
      };
    } catch (err: any) {
      log("ERROR", `browser_tabs failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── browser_scroll ─────────────────────────────────────────────

server.tool(
  "browser_scroll",
  "Scroll the page or an element by a specified amount.",
  {
    pageId: z.string().optional().describe("Target page ID."),
    direction: z
      .enum(["up", "down", "left", "right", "top", "bottom"])
      .describe("Scroll direction or position."),
    amount: z
      .number()
      .optional()
      .default(500)
      .describe(
        "Scroll amount in pixels (for up/down/left/right). Default: 500.",
      ),
    selector: z
      .string()
      .optional()
      .describe(
        "CSS selector of element to scroll. If omitted, scrolls the page.",
      ),
  },
  async ({ pageId, direction, amount, selector }) => {
    log(
      "INFO",
      `browser_scroll direction=${direction} amount=${amount} selector=${selector || "<page>"}`,
    );
    try {
      const page = getPage(pageId);
      const target = selector || "window";

      if (direction === "top") {
        await page.evaluate((sel: string) => {
          const el = sel === "window" ? window : document.querySelector(sel);
          if (el instanceof Window) el.scrollTo(0, 0);
          else if (el) el.scrollTop = 0;
        }, target);
      } else if (direction === "bottom") {
        await page.evaluate((sel: string) => {
          const el = sel === "window" ? window : document.querySelector(sel);
          if (el instanceof Window) el.scrollTo(0, document.body.scrollHeight);
          else if (el) el.scrollTop = el.scrollHeight;
        }, target);
      } else {
        const dx =
          direction === "left" ? -amount : direction === "right" ? amount : 0;
        const dy =
          direction === "up" ? -amount : direction === "down" ? amount : 0;
        await page.evaluate(
          ({ sel, dx, dy }: { sel: string; dx: number; dy: number }) => {
            const el = sel === "window" ? window : document.querySelector(sel);
            if (el instanceof Window) el.scrollBy(dx, dy);
            else if (el) el.scrollBy(dx, dy);
          },
          { sel: target, dx, dy },
        );
      }

      return {
        content: [
          {
            type: "text" as const,
            text: `Scrolled ${direction}${direction !== "top" && direction !== "bottom" ? ` ${amount}px` : ""} on ${selector || "page"}.`,
          },
        ],
      };
    } catch (err: any) {
      log("ERROR", `browser_scroll failed: ${err.message}`);
      return {
        content: [{ type: "text" as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  },
);

// ─── Cleanup ────────────────────────────────────────────────────

process.on("exit", () => {
  if (browser) {
    browser.close().catch(() => {});
  }
});

process.on("SIGINT", () => {
  if (browser) browser.close().catch(() => {});
  process.exit(0);
});

process.on("SIGTERM", () => {
  if (browser) browser.close().catch(() => {});
  process.exit(0);
});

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
