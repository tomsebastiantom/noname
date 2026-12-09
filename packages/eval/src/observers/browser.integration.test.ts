import "../checks/test-timeout";
import { describe, expect, it } from "vitest";
import { browserChecks } from "../checks/browser";
import { evaluateChecks } from "../index";
import { NAVIGATION_FAILED_PREFIX } from "../page-visit";
import type { EvalClient } from "../types";
import { createBrowserObserver } from "./browser";

/**
 * Real-browser integration: a site that is not listening must fail the render check with the browser's
 * own reason.
 *
 * This exercises the production path — `EVAL_CDP_ENDPOINT` → `createBrowserObserver` → `B1.render` — with
 * the real `page.goto` error instead of the faked transport the unit tests use. It starts no server and
 * no site: the target is a high port nothing listens on, so navigation is refused.
 *
 * The port is deliberately high: Chromium refuses a connection to its **unsafe-port** list (port 1 among
 * them) with `net::ERR_UNSAFE_PORT` before any network attempt, which is a different failure and makes an
 * errno-specific assertion meaningless. A high unbound port yields a real connection failure.
 *
 * Skipped unless a Playwright server is configured. Coordinator run:
 *
 *   $env:EVAL_CDP_ENDPOINT="ws://127.0.0.1:3000/"
 *   pnpm exec vitest run packages/eval/src/observers/browser.integration.test.ts
 *
 * Expected: 1 passed — `B1.render` fails with `navigation failed: page.goto: net::ERR_…` and `passed: false`.
 */
const wsEndpoint = process.env.EVAL_CDP_ENDPOINT?.trim();

/** A high port with nothing listening: a real connection failure, not Chromium's unsafe-port refusal. */
const STOPPED_SITE = "http://127.0.0.1:59999";

const unusedClient: EvalClient = {
  async getJson() {
    return { ok: false as const, kind: "http", status: 404, error: "unused" };
  },
};

const renderCheck = browserChecks.filter((check) => check.meta.id === "B1.render");

describe.skipIf(!wsEndpoint)("browser observer against a stopped site (real browser)", () => {
  it("fails B1.render with the navigation reason", async () => {
    const browser = createBrowserObserver({
      wsEndpoint: wsEndpoint as string,
      origin: STOPPED_SITE,
      timeoutMs: 10_000,
    });
    try {
      const visit = await browser.visit("/");
      expect(visit.status).toBe(0);
      // The errno is the browser's business; the fact under test is that the failure was recorded as data.
      expect(visit.navigationError).toMatch(/net::ERR_/);
      expect(visit.sample.startsWith(NAVIGATION_FAILED_PREFIX)).toBe(true);

      const result = await evaluateChecks(renderCheck, {
        client: unusedClient,
        tenantSlug: "yogastore",
        aggregateTypesDir: "",
        maxRoutes: 1,
        canReadDefinitions: false,
        browser,
        siteBase: STOPPED_SITE,
      });

      expect(result.passed).toBe(false);
      expect(result.checks[0]).toMatchObject({ id: "B1.render", status: "fail", level: "error" });
      expect(result.checks[0]?.detail).toContain(NAVIGATION_FAILED_PREFIX);
      expect(result.checks[0]?.detail).toMatch(/net::ERR_/);
    } finally {
      await browser.close();
    }
  });
});
