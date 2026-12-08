import axe from "axe-core";
import { type Browser, type BrowserContext, chromium } from "playwright-core";
import { NAVIGATION_FAILED_PREFIX } from "../page-visit";
import type { BrowserObserver, CartFlow, EgressProbe, PageVisit } from "../types";

/**
 * The browser observer — tier 2's only I/O surface.
 *
 * Same rule as the HTTP observer: checks never launch or drive a browser themselves. They ask this port for a
 * page visit, and the port is the single place that knows about Chromium. That keeps checks testable with a
 * fake observer and keeps the concrete runtime swappable.
 *
 * Transport: it connects to a **running** Playwright server (`playwright run-server`, which is what the
 * Kubernetes browser fleet serves). It deliberately does not launch a browser: the point of the fleet is that
 * browsers are provided, pooled and resource-limited by the platform, and an eval that spawns its own Chromium
 * would bypass exactly the thing worth testing.
 */

/** Playwright colours its call log with ANSI escapes (ESC[2m … ESC[22m); a failure reason must be plain text. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching the ANSI ESC byte is the point
const ANSI_ESCAPE = /\u001b\[[0-9;]*m/g;

/**
 * Playwright errors are several lines (reason + call log). The check turns this into its failure reason, which
 * must be one plain sentence — so strip the escapes, collapse whitespace and bound the length here, where the
 * transport detail is known.
 */
function failureMessage(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  return raw.replace(ANSI_ESCAPE, "").replace(/\s+/g, " ").trim().slice(0, 300);
}

export function createBrowserObserver(options: {
  /** `ws://browser:3000/` in-cluster, `ws://127.0.0.1:3000/` through a port-forward. */
  wsEndpoint: string;
  /** Base URL for relative paths, e.g. `http://yogastore.localhost:5173`. */
  origin: string;
  /** Per-visit navigation timeout. */
  timeoutMs?: number;
}): BrowserObserver {
  const timeoutMs = options.timeoutMs ?? 30_000;
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;

  async function ensureContext(): Promise<BrowserContext> {
    if (!browser) browser = await chromium.connect(options.wsEndpoint, { timeout: timeoutMs });
    if (!context) context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    return context;
  }

  return {
    async visit(path, visitOptions) {
      const pageContext = await ensureContext();
      const page = await pageContext.newPage();
      const width = visitOptions?.width ?? 1280;
      await page.setViewportSize({ width, height: 800 });
      const consoleErrors: string[] = [];
      page.on("console", (message) => {
        if (message.type() === "error") consoleErrors.push(message.text().slice(0, 200));
      });

      const url = /^https?:\/\//.test(path) ? path : `${options.origin.replace(/\/$/, "")}${path}`;
      let status = 0;
      let navigationError: string | undefined;
      let observationError: string | undefined;
      let title = "";
      let bodyText = "";
      let nodesByType: Record<string, number> = {};
      let overflow: { scrollWidth: number; clientWidth: number } | undefined;
      let a11y: PageVisit["a11y"];
      let contrast: PageVisit["contrast"];
      let navigated = false;

      try {
        const response = await page.goto(url, {
          waitUntil: "domcontentloaded",
          timeout: visitOptions?.timeoutMs ?? timeoutMs,
        });
        navigated = true;
        status = response?.status() ?? 0;
        // The SPA hydrates after DOMContentLoaded; without waiting the text is an empty shell and the check would
        // "pass" on a blank page — the exact false positive this tier exists to catch. Wait for the hydration fetches
        // to settle instead of guessing at 2.5 s, which false-passes on a slow host and wastes time on a fast one.
        await page
          .waitForLoadState("networkidle", { timeout: visitOptions?.timeoutMs ?? timeoutMs })
          .catch(() => {
            // A page that keeps a long-poll open never goes idle; the bounded wait expiring is not a failure, and the
            // text extracted below is still whatever actually rendered.
          });
        title = await page.title();
        bodyText = (
          await page
            .locator("body")
            .innerText()
            .catch(() => "")
        )
          .replace(/\s+/g, " ")
          .trim();
        nodesByType = await page
          .evaluate(() => {
            const counts: Record<string, number> = {};
            for (const element of document.querySelectorAll("[data-block-type]")) {
              const type = element.getAttribute("data-block-type") ?? "";
              if (type) counts[type] = (counts[type] ?? 0) + 1;
            }
            return counts;
          })
          .catch(() => ({}));
        overflow = await page
          .evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
          }))
          .catch(() => undefined);

        if (visitOptions?.a11y || visitOptions?.contrast) {
          await page.addScriptTag({ content: axe.source }).catch(() => {});
        }

        if (visitOptions?.a11y) {
          a11y = await page
            .evaluate(async () => {
              const runner = (
                window as unknown as {
                  axe?: {
                    run: (
                      context: Document,
                      options: unknown,
                    ) => Promise<{
                      violations: Array<{
                        id: string;
                        impact?: string | null;
                        nodes: unknown[];
                      }>;
                    }>;
                  };
                }
              ).axe;
              if (!runner) return undefined;
              const result = await runner.run(document, {
                runOnly: {
                  type: "rule",
                  values: ["image-alt", "label", "button-name", "link-name"],
                },
              });
              return result.violations.map((violation) => ({
                id: violation.id,
                impact: violation.impact ?? "unknown",
                nodes: violation.nodes.length,
              }));
            })
            .catch(() => undefined);
        }

        if (visitOptions?.contrast) {
          contrast = await page
            .evaluate(async () => {
              const runner = (
                window as unknown as {
                  axe?: {
                    run: (
                      context: Document,
                      options: unknown,
                    ) => Promise<{
                      violations: Array<{
                        id: string;
                        impact?: string | null;
                        nodes: unknown[];
                      }>;
                    }>;
                  };
                }
              ).axe;
              if (!runner) return undefined;
              const result = await runner.run(document, {
                runOnly: { type: "rule", values: ["color-contrast"] },
              });
              return result.violations.map((violation) => ({
                id: violation.id,
                impact: violation.impact ?? "unknown",
                nodes: violation.nodes.length,
              }));
            })
            .catch(() => undefined);
        }
      } catch (cause) {
        const message = failureMessage(cause);
        if (navigated) {
          // The page did load; a read after that failed. Keep what did render, and record the incomplete
          // observation: a page whose title/body could not be read must not be judged as rendered.
          observationError = message;
          if (!bodyText) bodyText = `page read failed: ${message}`;
        } else {
          // No response, no document: the only honest record is that the page was never reached.
          navigationError = message;
          bodyText = `${NAVIGATION_FAILED_PREFIX} ${message}`;
        }
      } finally {
        await page.close().catch(() => {});
      }

      const visit: PageVisit = {
        url,
        status,
        navigationError,
        observationError,
        title,
        width,
        overflow,
        textLength: bodyText.length,
        text: bodyText,
        sample: bodyText.slice(0, 300),
        nodesByType,
        a11y,
        contrast,
        consoleErrors,
      };
      return visit;
    },

    /**
     * Add the first product on the home page to the cart and report the body text before/after.
     *
     * The check does not need a selector contract beyond “the add-to-cart control”: it clicks the first
     * accessible button whose name matches, waits for the storefront to settle, and compares the cart text.
     */
    async addFirstProductToCart() {
      const pageContext = await ensureContext();
      const page = await pageContext.newPage();
      try {
        await page.goto(`${options.origin.replace(/\/$/, "")}/`, {
          waitUntil: "networkidle",
          timeout: timeoutMs,
        });
        await page
          .locator("html[data-eval-ready='true']")
          .waitFor({ timeout: 10_000 })
          .catch(() => {});

        const before = (await page.locator("body").innerText()).replace(/\s+/g, " ").trim();
        const add = page.getByRole("button", { name: /add to cart/i }).first();
        const clicked = (await add.count()) > 0;
        if (clicked) {
          await add.click();
          // Wait for the cart update's round-trip to settle rather than sleeping 2 s and possibly reading a
          // half-rendered body.
          await page.waitForLoadState("networkidle", { timeout: timeoutMs }).catch(() => undefined);
        }
        const after = (await page.locator("body").innerText()).replace(/\s+/g, " ").trim();
        return { clicked, before, after } satisfies CartFlow;
      } finally {
        await page.close().catch(() => {});
      }
    },

    async close() {
      await context?.close().catch(() => {});
      await browser?.close().catch(() => {});
      context = null;
      browser = null;
    },

    /**
     * Try to reach internal targets from a blank page. `no-cors` makes the request opaque but still tells us
     * whether the network path exists — the SSRF question S1 asks. Non-HTTP targets (Redis) cannot be probed
     * with fetch; the check documents that limit rather than pretending to cover it.
     */
    async probeEgress(targets) {
      const pageContext = await ensureContext();
      const page = await pageContext.newPage();
      try {
        return (await page.evaluate(async (urls: string[]) => {
          const results: Array<{ target: string; reachable: boolean }> = [];
          for (const target of urls) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 2_000);
            try {
              await fetch(target, {
                mode: "no-cors",
                signal: controller.signal,
                cache: "no-store",
              });
              results.push({ target, reachable: true });
            } catch {
              results.push({ target, reachable: false });
            } finally {
              clearTimeout(timer);
            }
          }
          return results;
        }, targets)) as EgressProbe[];
      } finally {
        await page.close().catch(() => {});
      }
    },
  };
}
