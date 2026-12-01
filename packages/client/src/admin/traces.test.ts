import { traceDetailSchema, traceSummaryDtosSchema } from "@noname/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchTraceDetail, fetchTraces } from "./traces";

/**
 * CON-01: the trace rows were declared twice (server and client) and read as `body.data ?? []`, so a renamed field became an
 * empty trace list with no error. The boundary now parses against the contract.
 */
function respondWith(body: unknown, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

const ROW = {
  traceId: "abc123",
  rootOperation: "GET /api/test",
  durationMs: 12,
  startTime: "2026-11-30T10:00:00.000Z",
  spanCount: 2,
  hasError: false,
};

beforeEach(() => {
  // `apiHeaders()` reads the browser session; give the node test environment one, like the sibling api-parsed test.
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("trace queries parse the contract", () => {
  it("returns parsed rows", async () => {
    respondWith({ data: [ROW] });

    await expect(fetchTraces()).resolves.toEqual([ROW]);
  });

  it("fails with a field path when a row drifts", async () => {
    // The old read returned `[]` here, which is indistinguishable from "no traces".
    respondWith({ data: [{ ...ROW, spanCount: "two" }] });

    await expect(fetchTraces()).rejects.toThrow(/spanCount/);
  });

  it("fails when the envelope is missing", async () => {
    respondWith([ROW]);

    await expect(fetchTraces()).rejects.toThrow(/envelope/i);
  });

  it("treats a 404 trace as absent, not as drift", async () => {
    respondWith({ error: "Trace not found", code: "NOT_FOUND" }, 404);

    await expect(fetchTraceDetail("missing")).resolves.toBeNull();
  });

  it("parses a trace detail", async () => {
    const detail = {
      summary: ROW,
      spans: [
        {
          spanId: "s1",
          operationName: "GET /api/test",
          durationMs: 12,
          startTime: ROW.startTime,
          depth: 0,
          serviceName: "noname-server",
          tags: { "http.status_code": "200" },
        },
      ],
    };
    respondWith({ data: detail });

    await expect(fetchTraceDetail("abc123")).resolves.toEqual(detail);
  });
});

describe("the contract is the single declaration", () => {
  it("rejects a row missing a field", () => {
    const { spanCount: _dropped, ...withoutSpanCount } = ROW;

    expect(traceSummaryDtosSchema.safeParse([withoutSpanCount]).success).toBe(false);
    expect(traceDetailSchema.safeParse({ summary: ROW }).success).toBe(false);
  });
});
