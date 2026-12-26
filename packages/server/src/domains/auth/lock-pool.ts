import type { Database } from "../../drizzle";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { recordAuthLockPoolSize } from "../../kernel/runtime/metrics";

/**
 * Size of the dedicated Postgres pool that holds org lifecycle lock transactions (L100 residual 5).
 *
 * The pool exists so a transaction that holds a connection across a ZITADEL round-trip cannot starve ordinary reads.
 * The default of 2 is the accepted operational bound; an operator may raise it for more cross-org concurrency, but
 * below 2 a single org lock plus any same-replica work would starve the pool, so smaller values are refused.
 */
export const DEFAULT_AUTH_LOCK_POOL_SIZE = 2;
export const MIN_AUTH_LOCK_POOL_SIZE = 2;

/**
 * Reads `AUTH_LOCK_POOL_SIZE` with fail-closed validation: unset or empty uses the default; anything other than a
 * whole number at least 2 throws at boot instead of silently running with a wrong pool.
 */
export function resolveAuthLockPoolSize(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AUTH_LOCK_POOL_SIZE;
  if (raw === undefined || raw.trim() === "") return DEFAULT_AUTH_LOCK_POOL_SIZE;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new ServiceUnavailableError(
      `AUTH_LOCK_POOL_SIZE must be an integer >= ${MIN_AUTH_LOCK_POOL_SIZE} (got "${raw}")`,
      { setting: "AUTH_LOCK_POOL_SIZE" },
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < MIN_AUTH_LOCK_POOL_SIZE) {
    throw new ServiceUnavailableError(
      `AUTH_LOCK_POOL_SIZE must be an integer >= ${MIN_AUTH_LOCK_POOL_SIZE} (got "${raw}")`,
      { setting: "AUTH_LOCK_POOL_SIZE" },
    );
  }
  return parsed;
}

/** Boot-time read: resolves, records the gauge, and logs the chosen size so a deployment shows what it runs with. */
export function authLockPoolSizeFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const size = resolveAuthLockPoolSize(env);
  recordAuthLockPoolSize(size);
  console.info(`[auth] dedicated org-lock pool size ${size}`);
  return size;
}

/**
 * Builds the auth lock pool from env. The creator is injected so tests exercise the exact wiring without a database
 * and the composition root still owns the pool implementation (`createDatabase`).
 */
export function createAuthLockDatabase(
  databaseUrl: string,
  create: (url: string, maxConnections: number) => Database,
  env: NodeJS.ProcessEnv = process.env,
): Database {
  return create(databaseUrl, authLockPoolSizeFromEnv(env));
}
