import { beforeEach, describe, expect, it, vi } from "vitest";

const { connect } = vi.hoisted(() => ({ connect: vi.fn() }));

// No browser is launched or connected: the transport is faked so the failure path can be exercised
// with the exact messages Playwright raises for a stopped site and a bad hostname.
vi.mock("playwright-core", () => ({ chromium: { connect } }));

import { browserChecks } from "../checks/browser";
import type { BrowserObserver, EvalClient, PageVisit } from "../types";
import { createBrowserObserver } from "./browser";

const renderCheck = browserChecks.filter((check) => check.meta.id === "B1.render");

const ORIGIN = "http://yogastore.test";

const unusedClient: EvalClient = {
  async getJson() {
    return { ok: false as const, kind: "http", status: 404, error: "unused" };
  },
};

type GotoResult = { status: () => number } | null;

/**
 * Playwright raises a multi-line error, with the call log coloured: the reason and the log must survive into
 * one plain sentence, because that sentence becomes the check's failure reason.
 */
function playwrightError(headline: string): Error {
  return new Error(
    `${headline}\nCall log:\n\u001b[2m  - navigating to "${ORIGIN}/", waiting until "domcontentloaded"\u001b[22m`,
  );
}

function installBrowser(
  goto: () => Promise<GotoResult>,
  page: { title?: string; body?: string } = {},
) {
  const fakePage = {
    setViewportSize: vi.fn(async () => {}),
    on: vi.fn(),
    goto: vi.fn(goto),
    waitForLoadState: vi.fn(async () => {}),
    title: vi.fn(async () => page.title ?? "Yoga Store"),
    locator: vi.fn(() => ({ innerText: async () => page.body ?? "" })),
    evaluate: vi.fn(async () => {
      throw new ReferenceError("document is not defined in this fake browser");
    }),
    addScriptTag: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  const context = { newPage: vi.fn(async () => fakePage), close: vi.fn(async () => {}) };
  const browser = { newContext: vi.fn(async () => context), close: vi.fn(async () => {}) };
  connect.mockResolvedValue(browser);
  return { page: fakePage, context, browser };
}

function observer() {
  return createBrowserObserver({ wsEndpoint: "ws://browser.test/", origin: ORIGIN });
}

async function render(visit: PageVisit) {
  const { evaluateChecks } = await import("../index");
  const replay: BrowserObserver = {
    async visit() {
      return visit;
    },
    async close() {},
  };
  return evaluateChecks(renderCheck, {
    client: unusedClient,
    tenantSlug: "yogastore",
    aggregateTypesDir: "",
    maxRoutes: 20,
    canReadDefinitions: false,
    browser: replay,
    siteBase: ORIGIN,
  });
}

beforeEach(() => {
  connect.mockReset();
});

describe("browser observer navigation failures", () => {
  it("records a connection-refused failure as data, not only as prose", async () => {
    installBrowser(async () => {
      throw playwrightError("page.goto: net::ERR_CONNECTION_REFUSED at http://yogastore.test/");
    });
    const browser = observer();

    const visit = await browser.visit("/");
    await browser.close();

    expect(visit.status).toBe(0);
    expect(visit.navigationError).toContain("net::ERR_CONNECTION_REFUSED");
    expect(visit.sample.startsWith("navigation failed:")).toBe(true);
    // The call log is collapsed and uncoloured: the sample is a sentence a report can print, not a stack trace.
    expect(visit.sample).not.toContain("\n");
    expect(visit.sample).not.toContain("\u001b");
    // Longer than the empty-shell floor, which is exactly why the old render check passed it.
    expect(visit.textLength).toBeGreaterThan(80);
    expect(visit.title).toBe("");
    expect(visit.nodesByType).toEqual({});
    expect(visit.overflow).toBeUndefined();
  });

  it("records a name-not-resolved failure the same way", async () => {
    installBrowser(async () => {
      throw playwrightError("page.goto: net::ERR_NAME_NOT_RESOLVED at http://yogastore.test/");
    });
    const browser = observer();

    const visit = await browser.visit("/");
    await browser.close();

    expect(visit.status).toBe(0);
    expect(visit.navigationError).toContain("net::ERR_NAME_NOT_RESOLVED");
    expect(visit.sample).toContain("navigation failed");
    expect(visit.sample).not.toContain("\n");
  });

  it("does not mark a page that loaded as a navigation failure", async () => {
    const body =
      "Welcome to the Yoga Store. Browse mats, blocks, straps and bolsters. Free shipping over CAD 75.";
    installBrowser(async () => ({ status: () => 200 }), { title: "Yoga Store", body });
    const browser = observer();

    const visit = await browser.visit("/");
    await browser.close();

    expect(visit.status).toBe(200);
    expect(visit.navigationError).toBeUndefined();
    expect(visit.title).toBe("Yoga Store");
    expect(visit.text).toBe(body);
    expect(visit.textLength).toBe(body.length);
    expect(visit.sample.startsWith("navigation failed:")).toBe(false);
  });

  it("reports no status and no navigation error when goto resolved without a response", async () => {
    // `page.goto` returns null for a non-HTTP document: there is no HTTP status, but navigation did not
    // throw. The check's status-0 rule — not the error field — is what fails this observation.
    installBrowser(async () => null);
    const browser = observer();

    const visit = await browser.visit("/");
    await browser.close();

    expect(visit.status).toBe(0);
    expect(visit.navigationError).toBeUndefined();
    expect(visit.sample).toBe("");
  });

  it("records a post-navigation read failure as an incomplete observation, not a navigation failure", async () => {
    // A read after a successful navigation throws (e.g. the execution context was destroyed): the page did
    // load, so this must not claim a navigation failure — and it must not become a pass either.
    const { page } = installBrowser(async () => ({ status: () => 200 }), {
      body: "partially rendered",
    });
    page.title.mockRejectedValueOnce(
      new Error("Execution context was destroyed, most likely because of a navigation"),
    );
    const browser = observer();

    const visit = await browser.visit("/");
    await browser.close();

    expect(visit.status).toBe(200);
    expect(visit.navigationError).toBeUndefined();
    expect(visit.observationError).toContain("Execution context was destroyed");
    expect(visit.sample.startsWith("page read failed:")).toBe(true);
    expect(visit.sample.startsWith("navigation failed:")).toBe(false);

    const result = await render(visit);

    expect(result.passed).toBe(false);
    expect(result.checks[0]).toMatchObject({ id: "B1.render", status: "fail", level: "error" });
    expect(result.checks[0]?.detail).toContain("page observation failed");
    expect(result.checks[0]?.detail).toContain("could not be read");
  });

  it("turns the observed message into a failed render check with the browser's reason", async () => {
    installBrowser(async () => {
      throw playwrightError("page.goto: net::ERR_CONNECTION_REFUSED at http://yogastore.test/");
    });
    const browser = observer();

    const visit = await browser.visit("/");
    await browser.close();

    const result = await render(visit);

    expect(result.passed).toBe(false);
    expect(result.checks[0]).toMatchObject({ id: "B1.render", status: "fail", level: "error" });
    expect(result.checks[0]?.detail).toContain("navigation failed");
    expect(result.checks[0]?.detail).toContain("net::ERR_CONNECTION_REFUSED");
  });
});
