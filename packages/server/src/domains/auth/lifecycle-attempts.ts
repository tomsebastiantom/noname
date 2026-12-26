/**
 * Durable intent for admin lifecycle writes (D-021 residual 1).
 *
 * This port is deliberately not an audit sink. It records the *attempt* to change an IdP user, so a provider write
 * that succeeds before a failing evidence append is not lost and a retry can finalize the same attempt. The evidence
 * service remains the authoritative audit chain; an attempt clears its payload once that chain accepts the row.
 */
export type LifecycleAttemptStatus = "pending" | "provider_applied" | "finalized" | "failed";

export interface LifecycleAttempt {
  id: string;
  orgId: string;
  action: string;
  targetUserId: string;
  targetRole: string | null;
  actorId: string;
  idempotencyKey: string;
  status: LifecycleAttemptStatus;
  occurredAt: Date;
  /** The audit payload while the attempt is open; null after finalization. */
  metadata: Record<string, unknown> | null;
  failureReason: string | null;
  providerAppliedAt: Date | null;
  finalizedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BeginLifecycleAttemptInput {
  orgId: string;
  action: string;
  targetUserId: string;
  /** Target role at attempt start; null for a first grant or a self-service write. */
  targetRole?: string | null;
  actorId: string;
  /** Captured inside the org lock, immediately before the provider write. */
  occurredAt: Date;
  metadata: Record<string, unknown>;
}

export interface LifecycleAttemptStore {
  /** Open attempts for one target, oldest first. A retry uses this to finish instead of tripping the state guard. */
  findOpenForTarget(orgId: string, targetUserId: string): Promise<LifecycleAttempt[]>;
  begin(input: BeginLifecycleAttemptInput): Promise<LifecycleAttempt>;
  markProviderApplied(id: string, metadata: Record<string, unknown>): Promise<LifecycleAttempt>;
  markProviderFailed(id: string, reason: string): Promise<void>;
  markFinalized(id: string): Promise<void>;
  /**
   * Retention: count terminal attempts (`finalized`/`failed`) whose terminal transition is older than the cutoff,
   * bounded. A dry run reports the same number an apply would remove without deleting anything.
   */
  countTerminalBefore(cutoff: Date, limit: number): Promise<number>;
  /**
   * Retention: delete terminal attempts older than the cutoff, oldest terminal transition first, at most `limit`.
   * Open attempts (`pending`/`provider_applied`) are work in flight and are never selectable.
   */
  deleteTerminalBefore(cutoff: Date, limit: number): Promise<number>;
}
