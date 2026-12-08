import "../checks/test-timeout";
import { describe, expect, it } from "vitest";
import { browserChecks } from "../checks/browser";
import { evaluateChecks } from "../index";
import type { EvalClient } from "../types";
import { createBrowserObserver } from "./browser";

/**
 * Real-browser integration: a site that is not listening must fail the render check with the browser's
 * own reason.
 *
 * This exercises the production path — `EVAL_CDP_ENDPOINT` → `createBrowserObserver` → `B1.render` — with
 * the real `page.goto` error instead of the faked transport the unit tests use. It starts no server and
 * no site: the target is a port nothing listens on, so navigation is refused.
 *
 * Skipped unless a Playwright server is configured. Coordinator run:
 *
 *   $env:EVAL_CDP_ENDPOINT="ws://127.0.0.1:9222/"
 *   pnpm exec vitest run packages/eval/src/observers/browser.integration.test.ts
 *
 * Expected: 1 passed — `B1.render` fails with `navigation failed … net::ERR_CONNECTION_REFUSED`.
 * NOT run by lane L27 (no browser endpoint in the lane); the unit tests cover the same shape.
 */
const wsEndpoint = process.env.EVAL_CDP_ENDPOINT?.trim();

/** Nothing listens on port 1: the browser reports `net::ERR_CONNECTION_REFUSED`. */
const STOPPED_SITE = "http://127.0.0.1:1";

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
      expect(visit.navigationError).toContain("net::ERR_CONNECTION_REFUSED");
      expect(visit.sample.startsWith("navigation failed:")).toBe(true);

      const result = await evaluateChecks(renderCheck, {
        client: unusedClient,
        tenantSlug: "yogastore",
        machinesDir: "",
        maxRoutes: 1,
        canReadDefinitions: false,
        browser,
        siteBase: STOPPED_SITE,
      });

      expect(result.passed).toBe(false);
      expect(result.checks[0]).toMatchObject({ id: "B1.render", status: "fail", level: "error" });
      expect(result.checks[0]?.detail).toContain("navigation failed");
      expect(result.checks[0]?.detail).toContain("net::ERR_CONNECTION_REFUSED");
    } finally {
      await browser.close();
    }
  });
});
