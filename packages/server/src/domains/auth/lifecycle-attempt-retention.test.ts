import { describe, expect, it, vi } from "vitest";
import { SCHEDULE_DEFINITIONS } from "../schedules/definitions";
import {
  createLifecycleAttemptRetentionHandler,
  DEFAULT_LIFECYCLE_ATTEMPT_RETENTION_DAYS,
  LIFECYCLE_ATTEMPT_SWEEP_LIMIT,
  type LifecycleAttemptRetentionStore,
  lifecycleAttemptRetentionDays,
} from "./lifecycle-attempt-retention";
import { createMemoryLifecycleAttemptStore } from "./testing/lifecycle-attempts.test-helper";

const NOW = new Date("2026-12-26T12:00:00.000Z");
const DAY_MS = 86_400_000;

function fakeStore() {
  const countTerminalBefore = vi.fn(async () => 3);
  const deleteTerminalBefore = vi.fn(async () => 2);
  const store: LifecycleAttemptRetentionStore = { countTerminalBefore, deleteTerminalBefore };
  return { store, countTerminalBefore, deleteTerminalBefore };
}

describe("lifecycle attempt retention window", () => {
  it("defaults to 90 days and reads a sane env override", () => {
    expect(DEFAULT_LIFECYCLE_ATTEMPT_RETENTION_DAYS).toBe(90);
    expect(lifecycleAttemptRetentionDays({})).toBe(90);
    expect(lifecycleAttemptRetentionDays({ AUTH_LIFECYCLE_ATTEMPT_RETENTION_DAYS: "1" })).toBe(1);
    expect(lifecycleAttemptRetentionDays({ AUTH_LIFECYCLE_ATTEMPT_RETENTION_DAYS: "30" })).toBe(30);
    expect(lifecycleAttemptRetentionDays({ AUTH_LIFECYCLE_ATTEMPT_RETENTION_DAYS: " 30 " })).toBe(
      30,
    );
  });

  it("falls back to the default on a fractional, zero, negative, huge or non-numeric window", () => {
    for (const raw of ["ninety", "0", "-5", "   ", "0.5", "30.9", "1e2", "9007199254740993"]) {
      expect(lifecycleAttemptRetentionDays({ AUTH_LIFECYCLE_ATTEMPT_RETENTION_DAYS: raw })).toBe(
        DEFAULT_LIFECYCLE_ATTEMPT_RETENTION_DAYS,
      );
    }
  });
});

describe("auth-lifecycle-attempts-retention schedule handler", () => {
  it("is a dry-run default schedule, so deploying it deletes nothing", () => {
    const definition = SCHEDULE_DEFINITIONS.find(
      (item) => item.name === "auth-lifecycle-attempts-retention",
    );
    expect(definition).toBeDefined();
    expect(definition).toMatchObject({
      defaultPattern: "40 4 * * *",
      dryRunDefault: true,
    });
    expect(definition?.description).toMatch(/open attempts/i);
    expect(definition?.description).toMatch(/dry-run/i);
  });

  it("dry-run counts what apply would delete without deleting", async () => {
    const { store, countTerminalBefore, deleteTerminalBefore } = fakeStore();
    const handler = createLifecycleAttemptRetentionHandler({
      store,
      readEnv: () => ({ AUTH_LIFECYCLE_ATTEMPT_RETENTION_DAYS: "30" }),
      now: () => NOW,
    });

    await expect(handler({ dryRun: true })).resolves.toEqual({ items: 3, dryRun: true });
    expect(countTerminalBefore).toHaveBeenCalledWith(
      new Date(NOW.getTime() - 30 * DAY_MS),
      LIFECYCLE_ATTEMPT_SWEEP_LIMIT,
    );
    expect(deleteTerminalBefore).not.toHaveBeenCalled();
  });

  it("uses the 90-day fallback when the env window is fractional or otherwise invalid", async () => {
    for (const raw of ["0.5", "30.9", "0", "-5", "9007199254740993", "ninety"]) {
      const { store, countTerminalBefore, deleteTerminalBefore } = fakeStore();
      const handler = createLifecycleAttemptRetentionHandler({
        store,
        readEnv: () => ({ AUTH_LIFECYCLE_ATTEMPT_RETENTION_DAYS: raw }),
        now: () => NOW,
      });

      await expect(handler({ dryRun: true })).resolves.toEqual({ items: 3, dryRun: true });
      expect(countTerminalBefore).toHaveBeenCalledWith(
        new Date(NOW.getTime() - DEFAULT_LIFECYCLE_ATTEMPT_RETENTION_DAYS * DAY_MS),
        LIFECYCLE_ATTEMPT_SWEEP_LIMIT,
      );
      expect(deleteTerminalBefore).not.toHaveBeenCalled();
    }
  });

  it("apply deletes with the same bounded cutoff and reports the deleted count", async () => {
    const { store, countTerminalBefore, deleteTerminalBefore } = fakeStore();
    const handler = createLifecycleAttemptRetentionHandler({
      store,
      readEnv: () => ({ AUTH_LIFECYCLE_ATTEMPT_RETENTION_DAYS: "30" }),
      now: () => NOW,
      limit: 2,
    });

    await expect(handler({ dryRun: false })).resolves.toEqual({ items: 2, dryRun: false });
    expect(deleteTerminalBefore).toHaveBeenCalledWith(new Date(NOW.getTime() - 30 * DAY_MS), 2);
    expect(countTerminalBefore).not.toHaveBeenCalled();
  });
});

describe("terminal-only, cutoff and bound on the attempt store", () => {
  it("deletes only terminal rows older than the cutoff, oldest first, bounded; open attempts stay", async () => {
    const store = createMemoryLifecycleAttemptStore();
    const at = (iso: string) => new Date(iso);
    const seed = async (
      action: string,
      status: "pending" | "provider_applied" | "finalized" | "failed",
      updatedAt: Date,
    ) => {
      const attempt = await store.begin({
        orgId: "org-1",
        action,
        targetUserId: "user-1",
        actorId: "admin-1",
        occurredAt: updatedAt,
        metadata: {},
      });
      const row = store.attempts.find((entry) => entry.id === attempt.id);
      if (!row) throw new Error("seeded attempt missing");
      row.status = status;
      row.updatedAt = updatedAt;
      row.createdAt = updatedAt;
      return attempt.id;
    };
    const cutoff = at("2026-11-01T00:00:00.000Z");
    const oldFinalizedA = await seed(
      "old-finalized-a",
      "finalized",
      at("2026-09-01T00:00:00.000Z"),
    );
    const oldFailed = await seed("old-failed", "failed", at("2026-10-01T00:00:00.000Z"));
    const oldFinalizedB = await seed(
      "old-finalized-b",
      "finalized",
      at("2026-10-15T00:00:00.000Z"),
    );
    const pendingOld = await seed("pending-old", "pending", at("2026-09-01T00:00:00.000Z"));
    const appliedOld = await seed(
      "applied-old",
      "provider_applied",
      at("2026-09-01T00:00:00.000Z"),
    );
    const recentFinalized = await seed(
      "recent-finalized",
      "finalized",
      at("2026-11-15T00:00:00.000Z"),
    );
    const atCutoff = await seed("at-cutoff", "finalized", cutoff);

    await expect(store.countTerminalBefore(cutoff, 2)).resolves.toBe(2);
    await expect(store.deleteTerminalBefore(cutoff, 2)).resolves.toBe(2);

    const remaining = store.attempts.map((entry) => entry.id);
    expect(remaining).not.toContain(oldFinalizedA);
    expect(remaining).not.toContain(oldFailed);
    // Bounded: the third eligible row waits for the next tick.
    expect(remaining).toContain(oldFinalizedB);
    // Open attempts are never retention candidates, even when old.
    expect(remaining).toContain(pendingOld);
    expect(remaining).toContain(appliedOld);
    // Recent terminal rows and a row exactly at the cutoff are kept.
    expect(remaining).toContain(recentFinalized);
    expect(remaining).toContain(atCutoff);
  });
});
