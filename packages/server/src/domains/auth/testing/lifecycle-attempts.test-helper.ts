import { randomUUID } from "node:crypto";
import type {
  BeginLifecycleAttemptInput,
  LifecycleAttempt,
  LifecycleAttemptStore,
} from "../lifecycle-attempts";

/**
 * In-memory lifecycle-attempt store for route tests.
 *
 * The production adapter is a table with the same protocol; this keeps route tests focused on the sequence
 * (begin → provider → applied → audit → finalized) without a database connection.
 */
export function createMemoryLifecycleAttemptStore(): LifecycleAttemptStore & {
  readonly attempts: LifecycleAttempt[];
} {
  const attempts: LifecycleAttempt[] = [];
  const find = (id: string): LifecycleAttempt => {
    const attempt = attempts.find((entry) => entry.id === id);
    if (!attempt) throw new Error(`lifecycle attempt missing: ${id}`);
    return attempt;
  };

  const terminalBefore = (cutoff: Date, limit: number): LifecycleAttempt[] =>
    attempts
      .filter(
        (entry) =>
          (entry.status === "finalized" || entry.status === "failed") &&
          entry.updatedAt.getTime() < cutoff.getTime(),
      )
      .sort(
        (a, b) =>
          a.updatedAt.getTime() - b.updatedAt.getTime() ||
          a.createdAt.getTime() - b.createdAt.getTime() ||
          a.id.localeCompare(b.id),
      )
      .slice(0, limit);

  return {
    attempts,
    async findOpenForTarget(orgId, targetUserId) {
      return attempts
        .filter(
          (entry) =>
            entry.orgId === orgId &&
            entry.targetUserId === targetUserId &&
            (entry.status === "pending" || entry.status === "provider_applied"),
        )
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
        .map((entry) => ({ ...entry }));
    },
    async begin(input: BeginLifecycleAttemptInput) {
      const now = new Date();
      const id = randomUUID();
      const attempt: LifecycleAttempt = {
        id,
        orgId: input.orgId,
        action: input.action,
        targetUserId: input.targetUserId,
        targetRole: input.targetRole ?? null,
        actorId: input.actorId,
        idempotencyKey: `auth.lifecycle:${id}`,
        status: "pending",
        occurredAt: input.occurredAt,
        metadata: input.metadata,
        failureReason: null,
        providerAppliedAt: null,
        finalizedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      attempts.push(attempt);
      return { ...attempt };
    },
    async markProviderApplied(id, metadata) {
      const attempt = find(id);
      const now = new Date();
      attempt.status = "provider_applied";
      attempt.metadata = metadata;
      attempt.providerAppliedAt = now;
      attempt.updatedAt = now;
      return { ...attempt };
    },
    async markProviderFailed(id, reason) {
      const attempt = find(id);
      attempt.status = "failed";
      attempt.failureReason = reason;
      attempt.metadata = null;
      attempt.updatedAt = new Date();
    },
    async markFinalized(id) {
      const attempt = find(id);
      attempt.status = "finalized";
      attempt.metadata = null;
      attempt.finalizedAt = new Date();
      attempt.updatedAt = new Date();
    },
    async countTerminalBefore(cutoff, limit) {
      return terminalBefore(cutoff, limit).length;
    },
    async deleteTerminalBefore(cutoff, limit) {
      const doomed = new Set(terminalBefore(cutoff, limit).map((entry) => entry.id));
      for (let index = attempts.length - 1; index >= 0; index -= 1) {
        if (doomed.has(attempts[index]!.id)) attempts.splice(index, 1);
      }
      return doomed.size;
    },
  };
}
