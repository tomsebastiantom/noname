import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEvidencePostgresService } from "./postgres";

/**
 * D-021 residual 2: audit reads must order by occurrence time, not by when the row happened to be written.
 *
 * Insert the newer event first so its `recordedAt` is older than the second insert. The parent query sorted by
 * `recordedAt` and returned the older event first; the fixed read sorts by `occurredAt` and returns the newer one.
 * DB-gated like the other evidence integration tests; run through `pnpm test:db`.
 */
const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;
const orgId = `audit-order-${Date.now()}`;

suite("evidence audit occurrence ordering (database)", () => {
  const client = postgres(url ?? "postgres://unused", { max: 1 });
  const db = drizzle(client) as never;
  const service = createEvidencePostgresService(db);

  beforeAll(async () => {
    await client`delete from evidence_audit_events where org_id = ${orgId}`;
  });

  afterAll(async () => {
    await client`delete from evidence_audit_events where org_id = ${orgId}`;
    await client.end({ timeout: 2 });
  });

  it("returns the later occurrence first even when it was recorded first", async () => {
    const older = new Date("2026-12-25T10:00:00.000Z");
    const newer = new Date("2026-12-25T10:05:00.000Z");
    const base = {
      orgId,
      action: "auth.user.deactivated",
      actorType: "user" as const,
      actorId: "admin-1",
      subjectType: "user",
      subjectId: "target-1",
    };

    await service.audit({ ...base, occurredAt: newer, idempotencyKey: "newer" });
    await service.audit({ ...base, occurredAt: older, idempotencyKey: "older" });

    const rows = await service.listAudit(orgId, "user", "target-1");
    expect(rows.map((row) => row.idempotencyKey)).toEqual(["newer", "older"]);

    // Time ranges follow the same event-time semantics as the ordering.
    const recent = await service.listAuditAcross({
      orgId,
      from: new Date("2026-12-25T10:02:00.000Z"),
    });
    expect(recent.map((row) => row.idempotencyKey)).toEqual(["newer"]);
  });
});
