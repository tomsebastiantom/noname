import { afterEach, describe, expect, it, vi } from "vitest";
import { createTraceModule } from "./trace";

const SESSION_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const ENDPOINT = "/api/analytics/spans";

type FakeWindow = {
  fetch: any;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  location: { origin: string };
};

function stubBrowser(options: { document?: { readyState: string } } = {}): {
  win: FakeWindow;
  originalFetch: any;
  fire: (type: string) => void;
  headersOf: (call: number) => Headers;
} {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const fetchMock: any = vi.fn(async () => new Response("{}", { status: 200 }));
  const win: FakeWindow = {
    fetch: fetchMock,
    addEventListener: vi.fn((type: string, listener: (...args: unknown[]) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(listener);
    }),
    removeEventListener: vi.fn((type: string, listener: (...args: unknown[]) => void) => {
      listeners.get(type)?.delete(listener);
    }),
    location: { origin: "http://store.test" },
  };
  vi.stubGlobal("window", win);
  if (options.document) {
    vi.stubGlobal("document", {
      readyState: options.document.readyState,
      visibilityState: "visible",
    });
  }
  return {
    win,
    originalFetch: fetchMock,
    fire(type) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener();
    },
    headersOf(call) {
      const init = fetchMock.mock.calls[call]?.[1] as RequestInit | undefined;
      return new Headers(init?.headers);
    },
  };
}

type ExportedSpan = {
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  sessionId?: string;
  kind?: string;
  name?: string;
  startTimeMs?: number;
  durationMs?: number;
  status?: string;
  attributes?: Record<string, unknown>;
  orgId?: unknown;
  userId?: unknown;
  service?: unknown;
  release?: unknown;
  environment?: unknown;
};

function stubTransport(): Array<{ url: string; body: { spans: ExportedSpan[] } }> {
  const sends: Array<{ url: string; body: { spans: ExportedSpan[] } }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      sends.push({ url, body: JSON.parse(String(init.body)) as { spans: ExportedSpan[] } });
      return new Response("{}", { status: 201 });
    }),
  );
  return sends;
}

const disposers: Array<{ dispose: () => void }> = [];

function traceOptions(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    propagateFetch: true,
    exportSpans: true,
    endpoint: ENDPOINT,
    getHeaders: () => ({}),
    getSessionId: () => SESSION_ID,
    getPageKey: () => "/checkout",
    ignoreUrls: [ENDPOINT],
    random: () => 0,
    ...overrides,
  };
}

afterEach(() => {
  for (const disposer of disposers.splice(0)) disposer.dispose();
  vi.unstubAllGlobals();
});

function spans(sends: ReturnType<typeof stubTransport>): ExportedSpan[] {
  return sends.flatMap((send) => send.body.spans);
}

describe("action roots and fetch parenting", () => {
  it("gives a user action one trace root and parents concurrent fetches at call time", async () => {
    const browser = stubBrowser();
    const sends = stubTransport();
    const deferred = new Map<string, (response: Response) => void>();
    browser.win.fetch.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      return new Promise<Response>((resolve) => deferred.set(url, resolve));
    });
    const trace = createTraceModule(traceOptions());
    disposers.push(trace);

    const captured: {
      context?: { traceId: string; spanId: string };
      headers?: { traceparent?: string; "x-session-id"?: string };
    } = {};
    const action = trace.runAction("checkout_open", async () => {
      captured.context = trace.getContext();
      captured.headers = trace.getTraceHeaders();
      const first = browser.win.fetch("/api/cart");
      const second = browser.win.fetch("/api/session");
      // Resolve the later fetch first to prove parenting never depends on completion order.
      deferred.get("/api/session")?.(new Response("{}", { status: 200 }));
      deferred.get("/api/cart")?.(new Response("{}", { status: 200 }));
      await Promise.all([first, second]);
    });
    await action;
    await trace.flush();

    const exported = spans(sends);
    const root = exported.find((span) => span.kind === "action");
    const fetches = exported.filter((span) => span.kind === "fetch");
    expect(root).toBeDefined();
    expect(fetches).toHaveLength(2);
    expect(root?.traceId).toBe(captured.context?.traceId);
    expect(root?.parentSpanId).toBeUndefined();
    expect(root?.name).toBe("action");
    expect(root?.attributes).toEqual({
      "action.name": "checkout_open",
      "page.key": "/checkout",
    });
    expect(root?.sessionId).toBe(SESSION_ID);
    expect(captured.headers?.traceparent).toBe(
      `00-${String(root?.traceId)}-${String(root?.spanId)}-01`,
    );
    expect(captured.headers?.["x-session-id"]).toBe(SESSION_ID);

    const fetchIds = fetches.map((span) => String(span.spanId));
    expect(new Set(fetchIds).size).toBe(2);
    for (const fetch of fetches) {
      expect(fetch.traceId).toBe(root?.traceId);
      expect(fetch.parentSpanId).toBe(root?.spanId);
      // Neither concurrent fetch becomes the parent of the other.
      expect(fetch.parentSpanId).not.toBe(firstOther(fetch, fetchIds));
      expect(fetch.name).toBe("fetch");
      expect(fetch.status).toBe("ok");
      expect(fetch.attributes?.["http.method"]).toBe("GET");
    }
    const fetchCalls = browser.originalFetch.mock.calls as Array<
      [unknown, RequestInit | undefined]
    >;
    for (const [, init] of fetchCalls) {
      expect(new Headers((init as RequestInit).headers).get("x-session-id")).toBe(SESSION_ID);
    }

    // Each fetch's traceparent names that fetch's own span, so the server span parents to it.
    for (const fetch of fetches) {
      const call = fetchCalls.find(
        ([, init]) =>
          new Headers((init as RequestInit).headers).get("traceparent") ===
          `00-${String(fetch.traceId)}-${String(fetch.spanId)}-01`,
      );
      expect(call).toBeDefined();
    }
    const allTraceparents = fetchCalls.map(([, init]) =>
      new Headers((init as RequestInit).headers).get("traceparent"),
    );
    expect(
      allTraceparents.every((value) => value?.startsWith(`00-${String(root?.traceId)}-`)),
    ).toBe(true);
  });

  it("marks a throwing action as an error and still closes its root", async () => {
    stubBrowser();
    const sends = stubTransport();
    const trace = createTraceModule(traceOptions());
    disposers.push(trace);

    await expect(
      trace.runAction("save_failed", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await trace.flush();

    const root = spans(sends).find((span) => span.kind === "action");
    expect(root?.status).toBe("error");
  });

  it("keeps each module instance's trace identity independent", async () => {
    stubBrowser();
    const sends = stubTransport();
    const first = createTraceModule(traceOptions());
    const second = createTraceModule(traceOptions());
    disposers.push(first, second);
    const firstIds = await first.runAction("one", async () => {
      const id = first.getContext().traceId;
      await first.runAction("nested", async () => undefined);
      return id;
    });
    const secondIds = await second.runAction("two", async () => second.getContext().traceId);
    expect(firstIds).not.toBe(secondIds);
    await Promise.all([first.flush(), second.flush()]);
    const roots = spans(sends).filter((span) => span.kind === "action");
    expect(roots).toHaveLength(3);
    expect(new Set(roots.map((root) => root.traceId)).size).toBe(3);
  });
});

function firstOther(span: { spanId?: string }, ids: string[]): string {
  return ids.find((id) => id !== span.spanId) ?? "";
}

describe("sampling", () => {
  it("decides once for the trace and inherits the decision on every fetch", async () => {
    const browser = stubBrowser();
    const sends = stubTransport();
    const trace = createTraceModule(traceOptions({ sampleRate: 0.5, random: () => 0.9 }));
    disposers.push(trace);

    let traceId = "";
    await trace.runAction("unsampled_action", async () => {
      traceId = trace.getContext().traceId;
      await browser.win.fetch("/api/first");
      await browser.win.fetch("/api/second");
    });
    await trace.flush();

    expect(sends).toHaveLength(0);
    const traceparents = (
      browser.originalFetch.mock.calls as Array<[unknown, RequestInit | undefined]>
    ).map(([, init]) => new Headers((init as RequestInit).headers).get("traceparent"));
    expect(traceparents).toHaveLength(2);
    for (const traceparent of traceparents) {
      expect(traceparent).toMatch(new RegExp(`^00-${traceId}-[0-9a-f]{16}-00$`));
    }
    // The decision is the trace's, not re-rolled per fetch: both fetches carry flags 00.
    expect(traceparents[0]?.endsWith("-00")).toBe(true);
    expect(traceparents[1]?.endsWith("-00")).toBe(true);
  });

  it("exports a sampled root and its children with sampled flags", async () => {
    const browser = stubBrowser();
    const sends = stubTransport();
    const trace = createTraceModule(traceOptions({ sampleRate: 0.5, random: () => 0.1 }));
    disposers.push(trace);

    await trace.runAction("sampled_action", async () => {
      await browser.win.fetch("/api/one");
    });
    await trace.flush();

    const exported = spans(sends);
    expect(exported.filter((span) => span.kind === "action")).toHaveLength(1);
    expect(exported.filter((span) => span.kind === "fetch")).toHaveLength(1);
    expect(
      browser
        .headersOf(0)
        .get("traceparent")
        ?.startsWith(`00-${String(exported[0]?.traceId)}-`),
    ).toBe(true);
    expect(browser.headersOf(0).get("traceparent")?.endsWith("-01")).toBe(true);
  });

  it("keeps traceparent propagation when span export is off", async () => {
    const browser = stubBrowser();
    const sends = stubTransport();
    const trace = createTraceModule(traceOptions({ exportSpans: false }));
    disposers.push(trace);

    await trace.runAction("propagate_only", async () => {
      await browser.win.fetch("/api/one");
    });
    await trace.flush();

    expect(sends).toHaveLength(0);
    expect(browser.headersOf(0).get("traceparent")).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  });
});

describe("page load root", () => {
  it("parents pre-load fetches to page_load and gives post-load fetches their own trace", async () => {
    const browser = stubBrowser({ document: { readyState: "loading" } });
    const sends = stubTransport();
    const pageStart = Math.round(performance.timeOrigin);
    let clock = pageStart + 25;
    const trace = createTraceModule(traceOptions({ now: () => clock }));
    disposers.push(trace);

    clock = pageStart + 50;
    await browser.win.fetch("/api/schema");
    browser.fire("load");
    clock = pageStart + 100;
    await browser.win.fetch("/api/poll");

    await trace.flush();
    const exported = spans(sends);
    const pageLoad = exported.find((span) => span.kind === "page_load");
    const fetches = exported.filter((span) => span.kind === "fetch");
    expect(pageLoad).toMatchObject({
      kind: "page_load",
      name: "page_load",
      startTimeMs: pageStart,
      durationMs: 50,
      status: "ok",
      attributes: { "page.key": "/checkout" },
    });
    expect(pageLoad?.parentSpanId).toBeUndefined();
    expect(fetches).toHaveLength(2);
    const beforeLoad = fetches.find((span) => span.parentSpanId === pageLoad?.spanId);
    expect(beforeLoad).toBeDefined();
    expect(beforeLoad?.traceId).toBe(pageLoad?.traceId);
    const afterLoad = fetches.find((span) => span.parentSpanId === undefined);
    expect(afterLoad).toBeDefined();
    expect(afterLoad?.traceId).not.toBe(pageLoad?.traceId);
    expect(afterLoad?.traceId).not.toBe(beforeLoad?.traceId);
  });

  it("ends a page_load root immediately when the document is already complete", async () => {
    stubBrowser({ document: { readyState: "complete" } });
    const sends = stubTransport();
    const trace = createTraceModule(
      traceOptions({ now: () => Math.round(performance.timeOrigin) + 10 }),
    );
    disposers.push(trace);
    await trace.flush();
    const pageLoad = spans(sends).find((span) => span.kind === "page_load");
    expect(pageLoad?.durationMs).toBe(10);
  });
});

describe("background polling", () => {
  it("gives a background fetch its own root instead of labeling it a user action", async () => {
    const browser = stubBrowser();
    const sends = stubTransport();
    const trace = createTraceModule(traceOptions());
    disposers.push(trace);

    await trace.runBackground(async () => {
      await browser.win.fetch("/api/notifications/poll");
    });
    await trace.flush();

    const exported = spans(sends);
    expect(exported.filter((span) => span.kind === "action")).toHaveLength(0);
    const fetch = exported.find((span) => span.kind === "fetch");
    expect(fetch).toBeDefined();
    expect(fetch?.parentSpanId).toBeUndefined();
    expect(fetch?.name).toBe("fetch");
  });

  it("does not attach a background fetch started while an action is open to that action", async () => {
    const browser = stubBrowser();
    const sends = stubTransport();
    const trace = createTraceModule(traceOptions());
    disposers.push(trace);

    let actionTraceId = "";
    let backgroundTraceId = "";
    await trace.runAction("checkout_open", async () => {
      actionTraceId = trace.getContext().traceId;
      await browser.win.fetch("/api/cart");
      await trace.runBackground(async () => {
        backgroundTraceId = trace.getContext().traceId === "" ? "" : "should-not-have-context";
        await browser.win.fetch("/api/poll");
      });
      expect(trace.getContext().traceId).toBe(actionTraceId);
    });
    await trace.flush();

    const exported = spans(sends);
    const action = exported.find((span) => span.kind === "action");
    const fetches = exported.filter((span) => span.kind === "fetch");
    const actionChild = fetches.find((span) => span.parentSpanId === action?.spanId);
    const poll = fetches.find((span) => span.parentSpanId === undefined);
    expect(actionChild).toBeDefined();
    expect(actionChild?.traceId).toBe(actionTraceId);
    expect(poll).toBeDefined();
    expect(poll?.traceId).not.toBe(actionTraceId);
    expect(backgroundTraceId).toBe("");
    expect(poll?.traceId).toBeDefined();
  });

  it("treats overlapping actions as ambiguous and never parents their fetches to one another", async () => {
    const browser = stubBrowser();
    const sends = stubTransport();
    const trace = createTraceModule(traceOptions());
    disposers.push(trace);

    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const first = trace.runAction("first_action", async () => {
      await gate;
      await browser.win.fetch("/api/first");
    });
    const second = trace.runAction("second_action", async () => {
      await gate;
      await browser.win.fetch("/api/second");
    });
    openGate();
    await Promise.all([first, second]);
    await trace.flush();

    const fetches = spans(sends).filter((span) => span.kind === "fetch");
    expect(fetches).toHaveLength(2);
    for (const fetch of fetches) {
      expect(fetch.parentSpanId).toBeUndefined();
    }
    expect(trace.getContext()).toEqual({ traceId: "", spanId: "" });
  });

  it("opens an explicit action root inside an open background scope and restores background after", async () => {
    const browser = stubBrowser();
    const sends = stubTransport();
    const trace = createTraceModule(traceOptions());
    disposers.push(trace);

    let actionTraceId = "";
    const result = await trace.runBackground(async () => {
      const beforeAction = trace.getContext();
      const actionResult = await trace.runAction("click_during_polling", async () => {
        actionTraceId = trace.getContext().traceId;
        await browser.win.fetch("/api/click");
        return "clicked";
      });
      const afterAction = trace.getContext();
      await browser.win.fetch("/api/poll-after");
      return { beforeAction, afterAction, actionResult };
    });
    await trace.flush();

    expect(result.actionResult).toBe("clicked");
    expect(actionTraceId).not.toBe("");
    expect(result.beforeAction).toEqual({ traceId: "", spanId: "" });
    expect(result.afterAction).toEqual({ traceId: "", spanId: "" });
    const exported = spans(sends);
    const action = exported.find((span) => span.kind === "action");
    expect(action).toBeDefined();
    expect(action?.traceId).toBe(actionTraceId);
    const fetches = exported.filter((span) => span.kind === "fetch");
    const clickChild = fetches.find((span) => span.parentSpanId === action?.spanId);
    const backgroundFetch = fetches.find((span) => span.parentSpanId === undefined);
    expect(clickChild).toBeDefined();
    expect(clickChild?.traceId).toBe(actionTraceId);
    expect(backgroundFetch).toBeDefined();
    expect(backgroundFetch?.traceId).not.toBe(actionTraceId);
  });
});

describe("strict safe data", () => {
  it("never exports a URL/token/query in a name or attribute and keeps only the closed allowlist", async () => {
    const browser = stubBrowser();
    const sends = stubTransport();
    const trace = createTraceModule(
      traceOptions({
        getPageKey: () => "/checkout?token=page-secret#frag",
      }),
    );
    disposers.push(trace);

    await trace.runAction("checkout open?token=action-secret", async () => {
      await browser.win.fetch("http://store.test/api/order?token=fetch-secret#fragment");
    });
    await trace.flush();

    const serialized = JSON.stringify(sends);
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("https://store.test");
    expect(serialized).not.toContain("fragment");
    const exported = spans(sends);
    for (const span of exported) {
      expect(["page_load", "action", "fetch"]).toContain(span.kind);
      expect(span.name).toBe(span.kind);
      for (const key of Object.keys((span.attributes ?? {}) as Record<string, unknown>)) {
        expect(["action.name", "page.key", "http.method", "http.status_code"]).toContain(key);
      }
      expect(span.orgId).toBeUndefined();
      expect(span.userId).toBeUndefined();
      expect(span.service).toBeUndefined();
      expect(span.release).toBeUndefined();
      expect(span.environment).toBeUndefined();
    }
  });

  it("drops export when the session correlation id is not a valid opaque session", async () => {
    stubBrowser();
    const sends = stubTransport();
    const trace = createTraceModule(traceOptions({ getSessionId: () => "bad session" }));
    disposers.push(trace);
    await trace.runAction("no_session", async () => undefined);
    await trace.flush();
    expect(sends).toHaveLength(0);
  });

  it("ignores its own telemetry endpoints so span uploads never trace themselves", async () => {
    const browser = stubBrowser();
    const sends = stubTransport();
    const trace = createTraceModule(traceOptions());
    disposers.push(trace);
    await trace.runAction("telemetry_upload", async () => {
      await browser.win.fetch(ENDPOINT);
      await browser.win.fetch(`${ENDPOINT}?retry=1`);
    });
    await trace.flush();
    // Only the action root; the two POSTs to the span endpoint were passed through untouched.
    const exported = spans(sends);
    expect(exported.filter((span) => span.kind === "fetch")).toHaveLength(0);
    expect(browser.originalFetch).toHaveBeenCalledTimes(2);
    expect(browser.headersOf(0).get("traceparent")).toBeNull();
    expect(browser.headersOf(1).get("traceparent")).toBeNull();
  });
});

describe("same-origin propagation", () => {
  it("only same-origin requests receive trace headers and fetch spans", async () => {
    const browser = stubBrowser();
    const sends = stubTransport();
    const trace = createTraceModule(traceOptions());
    disposers.push(trace);

    await trace.runAction("mixed_origins", async () => {
      await browser.win.fetch("/api/same");
      await browser.win.fetch("http://store.test/api/absolute-same");
      await browser.win.fetch("https://r2.example/upload?X-Amz-Signature=upload-secret");
      await browser.win.fetch("http://assets.other.test/avatar.png");
      await browser.win.fetch("//cdn.example/script.js");
    });
    await trace.flush();

    const calls = browser.originalFetch.mock.calls as Array<[unknown, RequestInit | undefined]>;
    expect(calls).toHaveLength(5);
    const headerOf = (index: number, name: string): string | null => {
      const init = calls[index]?.[1] as RequestInit | undefined;
      return new Headers(init?.headers).get(name);
    };
    for (const sameOrigin of [0, 1]) {
      expect(headerOf(sameOrigin, "traceparent")).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
      expect(headerOf(sameOrigin, "x-session-id")).toBe(SESSION_ID);
    }
    for (const crossOrigin of [2, 3, 4]) {
      expect(headerOf(crossOrigin, "traceparent")).toBeNull();
      expect(headerOf(crossOrigin, "x-session-id")).toBeNull();
    }

    const exported = spans(sends);
    expect(exported.filter((span) => span.kind === "action")).toHaveLength(1);
    expect(exported.filter((span) => span.kind === "fetch")).toHaveLength(2);
    const serialized = JSON.stringify(sends);
    expect(serialized).not.toContain("r2.example");
    expect(serialized).not.toContain("assets.other.test");
    expect(serialized).not.toContain("cdn.example");
    expect(serialized).not.toContain("upload-secret");
  });
});

describe("beacon batching", () => {
  it("clamps batchSize to 100 and chunks an unload beacon into at most 100 spans", async () => {
    const browser = stubBrowser();
    const pending = new Promise<Response>(() => undefined);
    const sentBodies: Array<{ spans: unknown[] }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        sentBodies.push(JSON.parse(String(init.body)) as { spans: unknown[] });
        return pending;
      }),
    );
    const beacons: Array<{ spans: unknown[] }> = [];
    vi.stubGlobal("navigator", {
      sendBeacon: vi.fn((_url: string, body: string) => {
        beacons.push(JSON.parse(body) as { spans: unknown[] });
        return true;
      }),
    });
    const trace = createTraceModule(traceOptions({ batchSize: 500, flushIntervalMs: 60_000 }));
    disposers.push(trace);

    await trace.runAction("bulk", async () => {
      for (let index = 0; index < 250; index += 1) {
        await browser.win.fetch(`/api/bulk/${index}`);
      }
    });

    // The first (clamped to 100) batch is in flight and never resolves; 150 fetch spans plus the
    // action root are buffered for the unload beacon.
    expect(sentBodies).toHaveLength(1);
    expect(sentBodies[0]?.spans).toHaveLength(100);
    browser.fire("beforeunload");
    expect(beacons.map((beacon) => beacon.spans.length)).toEqual([100, 51]);
    for (const beacon of beacons) expect(beacon.spans.length).toBeLessThanOrEqual(100);
  });
});

describe("fetch patch lifecycle", () => {
  it("restores window.fetch on dispose and does not clobber a later patch", () => {
    const browser = stubBrowser();
    const original = browser.win.fetch;
    const trace = createTraceModule(traceOptions());
    expect(browser.win.fetch).not.toBe(original);
    trace.dispose();
    expect(browser.win.fetch).toBe(original);

    const second = stubBrowser();
    const secondOriginal = second.win.fetch;
    const secondTrace = createTraceModule(traceOptions());
    const later = vi.fn(async () => new Response("{}"));
    second.win.fetch = later as never;
    secondTrace.dispose();
    expect(second.win.fetch).toBe(later);
    expect(second.win.fetch).not.toBe(secondOriginal);
  });

  it("propagates an explicit traceparent while still parenting the server span to the fetch span", async () => {
    const browser = stubBrowser();
    stubTransport();
    const trace = createTraceModule(traceOptions());
    disposers.push(trace);
    const suppliedTrace = "0123456789abcdef0123456789abcdef";
    const suppliedParent = "0123456789abcdef";
    await browser.win.fetch("/api/manual", {
      headers: { traceparent: `00-${suppliedTrace}-${suppliedParent}-01` },
    });
    const traceparent = browser.headersOf(0).get("traceparent");
    // The trace id is preserved; the span id is the fetch span so the server parents to it.
    expect(traceparent).toMatch(new RegExp(`^00-${suppliedTrace}-[0-9a-f]{16}-01$`));
    expect(traceparent).not.toBe(`00-${suppliedTrace}-${suppliedParent}-01`);
  });
});
