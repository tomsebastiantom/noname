import { afterEach, describe, expect, it, vi } from "vitest";
import { getBrowserSessionId } from "./index";

/**
 * The page loader needs the browser session id for its first schema request before telemetry init finishes.
 * `getBrowserSessionId` reads the cheap session record `init()` adopts — it must not start the SDK, and it must
 * keep the opt-out semantics `init()` has (no id for DNT/GPC or a bot).
 */
function stubBrowser(options: { doNotTrack?: string } = {}) {
  const store = new Map<string, string>();
  const sessionStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
  vi.stubGlobal("window", {
    location: { href: "http://yoga.localhost/", hostname: "yoga.localhost" },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    sessionStorage,
  });
  // The SDK's session module reads the global, not a property of the stubbed window.
  vi.stubGlobal("sessionStorage", sessionStorage);
  vi.stubGlobal("navigator", {
    doNotTrack: options.doNotTrack ?? "0",
    userAgent: "Mozilla/5.0",
    webdriver: false,
  });
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("getBrowserSessionId", () => {
  it("returns the id from the cheap session record init() adopts, without starting the SDK", () => {
    const store = stubBrowser();

    const id = getBrowserSessionId();

    expect(id).toBeTruthy();
    const sessions = JSON.parse(store.get("noname_session") ?? "[]") as Array<{ id?: string }>;
    expect(sessions.at(-1)?.id).toBe(id);
    // Storage-backed: the next read is the same session, not a new one.
    expect(getBrowserSessionId()).toBe(id);
  });

  it("does not mint an id for an opted-out visitor", () => {
    const store = stubBrowser({ doNotTrack: "1" });

    expect(getBrowserSessionId()).toBeNull();
    expect(store.has("noname_session")).toBe(false);
  });

  it("returns null outside a browser", () => {
    vi.stubGlobal("window", undefined);

    expect(getBrowserSessionId()).toBeNull();
  });
});
