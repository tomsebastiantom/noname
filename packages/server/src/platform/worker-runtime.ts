function envFlag(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw === "true" || raw === "1";
}

/**
 * Global gate for whether this process should start background work (BullMQ workers, the machine relay, the scheduler).
 *
 * Every domain's worker is started as a side effect of building that domain — which is also where its HTTP routes come from — so an API
 * process would otherwise take on job processing as well: one event loop and one slice of the fixed DB pool serving both.
 *
 * **The default is off (SRV-C-10).** A process opts in with `RUN_WORKERS=true`; the worker deployment does, and `pnpm dev:stack` does for
 * its single API process. Defaulting to `true` meant an API replica that forgot the flag silently competed for every queue, and the
 * scheduler ran twice (once in the API, once in the worker), doubling the cadence of every sweep.
 */
export function workersEnabled(): boolean {
  return envFlag("RUN_WORKERS", false);
}

/**
 * Per-queue concurrency override (e.g. `AGENT_WORKER_CONCURRENCY=8`), falling back to the
 * hardcoded default already tuned for that queue. Lets ops tune concurrency per worker replica
 * without a code change or redeploy of unrelated queues.
 */
export function workerConcurrency(envVar: string, fallback: number): number {
  const raw = process.env[envVar];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}
