import type { BrowserSDK } from "@noname/browser-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  fakeSdk: null as unknown,
  initCalls: 0,
  runAction: vi.fn(async (name: string, work: () => unknown) => {
    void name;
    return await work();
  }),
  runBackground: vi.fn(async (work: () => unknown) => await work()),
}));

vi.mock("@noname/browser-sdk", () => ({
  init: vi.fn(async () => {
    hoisted.initCalls += 1;
    return hoisted.fakeSdk;
  }),
  getBrowserSessionId: () => "0f8fad5b-d9cb-469f-a165-70867728950e",
  resolveReplayPrivacyPolicy: (options: unknown) => options,
}));
vi.mock("../auth/org", () => ({
  resolveOrgIdFromHostname: async () => "org-1",
}));
vi.mock("../auth/session", () => ({
  recordSessionIdentity: () => undefined,
  notifyLogin: () => undefined,
  apiHeaders: () => ({}),
  sessionUserEmail: () => null,
  sessionUserId: () => "",
}));
vi.mock("../lib/api", () => ({
  apiFetchDataParsed: async () => ({ items: [], nextCursor: null }),
}));

import {
  initBrowserObservability,
  isBrowserBackgroundInvocation,
  runBrowserAction,
  runBrowserBackground,
} from "./browser-observability";

const fakeSdk = {
  enabled: true,
  trace: {
    runAction: hoisted.runAction,
    runBackground: hoisted.runBackground,
    getTraceHeaders: () => ({}),
    getContext: () => ({ traceId: "", spanId: "" }),
    setPageKey: () => undefined,
    flush: async () => undefined,
  },
  flags: {
    onAnyUpdate: () => () => undefined,
    getAll: () => ({}),
    getStatus: () => "ready",
    getLastError: () => null,
    evaluate: async () => undefined,
  },
  setUser: () => undefined,
  clearUser: () => undefined,
  analytics: {
    setContext: () => undefined,
    pageView: () => undefined,
  },
} as unknown as BrowserSDK;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("window", { location: { hostname: "store.test" } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("browser observability trace wiring", () => {
  it("runs explicitly untraced before the SDK is ready instead of dropping the action", async () => {
    await expect(runBrowserAction("before_init", () => 7)).resolves.toBe(7);
    await expect(runBrowserBackground(() => 8)).resolves.toBe(8);
    expect(hoisted.runAction).not.toHaveBeenCalled();
    expect(hoisted.runBackground).not.toHaveBeenCalled();
  });

  it("routes explicit actions and background work into the SDK trace module", async () => {
    hoisted.fakeSdk = fakeSdk;
    await initBrowserObservability();
    expect(hoisted.initCalls).toBe(1);
    expect(hoisted.runAction).not.toHaveBeenCalled();
    const { init } = await import("@noname/browser-sdk");
    const options = (init as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]?.[0] as {
      trace?: { propagateFetch?: boolean; exportSpans?: boolean };
    };
    expect(options.trace?.propagateFetch).toBe(true);
    expect(options.trace?.exportSpans).toBe(true);

    await expect(
      runBrowserAction("checkout_open", async () => {
        await Promise.resolve();
        return "opened";
      }),
    ).resolves.toBe("opened");
    expect(hoisted.runAction).toHaveBeenCalledTimes(1);
    expect(hoisted.runAction.mock.calls[0]?.[0]).toBe("checkout_open");

    await expect(
      runBrowserBackground(async () => {
        await Promise.resolve();
        return 42;
      }),
    ).resolves.toBe(42);
    expect(hoisted.runBackground).toHaveBeenCalledTimes(1);
  });

  it("scopes the background flag to the synchronous invocation so a later click still traces", async () => {
    const seen: boolean[] = [];
    await runBrowserBackground(async () => {
      seen.push(isBrowserBackgroundInvocation());
      await Promise.resolve();
      seen.push(isBrowserBackgroundInvocation());
    });
    expect(seen).toEqual([true, false]);
    expect(isBrowserBackgroundInvocation()).toBe(false);

    // A click arriving after the background invocation yielded is outside that sync wrapper and
    // therefore opens its own action root (the SDK runAction itself handles an open background).
    await runBrowserAction("click_after_yield", async () => undefined);
    expect(hoisted.runAction).toHaveBeenCalledWith("click_after_yield", expect.any(Function));
  });
});
