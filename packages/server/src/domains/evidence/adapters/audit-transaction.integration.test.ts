import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEvidencePostgresService } from "./postgres";

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;
const orgId = `audit-tx-${Date.now()}`;

suite("evidence auditInTransaction (database)", () => {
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

  it("rolls the audit row back with the caller's transaction", async () => {
    await expect(
      db.transaction(async (tx: never) => {
        await service.auditInTransaction?.(tx, {
          orgId,
          action: "test.audit.rollback",
          actorType: "user",
          actorId: "user-1",
          subjectType: "tenant",
          subjectId: orgId,
          idempotencyKey: "rollback-1",
        });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");

    const [row] = await client`select count(*)::int as n from evidence_audit_events where org_id = ${orgId}`;
    expect(row.n).toBe(0);
  });

  it("commits the audit row with the caller's transaction", async () => {
    await db.transaction(async (tx: never) => {
      await service.auditInTransaction?.(tx, {
        orgId,
        action: "test.audit.commit",
        actorType: "user",
        actorId: "user-1",
        subjectType: "tenant",
        subjectId: orgId,
        idempotencyKey: "commit-1",
      });
    });

    const [row] = await client`select count(*)::int as n from evidence_audit_events where org_id = ${orgId}`;
    expect(row.n).toBe(1);
  });
});
