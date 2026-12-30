import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const hoisted = vi.hoisted(() => ({
  fetchRequests: vi.fn(),
  fetchRequestTrace: vi.fn(),
}));

vi.mock("../../data/requests", () => ({
  fetchRequests: hoisted.fetchRequests,
  fetchRequestTrace: hoisted.fetchRequestTrace,
}));

import { REQUEST_ERROR_CODES, requestsActions, resetRequestsActionsForTests } from "./requests";

const STATE = ADMIN_STATE.requests;
const TRACE = "a".repeat(32);
const FROM = "2026-12-01T00:00:00.000Z";
const TO = "2026-12-02T00:00:00.000Z";

const SUMMARY = {
  traceId: TRACE,
  rootSpanId: "b".repeat(16),
  rootName: "POST /api/checkout",
  rootService: "noname-server",
  route: "/api/checkout",
  outcome: "error",
  status: "error",
  startTime: FROM,
  durationMs: 100,
  spanCount: 2,
  sessionId: "11111111-1111-4111-8111-111111111111",
  userId: "user-1",
  requestId: "req-1",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function harness() {
  const state: Record<string, unknown> = {};
  return {
    state,
    setState: (path: string, value: unknown) => {
      state[path] = value;
    },
  };
}

beforeEach(() => {
  resetRequestsActionsForTests();
  hoisted.fetchRequests.mockReset();
  hoisted.fetchRequestTrace.mockReset();
});

describe("requests actions", () => {
  it("loads a filtered cursor page and records both server cursors", async () => {
    hoisted.fetchRequests.mockResolvedValueOnce({
      items: [SUMMARY],
      nextCursor: "n2",
      previousCursor: "p1",
    });
    const { state, setState } = harness();
    await requestsActions.loadRequestsAdmin(
      {
        from: FROM,
        to: TO,
        cursor: "c1",
        outcome: "error",
        route: "/api/checkout",
        minDurationMs: 10,
        maxDurationMs: 5000,
        traceId: TRACE,
        sessionId: "11111111-1111-4111-8111-111111111111",
      },
      setState,
    );
    expect(hoisted.fetchRequests).toHaveBeenCalledWith(
      {
        from: FROM,
        to: TO,
        outcome: "error",
        route: "/api/checkout",
        minDurationMs: 10,
        maxDurationMs: 5000,
        traceId: TRACE,
        sessionId: "11111111-1111-4111-8111-111111111111",
      },
      { cursor: "c1" },
    );
    expect(state[STATE.items]).toEqual([SUMMARY]);
    expect(state[STATE.nextCursor]).toBe("n2");
    expect(state[STATE.previousCursor]).toBe("p1");
    expect(state[STATE.loading]).toBe(false);
    expect(state[STATE.error]).toBeNull();
  });

  it("keeps the latest page when an earlier request resolves late and reports failures", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    hoisted.fetchRequests.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { state, setState } = harness();
    const oldRun = requestsActions.loadRequestsAdmin(
      { from: FROM, to: TO, route: "/old" },
      setState,
    );
    const newRun = requestsActions.loadRequestsAdmin(
      { from: FROM, to: TO, route: "/new" },
      setState,
    );
    second.resolve({ items: [SUMMARY], nextCursor: null, previousCursor: null });
    await newRun;
    first.resolve({ items: [], nextCursor: "stale", previousCursor: null });
    await oldRun;
    expect(state[STATE.items]).toEqual([SUMMARY]);
    expect(state[STATE.nextCursor]).toBeNull();

    hoisted.fetchRequests.mockRejectedValueOnce(new Error("down"));
    await requestsActions.loadRequestsAdmin({ from: FROM, to: TO }, setState);
    expect(state[STATE.error]).toBe(REQUEST_ERROR_CODES.list);
  });

  it("loads a trace detail, maps missing to not-found, and clears on deselect", async () => {
    const detail = { summary: SUMMARY, spans: [], truncated: false, spanCount: 2 };
    hoisted.fetchRequestTrace.mockResolvedValueOnce(detail);
    const { state, setState } = harness();
    await requestsActions.loadRequestTrace({ traceId: TRACE, from: FROM, to: TO }, setState);
    expect(hoisted.fetchRequestTrace).toHaveBeenCalledWith(TRACE, { from: FROM, to: TO });
    expect(state[STATE.detail]).toEqual(detail);
    expect(state[STATE.selectedTraceId]).toBe(TRACE);

    hoisted.fetchRequestTrace.mockResolvedValueOnce(null);
    await requestsActions.loadRequestTrace({ traceId: TRACE }, setState);
    expect(state[STATE.detailError]).toBe(REQUEST_ERROR_CODES.notFound);

    hoisted.fetchRequestTrace.mockRejectedValueOnce(new Error("down"));
    await requestsActions.loadRequestTrace({ traceId: TRACE }, setState);
    expect(state[STATE.detailError]).toBe(REQUEST_ERROR_CODES.detail);

    await requestsActions.loadRequestTrace({}, setState);
    expect(state[STATE.selectedTraceId]).toBeNull();
    expect(state[STATE.detail]).toBeNull();
  });
});
