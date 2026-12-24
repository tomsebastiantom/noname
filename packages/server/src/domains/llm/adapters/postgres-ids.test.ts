import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { LLM_ERROR_HTTP_STATUS, LlmError } from "../errors";
import { isUuidText } from "../ids";
import { createMemoryLlmStorage, usageRow } from "../testing/fixtures";
import { assertLlmUsageCursorPosition, usageCursorLiteral } from "../usage";
import { assertUsageUuidFilters } from "./postgres";

/**
 * Postgres boundary guards for LLM ids + the usage cursor literal (review round 2 findings 2 + 7).
 *
 * No live Postgres run happens in this lane (brief: no DB), so this file pins the pure guards and
 * the exact SQL shape the adapter uses — mirroring the `schedules`/`documents` cursor precedent
 * (`AT TIME ZONE 'UTC'` + `...US"Z"` + `::timestamptz`) — and the memory store emits the same
 * microsecond UTC literal. Residual: the DB-backed adapter path is exercised by the coordinator's
 * DB run / live walk, not here; no query is executed against a real Postgres in this lane.
 */

const ADAPTER_SOURCE = readFileSync(resolve(__dirname, "postgres.ts"), "utf8");

function methodSource(name: string, nextName: string): string {
  const start = ADAPTER_SOURCE.indexOf(`async ${name}(`);
  const end = ADAPTER_SOURCE.indexOf(`async ${nextName}(`, start);
  expect(start, `${name} exists in the adapter`).toBeGreaterThanOrEqual(0);
  expect(end, `${nextName} follows ${name}`).toBeGreaterThan(start);
  return ADAPTER_SOURCE.slice(start, end);
}

describe("usage cursor SQL shape (schedules/documents precedent)", () => {
  it("projects the cursor as a UTC microsecond literal and compares it as timestamptz", () => {
    const block = methodSource("listUsagePage", "sumUsage");
    // UTC microsecond literal: session time zone must not change the encoded position.
    expect(block).toContain("AT TIME ZONE 'UTC'");
    expect(block).toContain(`'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`);
    // The keyset predicate parses the literal back as timestamptz (not the session-TZ `timestamp`).
    expect(block).toContain("::timestamptz");
    expect(block).not.toContain("::timestamp,");
    expect(block).toContain("desc(llmUsage.createdAt), desc(llmUsage.id)");
    expect(block).toContain("limit(page.limit + 1)");
  });

  it("guards uuid-column lookups before SQL", () => {
    expect(methodSource("getProvider", "insertProvider")).toContain(
      "if (!isUuidText(id)) return null;",
    );
    expect(methodSource("getCredential", "insertCredential")).toContain(
      "if (!isUuidText(id)) return null;",
    );
    expect(methodSource("listUsagePage", "sumUsage")).toContain("usageConditions(filter)");
    // Every usage read goes through `usageConditions`, which validates UUID filters first.
    const usageConditions = ADAPTER_SOURCE.slice(
      ADAPTER_SOURCE.indexOf("function usageConditions("),
      ADAPTER_SOURCE.indexOf("export function assertUsageUuidFilters("),
    );
    expect(usageConditions).toContain("assertUsageUuidFilters(filter)");
  });
});

describe("isUuidText", () => {
  it("accepts canonical UUIDs and rejects arbitrary text", () => {
    for (const value of [
      "11111111-1111-4111-8111-111111111111",
      "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE",
      "00000000-0000-0000-0000-000000000000",
    ]) {
      expect(isUuidText(value), value).toBe(true);
    }
    for (const value of [
      "nope",
      "cred-1",
      "prov-platform",
      "cred-plat-SECRET",
      "",
      "11111111-1111-4111-8111-11111111111", // one char short
      "11111111-1111-4111-8111-1111111111111", // one char long
      "11111111111141118111111111111111", // no hyphens
      "zzzzzzzz-1111-4111-8111-111111111111", // non-hex
      " 11111111-1111-4111-8111-111111111111 ", // whitespace-padded
    ]) {
      expect(isUuidText(value), JSON.stringify(value)).toBe(false);
    }
  });
});

describe("assertUsageUuidFilters (adapter boundary)", () => {
  it("passes omitted or UUID-shaped filters", () => {
    expect(() => assertUsageUuidFilters({})).not.toThrow();
    expect(() =>
      assertUsageUuidFilters({
        credentialId: "11111111-1111-4111-8111-111111111111",
        providerId: "22222222-2222-4222-8222-222222222222",
      }),
    ).not.toThrow();
  });

  it("throws a typed 400 LLM_INVALID_SELECTION for a non-UUID credentialId/providerId filter", () => {
    for (const [filter, field] of [
      [{ credentialId: "cred-1" }, "credentialId"],
      [{ providerId: "prov-platform" }, "providerId"],
      [{ credentialId: "11111111-1111-4111-8111-111111111111", providerId: "nope" }, "providerId"],
    ] as const) {
      let thrown: unknown;
      try {
        assertUsageUuidFilters(filter);
      } catch (cause) {
        thrown = cause;
      }
      expect(thrown, JSON.stringify(filter)).toBeInstanceOf(LlmError);
      const error = thrown as LlmError;
      expect(error.code).toBe("LLM_INVALID_SELECTION");
      expect(error.httpStatus).toBe(LLM_ERROR_HTTP_STATUS.LLM_INVALID_SELECTION);
      expect(error.httpStatus).toBe(400);
      expect(error.details).toEqual({ field });
      // The rejected value is never echoed in the message.
      expect(error.message).not.toContain(filter.credentialId ?? "prov-platform");
    }
  });
});

describe("usage cursor literal (UTC microseconds, shared by memory store)", () => {
  it("pads a Date to the Postgres microsecond UTC literal", () => {
    expect(usageCursorLiteral(new Date("2026-12-12T00:00:00.000Z"))).toBe(
      "2026-12-12T00:00:00.000000Z",
    );
    expect(usageCursorLiteral(new Date("2026-12-12T05:06:07.123Z"))).toBe(
      "2026-12-12T05:06:07.123000Z",
    );
    const literal = usageCursorLiteral(new Date("2026-12-12T05:06:07.123Z"));
    expect(literal).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    expect(assertLlmUsageCursorPosition([literal, "usage-1"])).toEqual([literal, "usage-1"]);
  });

  it("memory store emits the same microsecond UTC literal and round-trips it as a position", async () => {
    const at = new Date("2026-12-12T05:06:07.123Z");
    const storage = createMemoryLlmStorage({
      usage: [
        usageRow({ id: "usage-a", orgId: "org-1", model: "gpt-a", createdAt: at }),
        usageRow({
          id: "usage-b",
          orgId: "org-1",
          model: "gpt-a",
          createdAt: new Date("2026-12-11T00:00:00.000Z"),
        }),
      ],
    });
    const first = await storage.listUsagePage({ orgId: "org-1" }, { limit: 1, after: null });
    expect(first).toHaveLength(2); // limit + 1
    expect(first[0]?.cursorCreatedAt).toBe("2026-12-12T05:06:07.123000Z");
    expect(first[0]?.cursorCreatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    const second = await storage.listUsagePage(
      { orgId: "org-1" },
      { limit: 1, after: { at: first[0]!.cursorCreatedAt, id: first[0]!.id } },
    );
    expect(second.map((row) => row.id)).toEqual(["usage-b"]);
  });
});
