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
const ORG_RETENTION = `e2e-l104-attempt-retention-${randomUUID()}`;
const TARGET_RETENTION = `user-retention-${randomUUID()}`;

describe.skipIf(!databaseUrl)("lifecycle attempts against a real database", () => {
  let db: Database;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string, 1);
  });

  afterAll(async () => {
    await db.delete(authLifecycleAttempts).where(eq(authLifecycleAttempts.orgId, ORG));
    await db.delete(authLifecycleAttempts).where(eq(authLifecycleAttempts.orgId, ORG_RETENTION));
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

  it("retention deletes only terminal attempts past the cutoff, oldest first and bounded, keeping open work", async () => {
    const store = createPostgresLifecycleAttemptStore(db);
    const cutoff = new Date("2026-11-01T00:00:00.000Z");
    const inserted = async (
      action: string,
      status: "pending" | "provider_applied" | "finalized" | "failed",
      updatedAt: string,
    ): Promise<string> => {
      const [row] = await db
        .insert(authLifecycleAttempts)
        .values({
          orgId: ORG_RETENTION,
          action,
          targetUserId: TARGET_RETENTION,
          actorId: "admin-1",
          idempotencyKey: `auth.lifecycle:${randomUUID()}`,
          status,
          occurredAt: new Date(updatedAt),
          updatedAt: new Date(updatedAt),
        })
        .returning({ id: authLifecycleAttempts.id });
      if (!row) throw new Error("failed to insert retention fixture");
      return row.id;
    };

    const oldFinalizedA = await inserted(
      "ret-old-finalized-a",
      "finalized",
      "2026-09-01T00:00:00.000Z",
    );
    const oldFailed = await inserted("ret-old-failed", "failed", "2026-10-01T00:00:00.000Z");
    const oldFinalizedB = await inserted(
      "ret-old-finalized-b",
      "finalized",
      "2026-10-15T00:00:00.000Z",
    );
    const pendingOld = await inserted("ret-pending-old", "pending", "2026-09-01T00:00:00.000Z");
    const appliedOld = await inserted(
      "ret-applied-old",
      "provider_applied",
      "2026-09-01T00:00:00.000Z",
    );
    const recentFinalized = await inserted(
      "ret-recent-finalized",
      "finalized",
      "2026-11-15T00:00:00.000Z",
    );
    const atCutoff = await inserted("ret-at-cutoff", "finalized", cutoff.toISOString());

    // Dry-run count is bounded by the same limit an apply would use.
    await expect(store.countTerminalBefore(cutoff, 2)).resolves.toBe(2);
    await expect(store.deleteTerminalBefore(cutoff, 2)).resolves.toBe(2);

    const remaining = await db
      .select({ id: authLifecycleAttempts.id })
      .from(authLifecycleAttempts)
      .where(eq(authLifecycleAttempts.orgId, ORG_RETENTION));
    const ids = remaining.map((row) => row.id);
    expect(ids).not.toContain(oldFinalizedA);
    expect(ids).not.toContain(oldFailed);
    // Bounded: the third eligible row waits for the next tick.
    expect(ids).toContain(oldFinalizedB);
    // Open attempts are work in flight; old age never makes them eligible.
    expect(ids).toContain(pendingOld);
    expect(ids).toContain(appliedOld);
    // Recent terminal rows and a row exactly at the cutoff are kept (strictly older than).
    expect(ids).toContain(recentFinalized);
    expect(ids).toContain(atCutoff);

    // The remaining eligible row is deleted on the next pass, with the open rows still preserved.
    await expect(store.deleteTerminalBefore(cutoff, 2)).resolves.toBe(1);
  });
});
