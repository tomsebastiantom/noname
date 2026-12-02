import { evalBaseKey, evalRunKey } from "./cache";
import type { createHttpClient } from "./observers/http";
import { loadRouteHashes } from "./route-hashes";
import type { EvalResult } from "./types";

type EvalClient = ReturnType<typeof createHttpClient>;

/** Everything the CLI and the server job share before a run starts. */
export interface PrepareEvalRunInput {
  client: EvalClient;
  tenantSlug: string;
  orgId: string;
  releaseId: string;
  platformVersion: string;
  browserFleetVersion: string;
  /** From `computeChecksVersion(config)` — supplied by the caller so this module stays free of config wiring. */
  checksVersion: string;
  /** Sample identity (`limit:day`) when the run is sampled; a sampled run must never reuse a full one. */
  sample?: string;
  /** Reads a previous whole-run result for this key, or null. Callers own the storage. */
  loadCachedResult: (cacheKey: string) => Promise<EvalResult | null>;
}

export interface PreparedEvalRun {
  cacheKey?: string;
  cacheBaseKey?: string;
  routeHashes?: Record<string, string>;
  /** A previous passing run that may be reused, or null. */
  cached: EvalResult | null;
}

/**
 * Prepares a run's cache identity and finds a reusable result (`EVAL-11`).
 *
 * The CLI command and the server job each had this sequence written out: load route hashes → derive the run key and base key → read the cached result. Two copies
 * of a cache key are how a key drifts from the run it describes, so it lives here once and the callers pass their own cache readers.
 *
 * Returns no keys when the route map is unavailable: a key computed from a partial map would describe a run that never happened, and reusing it is how a stale
 * result gets reported as a pass.
 */
export async function prepareEvalRun(input: PrepareEvalRunInput): Promise<PreparedEvalRun> {
  const routeHashes = (await loadRouteHashes(input.client, input.tenantSlug)) ?? undefined;
  if (!routeHashes) return { cached: null };

  const keyInputs = {
    orgId: input.orgId,
    tenantSlug: input.tenantSlug,
    releaseId: input.releaseId,
    platformVersion: input.platformVersion,
    browserFleetVersion: input.browserFleetVersion,
    checksVersion: input.checksVersion,
    ...(input.sample ? { sample: input.sample } : {}),
  };

  const cacheKey = evalRunKey({ ...keyInputs, routeHashes });
  const cacheBaseKey = evalBaseKey(keyInputs);
  const cached = await input.loadCachedResult(cacheKey);

  // Only a passing run is reusable; a failed one is re-run so the failure is re-observed rather than remembered.
  return { cacheKey, cacheBaseKey, routeHashes, cached: cached?.passed ? cached : null };
}
