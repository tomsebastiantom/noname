import "./test-timeout";
import { describe, expect, it } from "vitest";
import type { BrowserObserver, CheckContext, EvalClient, PageVisit } from "../types";
import { browserChecks } from "./browser";

/**
 * B1.render — the check that must fail when the browser never reached the storefront.
 *
 * The regression this file pins: the observer records a navigation failure as `bodyText = "navigation
 * failed: …"` with `status = 0`, and the render check used to pass it (the message is longer than the
 * empty-shell floor and does not match the error markers), so a dead site could look verified.
 */

const renderCheck = browserChecks.filter((check) => check.meta.id === "B1.render");

/** The render gate the publish path consumes (change-detection maps `render` to these ids). */
const renderGate = browserChecks.filter((check) =>
  ["B1.render", "B1.structure", "B2.overflow", "B3.a11y"].includes(check.meta.id),
);

const BROWSER_MESSAGE = {
  refused:
    'page.goto: net::ERR_CONNECTION_REFUSED at http://yogastore.test/ Call log: - navigating to "http://yogastore.test/", waiting until "domcontentloaded"',
  unresolved:
    'page.goto: net::ERR_NAME_NOT_RESOLVED at http://yogastore.test/ Call log: - navigating to "http://yogastore.test/", waiting until "domcontentloaded"',
};

const unusedClient: EvalClient = {
  async getJson() {
    return { ok: false as const, kind: "http", status: 404, error: "unused" };
  },
};

type SpecElement = { type?: string; props?: Record<string, unknown> };

function clientWithSpec(elements: Record<string, SpecElement>): EvalClient {
  return {
    async getJson<T>(path: string) {
      if (!path.startsWith("/api/edge/schema/")) {
        return { ok: false as const, kind: "http", status: 404, error: `unhandled ${path}` };
      }
      return { ok: true as const, data: { data: { layout: { elements } } } as T };
    },
  };
}

/** A page that actually loaded: real HTTP status, title and several hundred characters of text. */
function renderedVisit(overrides: Partial<PageVisit> = {}): PageVisit {
  const text =
    "Welcome to the Yoga Store. Browse mats, blocks, straps and bolsters. Free shipping over CAD 75. Everything here rendered in a real browser.";
  return {
    url: "http://yogastore.test/",
    status: 200,
    title: "Yoga Store",
    width: 1280,
    textLength: text.length,
    text,
    sample: text.slice(0, 300),
    nodesByType: { Hero: 1 },
    consoleErrors: [],
    ...overrides,
  };
}

/**
 * What the observer returns for a site it could not reach: status 0, no title, and the failure only in
 * the text. `legacy` drops the explicit `navigationError` field to model an observer built before it.
 */
function unreachedVisit(options: { navigationError?: string; legacy?: boolean } = {}): PageVisit {
  const message = options.legacy ? BROWSER_MESSAGE.unresolved : BROWSER_MESSAGE.refused;
  const text = `navigation failed: ${message}`;
  return {
    url: "http://yogastore.test/",
    status: 0,
    title: "",
    width: 1280,
    textLength: text.length,
    text,
    sample: text.slice(0, 300),
    nodesByType: {},
    consoleErrors: [],
    ...(options.navigationError ? { navigationError: options.navigationError } : {}),
  };
}

function observerReturning(visit: PageVisit): BrowserObserver {
  return {
    async visit() {
      return visit;
    },
    async close() {},
  };
}

function context(client: EvalClient, browser?: BrowserObserver): CheckContext {
  return {
    client,
    tenantSlug: "yogastore",
    aggregateTypesDir: "",
    maxRoutes: 20,
    canReadDefinitions: false,
    browser,
    siteBase: browser ? "http://yogastore.test" : undefined,
  };
}

async function run(
  checks: Parameters<typeof import("../index").evaluateChecks>[0],
  client: EvalClient,
  browser?: BrowserObserver,
) {
  const { evaluateChecks } = await import("../index");
  return evaluateChecks(checks, context(client, browser));
}

describe("B1.render navigation failures", () => {
  it("passes a page that actually rendered", async () => {
    const result = await run(renderCheck, unusedClient, observerReturning(renderedVisit()));

    expect(result.passed).toBe(true);
    expect(result.checks[0]).toMatchObject({ id: "B1.render", status: "pass" });
    expect(result.checks[0]?.detail).toContain("Yoga Store");
  });

  it("fails when the observer recorded a connection-refused navigation failure", async () => {
    const result = await run(
      renderCheck,
      unusedClient,
      observerReturning(unreachedVisit({ navigationError: BROWSER_MESSAGE.refused })),
    );

    expect(result.passed).toBe(false);
    expect(result.checks[0]).toMatchObject({
      id: "B1.render",
      status: "fail",
      level: "error",
    });
    expect(result.checks[0]?.detail).toContain("navigation failed");
    expect(result.checks[0]?.detail).toContain("net::ERR_CONNECTION_REFUSED");
  });

  it("fails a legacy navigation-failure sample: long enough for the length guard, no error marker", async () => {
    // 92+ characters and prefixed with "navigation failed:" — before the fix this was a `pass`.
    const visit = unreachedVisit({ legacy: true });
    expect(visit.textLength).toBeGreaterThan(80);

    const result = await run(renderCheck, unusedClient, observerReturning(visit));

    expect(result.passed).toBe(false);
    expect(result.checks[0]?.status).toBe("fail");
    expect(result.checks[0]?.detail).toContain("navigation failed");
  });

  it("fails a visit with no HTTP response even when the body text looks plausible", async () => {
    const text =
      "Welcome to the Yoga Store. Browse mats, blocks, straps and bolsters. Free shipping over CAD 75.";
    const result = await run(
      renderCheck,
      unusedClient,
      observerReturning(renderedVisit({ status: 0, text, textLength: text.length, sample: text })),
    );

    expect(result.passed).toBe(false);
    expect(result.checks[0]?.status).toBe("fail");
    expect(result.checks[0]?.detail).toContain("navigation failed");
    expect(result.checks[0]?.detail).toContain("no HTTP response");
  });

  it("fails a page that loaded but could not be read", async () => {
    // A throw after a successful navigation (here: the title read) used to leave a 200-status visit with ~98
    // characters of "page read failed: …" text — the old heuristics passed it.
    const message = "Execution context was destroyed, most likely because of a navigation";
    const text = `page read failed: ${message}`;
    const result = await run(
      renderCheck,
      unusedClient,
      observerReturning(
        renderedVisit({
          title: "",
          observationError: message,
          text,
          textLength: text.length,
          sample: text,
        }),
      ),
    );

    expect(result.passed).toBe(false);
    expect(result.checks[0]).toMatchObject({ id: "B1.render", status: "fail", level: "error" });
    expect(result.checks[0]?.detail).toContain("page observation failed");
    expect(result.checks[0]?.detail).toContain("could not be read");
  });

  it("still fails an HTTP error page with its status", async () => {
    const result = await run(
      renderCheck,
      unusedClient,
      observerReturning(renderedVisit({ status: 500 })),
    );

    expect(result.passed).toBe(false);
    expect(result.checks[0]?.detail).toContain("returned 500");
  });

  it("still fails a real page that shows an error screen", async () => {
    const text =
      "Error: HTTP 400 Something went wrong while loading this page. Try again later or contact the store.";
    const result = await run(
      renderCheck,
      unusedClient,
      observerReturning(renderedVisit({ text, textLength: text.length, sample: text })),
    );

    expect(result.passed).toBe(false);
    expect(result.checks[0]?.detail).toContain("shows an error instead of content");
  });

  it("skips — never passes — without a browser", async () => {
    const result = await run(renderCheck, unusedClient);

    expect(result.checks[0]).toMatchObject({ id: "B1.render", status: "skip", level: "error" });
  });
});

describe("tier 2 against a site that never loaded", () => {
  it("does not turn the render gate green when the layout is empty", async () => {
    // The degenerate case: zero-element layout, so the spec↔DOM comparison is vacuously equal; every
    // measurement that needs a document is absent. Before the fix this run reported `passed: true`.
    const result = await run(
      renderGate,
      clientWithSpec({}),
      observerReturning(unreachedVisit({ navigationError: BROWSER_MESSAGE.refused })),
    );

    expect(result.passed).toBe(false);
    expect(result.checks.find((check) => check.id === "B1.render")).toMatchObject({
      status: "fail",
      level: "error",
    });
    expect(result.checks.find((check) => check.id === "B1.render")?.detail).toContain(
      "navigation failed",
    );
    expect(result.checks.find((check) => check.id === "B1.structure")).toMatchObject({
      status: "fail",
      level: "error",
    });
  });

  it("leaves no pass from a check that needed the visit", async () => {
    const result = await run(
      browserChecks,
      clientWithSpec({}),
      observerReturning(unreachedVisit({ navigationError: BROWSER_MESSAGE.refused })),
    );

    expect(result.passed).toBe(false);
    for (const id of ["B1.render", "B1.structure", "B4.content", "B2.console"]) {
      const check = result.checks.find((candidate) => candidate.id === id);
      expect(check, id).toMatchObject({ status: "fail" });
      expect(check?.detail, id).toContain("navigation failed");
    }
    expect(result.checks.some((check) => check.status === "pass")).toBe(false);
  });

  it("leaves no pass when the page loaded but could not be read", async () => {
    const message = "Execution context was destroyed, most likely because of a navigation";
    const text = `page read failed: ${message}`;
    const result = await run(
      browserChecks,
      clientWithSpec({}),
      observerReturning(
        renderedVisit({
          title: "",
          observationError: message,
          text,
          textLength: text.length,
          sample: text,
          nodesByType: {},
        }),
      ),
    );

    expect(result.passed).toBe(false);
    for (const id of ["B1.render", "B1.structure", "B4.content", "B2.console"]) {
      const check = result.checks.find((candidate) => candidate.id === id);
      expect(check, id).toMatchObject({ status: "fail" });
      expect(check?.detail, id).toContain("page observation failed");
    }
    expect(result.checks.some((check) => check.status === "pass")).toBe(false);
  });
});
