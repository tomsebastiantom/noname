import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { init } from "./index";

// The performance module lazily imports web-vitals, which needs a real DOM to observe. Stub it so these switch tests stay about
// whether a subsystem was constructed at all, not about browser APIs (that module has its own tests).
vi.mock("web-vitals", () => ({
  onLCP: () => undefined,
  onCLS: () => undefined,
  onINP: () => undefined,
  onFCP: () => undefined,
  onTTFB: () => undefined,
}));

/**
 * BSDK-02: every `enabled` leaf must actually disable its subsystem.
 *
 * Six leaves were accepted and never read — the SDK always constructed the real module, so `analytics: { enabled: false }` still shipped
 * analytics. Each test proves a subsystem is off by observing that **no request** leaves the page, the only proof a caller-facing switch
 * works.
 *
 * Parent status (465612e2), verified by replaying these tests against the parent sources: **six of the eight fail** — analytics, errors,
 * flags, performance and replay issued requests with the leaf set to false, and the trail never shipped at all because the buffer was
 * cleared before the report was built. The two that pass there (`breadcrumbsEnabled` and the default-on case) are **regression guards**,
 * and the first one passes on the parent for the wrong reason: with an always-empty buffer, an empty trail proves nothing.
 *
 * Replay is switched off in every other case: it samples 5% by default and its recorder needs a DOM, so leaving it on makes these tests
 * flaky for reasons unrelated to the leaf under test (the first draft did exactly that).
 */

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";

function stubBrowser() {
  vi.stubGlobal("window", {
    location: { href: "http://yoga.localhost/", hostname: "yoga.localhost" },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    sessionStorage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() },
    localStorage: { getItem: () => null, setItem: vi.fn() },
  });
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    visibilityState: "visible",
    querySelector: () => null,
  });
  vi.stubGlobal("navigator", { doNotTrack: "0", userAgent: UA, webdriver: false });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  stubBrowser();
  fetchMock = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Requests actually issued, filtered to a subsystem's endpoint path. */
function requestsTo(fragment: string): number {
  return fetchMock.mock.calls.filter((call) => String(call[0]).includes(fragment)).length;
}

describe("per-subsystem switches (BSDK-02)", () => {
  it("analytics.enabled=false issues no analytics request", async () => {
    const sdk = await init({
      analytics: { enabled: false, batchSize: 1 },
      replay: { enabled: false },
    });

    sdk.analytics.track("purchase", { total: 1 });
    sdk.analytics.pageView();
    await sdk.analytics.flush();

    expect(requestsTo("/api/analytics/track")).toBe(0);
  });

  it("errors.enabled=false captures nothing", async () => {
    const sdk = await init({ errors: { enabled: false }, replay: { enabled: false } });

    sdk.errors.capture(new Error("boom"));
    sdk.errors.breadcrumb("clicked", { id: "x" });

    expect(requestsTo("/api/analytics/error")).toBe(0);
  });

  it("errors.breadcrumbsEnabled=false sends a report with no trail", async () => {
    const sdk = await init({ errors: { breadcrumbsEnabled: false }, replay: { enabled: false } });

    sdk.errors.breadcrumb("clicked", { id: "x" });
    sdk.errors.capture(new Error("boom"));

    const call = fetchMock.mock.calls.find((entry) =>
      String(entry[0]).includes("/api/analytics/error"),
    );
    expect(call).toBeDefined();
    const request = call?.[1] as RequestInit | undefined;
    const body = JSON.parse(String(request?.body)) as { report: { breadcrumbs: unknown[] } };
    // The field stays present (consumers rely on it) but carries nothing — the switch did something.
    expect(body.report.breadcrumbs).toEqual([]);
  });

  it("ships the breadcrumb trail when breadcrumbs are enabled", async () => {
    const sdk = await init({ replay: { enabled: false } });

    sdk.errors.breadcrumb("clicked", { id: "x" });
    sdk.errors.capture(new Error("boom"));

    const call = fetchMock.mock.calls.find((entry) =>
      String(entry[0]).includes("/api/analytics/error"),
    );
    const request = call?.[1] as RequestInit | undefined;
    const body = JSON.parse(String(request?.body)) as {
      report: { breadcrumbs: Array<{ message: string }> };
    };
    // On the parent the buffer was cleared before the report was built, so this was always []. The trail is what makes an error
    // report actionable, and the `breadcrumbsEnabled` leaf below is only meaningful once it can be non-empty.
    expect(body.report.breadcrumbs.map((entry) => entry.message)).toEqual(["clicked"]);
  });

  it("flags.enabled=false never evaluates", async () => {
    const sdk = await init({ flags: { enabled: false }, replay: { enabled: false } });

    await sdk.flags.evaluate();

    expect(requestsTo("/api/flags/evaluate")).toBe(0);
  });

  it("performance.enabled=false reports nothing", async () => {
    const sdk = await init({
      performance: { enabled: false },
      analytics: { batchSize: 1 },
      replay: { enabled: false },
    });

    sdk.performance.report(() => undefined);
    sdk.performance.reportNavigation();
    await sdk.analytics.flush();

    expect(requestsTo("/api/analytics/track")).toBe(0);
  });

  it("replay.enabled=false does not start the recorder", async () => {
    const sdk = await init({ replay: { enabled: false, sampleRate: 1 } });

    sdk.replay.start();

    expect(sdk.replay.getSessionId()).toBe("");
    expect(requestsTo("/api/analytics/replay")).toBe(0);
  });

  it("leaves the default on when the option is absent", async () => {
    const sdk = await init({ analytics: { batchSize: 1 }, replay: { enabled: false } });

    sdk.analytics.track("purchase", { total: 1 });
    await sdk.analytics.flush();

    expect(requestsTo("/api/analytics/track")).toBe(1);
  });
});
