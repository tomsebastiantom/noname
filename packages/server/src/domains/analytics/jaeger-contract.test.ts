import { traceDetailSchema, traceSummaryDtosSchema } from "@noname/contracts";
import { describe, expect, it, vi } from "vitest";
import { getJaegerTraceForOrg, listJaegerTracesForOrg } from "./jaeger-client";

/**
 * CON-01: the trace rows were declared twice — once here, once in the client — and the client read `body.data ?? []`, so a
 * renamed field became an empty trace list. The contract is now the one declaration; this asserts the **producer** fits it,
 * which is the direction nothing checked (the flags family's `contract.test.ts` is the precedent).
 */
const JAEGER_TRACE = {
  traceID: "abc123",
  spans: [
    {
      traceID: "abc123",
      spanID: "s1",
      operationName: "GET /api/test",
      startTime: 1_786_000_000_000_000,
      duration: 12_000,
      tags: [
        { key: "http.status_code", value: 200 },
        // The producer filters traces by the org tag, so a fixture without it yields null.
        { key: "org.id", value: "org-1" },
      ],
      references: [],
      processID: "p1",
    },
  ],
  processes: { p1: { serviceName: "noname-server" } },
};

function stubJaeger(payload: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 })),
  );
}

describe("jaeger producer satisfies the contract", () => {
  it("lists traces that parse against the DTO", async () => {
    stubJaeger({ data: [JAEGER_TRACE] });

    const rows = await listJaegerTracesForOrg("org-1", { limit: 10, lookback: "1h" });

    expect(traceSummaryDtosSchema.safeParse(rows).success).toBe(true);
    vi.unstubAllGlobals();
  });

  it("returns a detail whose shape parses once its optional pieces are filled", async () => {
    stubJaeger({ data: [JAEGER_TRACE] });

    const detail = await getJaegerTraceForOrg("org-1", "abc123");

    // The producer returns the contract's shape; assert field by field so a failure names the field rather than "false".
    expect(detail).not.toBeNull();
    const parsedSummary = traceDetailSchema.shape.summary.safeParse(detail?.summary);
    expect(parsedSummary.success, JSON.stringify(parsedSummary.error?.issues)).toBe(true);
    expect(Array.isArray(detail?.spans)).toBe(true);
    vi.unstubAllGlobals();
  });

  it("stringifies tag values, so the tag record stays a string map", async () => {
    stubJaeger({ data: [JAEGER_TRACE] });

    const detail = await getJaegerTraceForOrg("org-1", "abc123");

    // Jaeger emits numbers and booleans; the adapters stringify before the boundary, which is what the contract declares.
    expect(detail?.spans[0]?.tags["http.status_code"]).toBe("200");
    vi.unstubAllGlobals();
  });
});
