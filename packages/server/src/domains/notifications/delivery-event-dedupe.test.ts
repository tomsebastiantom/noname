import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * SRV-CM-04, the dedupe half: `insertDeliveryEvent` selected by `provider_event_id` and then inserted. Two concurrent
 * retries of the same provider event both missed the SELECT, and the loser hit the unique index — a 500 to the provider,
 * which then retries again.
 *
 * There is no database in this environment (the integration tests are skipped), so this pins the statement that makes the
 * race a no-op rather than the race itself: the unique index must be the arbiter, and the write must not depend on having
 * read first.
 */
const SOURCE = readFileSync(
  "packages/server/src/domains/notifications/adapters/postgres.ts",
  "utf8",
);

function insertDeliveryEventBody(): string {
  const start = SOURCE.indexOf("async insertDeliveryEvent(input)");
  expect(start).toBeGreaterThan(-1);
  const end = SOURCE.indexOf("async listDeliveryEventsForDeliveries", start);
  expect(end).toBeGreaterThan(start);
  return SOURCE.slice(start, end);
}

describe("delivery event dedupe", () => {
  it("lets the unique index decide the conflict", () => {
    expect(insertDeliveryEventBody()).toContain("onConflictDoNothing");
  });

  it("reports the conflict as a duplicate, not an error", () => {
    const body = insertDeliveryEventBody();
    // The insert returns no row on conflict; that path must fetch the winner and answer `duplicate: true`.
    expect(body).toMatch(/duplicate:\s*true/);
    expect(body).toMatch(/Failed to insert comms delivery event/);
  });

  it("does not decide duplicates by reading first", () => {
    const body = insertDeliveryEventBody();
    // A pre-SELECT is allowed only to report the existing row after the conflict, so it must appear after the insert.
    const insertAt = body.indexOf(".insert(");
    const firstSelectAt = body.indexOf(".select(");
    expect(insertAt).toBeGreaterThan(-1);
    if (firstSelectAt > -1) expect(firstSelectAt).toBeGreaterThan(insertAt);
  });
});
