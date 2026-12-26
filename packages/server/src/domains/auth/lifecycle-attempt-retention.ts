import type { LifecycleAttemptStore } from "./lifecycle-attempts";

/**
 * Retention for `auth_lifecycle_attempts` (L100 residual).
 *
 * Terminal rows keep the intent's outcome after the audit chain owns the payload. They are bounded history, not an
 * audit record — the evidence chain is authoritative and never depends on them — so they should not grow forever.
 * Open attempts are different: `pending`/`provider_applied` is work a retry still has to reconcile, and deleting
 * one would lose the durable intent the L100 protocol exists to preserve.
 */
export const DEFAULT_LIFECYCLE_ATTEMPT_RETENTION_DAYS = 90;
export const LIFECYCLE_ATTEMPT_SWEEP_LIMIT = 500;
const DAY_MS = 86_400_000;

/**
 * How long terminal attempts are kept. `AUTH_LIFECYCLE_ATTEMPT_RETENTION_DAYS`, default 90.
 *
 * Only a whole number at least 1 is accepted. A typo, fractional value, zero, negative or unsafe integer falls back
 * to the default rather than becoming "delete everything" or "never delete": flooring `0.5` would have produced a
 * zero-day cutoff and made every terminal row eligible, the same fail-safe shape as `receiptRetentionDays`
 * (SRV-CX-09).
 */
export function lifecycleAttemptRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AUTH_LIFECYCLE_ATTEMPT_RETENTION_DAYS;
  if (raw === undefined || raw.trim() === "") return DEFAULT_LIFECYCLE_ATTEMPT_RETENTION_DAYS;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return DEFAULT_LIFECYCLE_ATTEMPT_RETENTION_DAYS;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return DEFAULT_LIFECYCLE_ATTEMPT_RETENTION_DAYS;
  return parsed;
}

/** The retention slice of the attempt store the scheduled sweep needs; the route helpers keep the full port. */
export type LifecycleAttemptRetentionStore = Pick<
  LifecycleAttemptStore,
  "countTerminalBefore" | "deleteTerminalBefore"
>;

export type LifecycleAttemptRetentionHandler = (context: {
  dryRun: boolean;
}) => Promise<{ items: number; dryRun: boolean }>;

/**
 * Builds the `auth-lifecycle-attempts-retention` schedule handler.
 *
 * Dry run counts the rows an apply would delete (bounded by the same limit) without deleting; that count is what an
 * operator reviews before enabling the schedule. The env window is read per run so an operator can change it without
 * redeploying, and the cutoff is the terminal transition time (`updated_at`), never `occurred_at`.
 */
export function createLifecycleAttemptRetentionHandler(deps: {
  store: LifecycleAttemptRetentionStore;
  readEnv?: () => NodeJS.ProcessEnv;
  now?: () => Date;
  limit?: number;
}): LifecycleAttemptRetentionHandler {
  const readEnv = deps.readEnv ?? (() => process.env);
  const now = deps.now ?? (() => new Date());
  const limit = deps.limit ?? LIFECYCLE_ATTEMPT_SWEEP_LIMIT;

  return async ({ dryRun }) => {
    const days = lifecycleAttemptRetentionDays(readEnv());
    const cutoff = new Date(now().getTime() - days * DAY_MS);
    const items = dryRun
      ? await deps.store.countTerminalBefore(cutoff, limit)
      : await deps.store.deleteTerminalBefore(cutoff, limit);
    return { items, dryRun };
  };
}
