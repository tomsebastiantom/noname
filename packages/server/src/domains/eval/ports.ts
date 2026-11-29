/**
 * Port for the eval sweep's result cache.
 *
 * The domain owns the type; the Redis implementation lives in `adapters/redis-results.ts`, so a
 * domain module never imports ioredis (audit F5 + the DDD layering rule).
 */
export type EvalResultStore = {
  get(key: string): Promise<unknown | null>;
  put(key: string, value: unknown): Promise<void>;
};

/** Identity shape the eval routes read: role key -> permissions that role grants. */
export type EvalRoleContext = {
  /** role key -> permissions that role grants. A map, not a union: audience coverage must be per role. */
  roles: Record<string, string[]>;
};
