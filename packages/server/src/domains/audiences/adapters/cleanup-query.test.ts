import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it } from "vitest";
import { EXPIRED_DECISION_CLEANUP_BATCH, expiredDecisionCleanupQuery } from "./postgres";

// Query building needs no connection: the client throws if anything tries to execute.
function offlineDb() {
  // pg-proxy builds SQL without a connection; any execution attempt fails loudly.
  return drizzle((async () => {
    throw new Error("the cleanup query must not run during this test");
  }) as never);
}

describe("expiredDecisionCleanupQuery", () => {
  it("bounds the delete with a LIMIT so a read path cannot sweep the table", () => {
    const { sql, params } = expiredDecisionCleanupQuery(
      offlineDb(),
      new Date("2026-11-29T00:00:00Z"),
    ).toSQL();

    expect(sql).toMatch(/delete from "audience_experience_decisions"/i);
    expect(sql).toMatch(/in \(select/i);
    expect(sql).toMatch(/limit \$\d+/i);
    expect(params).toContain(EXPIRED_DECISION_CLEANUP_BATCH);
  });

  it("deletes only rows that expired at or before the given instant", () => {
    const at = new Date("2026-11-29T00:00:00Z");
    const { sql, params } = expiredDecisionCleanupQuery(offlineDb(), at).toSQL();

    expect(sql).toMatch(/"expires_at" <= \$\d+/i);
    expect(params).toContain(at.toISOString());
  });
});
