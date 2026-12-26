import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import { authLifecycleAttempts } from "../schema";
import { createPostgresLifecycleAttemptStore } from "./lifecycle-attempts";

/**
 * D-021 residual 1 on the real table: begin writes the intent before the provider, applied keeps its payload, and
 * finalization clears it while preserving the open-attempt lookup for retries.
 */
const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-l100-attempt-${randomUUID()}`;
const TARGET = `user-${randomUUID()}`;

describe.skipIf(!databaseUrl)("lifecycle attempts against a real database", () => {
  let db: Database;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string, 1);
  });

  afterAll(async () => {
    await db.delete(authLifecycleAttempts).where(eq(authLifecycleAttempts.orgId, ORG));
    await db.$client.end({ timeout: 5 });
  });

  it("keeps an open intent until audit finalization and then clears its payload", async () => {
    const store = createPostgresLifecycleAttemptStore(db);
    const occurredAt = new Date("2026-12-25T12:00:00.000Z");
    const metadata = {
      targetEmail: "target@example.com",
      before: { state: "USER_STATE_ACTIVE", role: "editor" },
      after: { state: "USER_STATE_INACTIVE", role: "editor" },
    };

    const attempt = await store.begin({
      orgId: ORG,
      action: "auth.user.deactivated",
      targetUserId: TARGET,
      targetRole: "editor",
      actorId: "admin-1",
      occurredAt,
      metadata,
    });
    expect(attempt.status).toBe("pending");
    expect(await store.findOpenForTarget(ORG, TARGET)).toMatchObject([
      { id: attempt.id, status: "pending", occurredAt, metadata, targetRole: "editor" },
    ]);

    await store.markProviderApplied(attempt.id, metadata);
    expect(await store.findOpenForTarget(ORG, TARGET)).toMatchObject([
      {
        id: attempt.id,
        status: "provider_applied",
        idempotencyKey: attempt.idempotencyKey,
        metadata,
        targetRole: "editor",
      },
    ]);

    await store.markFinalized(attempt.id);
    expect(await store.findOpenForTarget(ORG, TARGET)).toEqual([]);
    const [row] = await db
      .select()
      .from(authLifecycleAttempts)
      .where(eq(authLifecycleAttempts.id, attempt.id));
    expect(row).toMatchObject({ status: "finalized", metadata: null });
  });
});
