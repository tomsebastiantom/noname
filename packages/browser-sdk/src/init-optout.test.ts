import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { init } from "./index";

/**
 * BSdk-03: opt-out used to be a thrown exception, so a caller could not distinguish "the visitor said no" from
 * "the SDK is broken". It is now a disabled SDK with no side effects.
 */
function stubBrowser(options: { doNotTrack?: string; userAgent?: string }) {
  vi.stubGlobal("window", {
    location: { href: "http://yoga.localhost/", hostname: "yoga.localhost" },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    sessionStorage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() },
  });
  vi.stubGlobal("navigator", {
    doNotTrack: options.doNotTrack ?? "0",
    userAgent: options.userAgent ?? "Mozilla/5.0",
    webdriver: false,
  });
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}")),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("init opt-out", () => {
  it("returns a disabled SDK when DNT is set instead of throwing", async () => {
    stubBrowser({ doNotTrack: "1" });

    const sdk = await init({});

    expect(sdk.enabled).toBe(false);
    expect(() => sdk.analytics.track("x")).not.toThrow();
    expect(() => sdk.destroy()).not.toThrow();
  });

  it("returns a disabled SDK for a bot instead of throwing", async () => {
    stubBrowser({ userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1)" });

    const sdk = await init({});

    expect(sdk.enabled).toBe(false);
  });

  it("does not send anything from a disabled SDK", async () => {
    stubBrowser({ doNotTrack: "1" });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const sdk = await init({});
    sdk.analytics.track("page_view");
    await Promise.resolve();

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
