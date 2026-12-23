import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFlagsModule } from "./flags";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  close(): void {
    this.closed = true;
  }

  emit(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  fail(): void {
    this.onerror?.(new Event("error"));
  }
}

const context = () => ({
  subject: { kind: "session" as const, key: "session-1" },
  schemaId: null,
  variantId: null,
  contextProperties: {},
});

type EvaluateRequest = { flagKeys?: string[] };
let evaluateRequests: EvaluateRequest[];
let ticketRequests: number;
let evaluateResponder: () => Response | Promise<Response>;
let ticketResponder: () => Response | Promise<Response>;

function responseWith(evaluations: Array<{ flagKey: string; value: unknown }>): Response {
  return new Response(JSON.stringify({ data: { evaluations } }), { status: 200 });
}

function installFetchStub(): void {
  evaluateRequests = [];
  ticketRequests = 0;
  evaluateResponder = () => responseWith([{ flagKey: "checkout", value: true }]);
  ticketResponder = () =>
    new Response(JSON.stringify({ data: { ticket: "ticket-1" } }), { status: 200 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/stream/ticket")) {
        ticketRequests += 1;
        return ticketResponder();
      }
      if (url.endsWith("/evaluate")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { flagKeys?: string[] };
        evaluateRequests.push({ flagKeys: body.flagKeys });
        return evaluateResponder();
      }
      throw new Error(`unexpected fetch: ${url}`);
    }),
  );
}

async function settle(): Promise<void> {
  for (let index = 0; index < 50; index += 1) await Promise.resolve();
}

function source(index = 0): FakeEventSource {
  const found = FakeEventSource.instances[index];
  if (!found) throw new Error(`missing EventSource #${index}`);
  return found;
}

async function openModule() {
  const flags = createFlagsModule("https://api.example.com/flags/evaluate", context);
  await settle();
  return flags;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolver) => {
    resolve = resolver;
  });
  return { promise, resolve };
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  installFetchStub();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("flag stream client lifecycle", () => {
  it("opens one stream after the initial evaluation", async () => {
    const flags = await openModule();

    expect(evaluateRequests).toHaveLength(1);
    expect(ticketRequests).toBe(1);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(flags.get("checkout")).toBe(true);

    source().emit({ type: "connected" });
    await settle();

    expect(evaluateRequests).toHaveLength(1);
  });

  it("re-evaluates the full flag set after a reconnect, not on the first connect", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const flags = await openModule();

    source().emit({ type: "connected" });
    await settle();
    expect(evaluateRequests).toHaveLength(1);

    evaluateResponder = () => responseWith([{ flagKey: "checkout", value: false }]);
    source().fail();
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();

    expect(FakeEventSource.instances).toHaveLength(2);
    source(1).emit({ type: "connected" });
    await settle();

    expect(evaluateRequests).toHaveLength(2);
    expect(evaluateRequests[1]?.flagKeys).toBeUndefined();
    expect(flags.get("checkout")).toBe(false);
  });

  it("resyncs after a failed first connection attempt later succeeds", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const firstTicket = deferred<Response>();
    let tickets = 0;
    ticketResponder = () => {
      tickets += 1;
      return tickets === 1
        ? firstTicket.promise
        : new Response(JSON.stringify({ data: { ticket: "ticket-2" } }), { status: 200 });
    };
    const flags = await openModule();

    expect(FakeEventSource.instances).toHaveLength(0);
    firstTicket.resolve(new Response("", { status: 500 }));
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();

    expect(FakeEventSource.instances).toHaveLength(1);
    source().emit({ type: "connected" });
    await settle();

    expect(evaluateRequests).toHaveLength(2);
    expect(flags.get("checkout")).toBe(true);
  });

  it("starts the stream after a later successful evaluation when the initial one failed", async () => {
    let evaluations = 0;
    evaluateResponder = () => {
      evaluations += 1;
      return evaluations === 1
        ? new Response("", { status: 503 })
        : responseWith([{ flagKey: "checkout", value: true }]);
    };
    const flags = await openModule();

    expect(flags.getStatus()).toBe("failed");
    expect(ticketRequests).toBe(0);
    expect(FakeEventSource.instances).toHaveLength(0);

    await flags.evaluate();
    await settle();

    expect(flags.getStatus()).toBe("ready");
    expect(ticketRequests).toBe(1);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("uses exponential backoff with 20% jitter", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    await openModule();

    source().fail();
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeEventSource.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(FakeEventSource.instances).toHaveLength(2);

    source(1).fail();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(FakeEventSource.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(FakeEventSource.instances).toHaveLength(3);
  });

  it("shortens the first retry by the jitter lower bound", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    await openModule();

    source().fail();
    await vi.advanceTimersByTimeAsync(799);
    expect(FakeEventSource.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it("lengthens the first retry by the jitter upper bound", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(1);
    await openModule();

    source().fail();
    await vi.advanceTimersByTimeAsync(1_199);
    expect(FakeEventSource.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it("keeps a single reconnect timer when the same source errors repeatedly", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    await openModule();

    const first = source();
    first.fail();
    first.fail();

    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it("reconnects immediately on online, focus and visibility while the stream is down", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const windowTarget = new EventTarget();
    const documentTarget = new EventTarget();
    Object.defineProperty(documentTarget, "visibilityState", {
      value: "visible",
      configurable: true,
    });
    vi.stubGlobal("window", windowTarget);
    vi.stubGlobal("document", documentTarget);
    await openModule();

    source().fail();
    windowTarget.dispatchEvent(new Event("online"));
    await settle();
    expect(FakeEventSource.instances).toHaveLength(2);

    windowTarget.dispatchEvent(new Event("online"));
    await settle();
    expect(FakeEventSource.instances).toHaveLength(2);

    source(1).fail();
    windowTarget.dispatchEvent(new Event("focus"));
    await settle();
    expect(FakeEventSource.instances).toHaveLength(3);

    source(2).fail();
    documentTarget.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(FakeEventSource.instances).toHaveLength(4);
  });

  it("drops a cached flag when its keyed evaluation no longer returns it", async () => {
    const flags = await openModule();
    const updates: Array<[string, unknown]> = [];
    flags.onAnyUpdate((key, value) => updates.push([key, value]));

    evaluateResponder = () => responseWith([]);
    source().emit({ key: "checkout" });
    await settle();

    expect(flags.get("checkout")).toBeUndefined();
    expect(updates).toEqual([["checkout", undefined]]);
  });

  it("removes cached flags missing from a successful full evaluation", async () => {
    evaluateResponder = () =>
      responseWith([
        { flagKey: "checkout", value: true },
        { flagKey: "summer_sale", value: true },
      ]);
    const flags = await openModule();
    const updates: Array<[string, unknown]> = [];
    flags.onAnyUpdate((key, value) => updates.push([key, value]));

    evaluateResponder = () => responseWith([{ flagKey: "checkout", value: true }]);
    await flags.evaluate();
    await settle();

    expect(flags.get("summer_sale")).toBeUndefined();
    expect(updates).toEqual([["summer_sale", undefined]]);
  });

  it("keeps cached flags when an evaluation response has no evaluations array", async () => {
    const flags = await openModule();

    evaluateResponder = () => new Response(JSON.stringify({ data: {} }), { status: 200 });
    await flags.evaluate();
    await settle();

    expect(flags.get("checkout")).toBe(true);
    expect(flags.getStatus()).toBe("failed");
    expect(flags.getLastError()).toMatch(/missing evaluations/);
  });

  it("does not let an older full evaluation overwrite a newer keyed update", async () => {
    const flags = await openModule();
    const full = deferred<Response>();
    const keyed = deferred<Response>();
    const pending = [full, keyed];
    evaluateResponder = () => {
      const next = pending.shift();
      if (!next) throw new Error("unexpected evaluation");
      return next.promise;
    };

    const fullEvaluation = flags.evaluate();
    source().emit({ key: "checkout" });
    await settle();

    keyed.resolve(responseWith([{ flagKey: "checkout", value: false }]));
    await settle();
    full.resolve(responseWith([{ flagKey: "checkout", value: true }]));
    await fullEvaluation;
    await settle();

    expect(flags.get("checkout")).toBe(false);
  });
});
