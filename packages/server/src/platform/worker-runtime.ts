import { ServiceUnavailableError } from "../kernel/errors/domain-error";

function envFlagFrom(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw === "true" || raw === "1";
}

function _envFlag(name: string, fallback: boolean): boolean {
  return envFlagFrom(process.env, name, fallback);
}

/**
 * Global gate for whether this process should start background work (BullMQ workers, the aggregate relay, the scheduler).
 *
 * Every domain's worker is started as a side effect of building that domain — which is also where its HTTP routes come from — so an API
 * process would otherwise take on job processing as well: one event loop and one slice of the fixed DB pool serving both.
 *
 * **The default is off (SRV-C-10).** A process opts in with `RUN_WORKERS=true`; the worker deployment does, and `pnpm dev:stack` does for
 * its single API process. Defaulting to `true` meant an API replica that forgot the flag silently competed for every queue, and the
 * scheduler ran twice (once in the API, once in the worker), doubling the cadence of every sweep.
 */
/** What a replica is for. Declared once, read everywhere. */
export type ReplicaRole = "api" | "worker" | "all";

/**
 * Reads the replica's role. `WORKER_ROLE` wins when set; otherwise the role is derived from `RUN_WORKERS`, which is what both deployments already set, so an
 * existing environment keeps its meaning.
 *
 * An unrecognised `WORKER_ROLE` **throws** rather than falling back. A typo there would otherwise turn a worker replica into an API replica that silently never
 * drains a queue — the failure mode the surrounding default-off policy was introduced to stop (SRV-C-10).
 */
export function replicaRole(env: NodeJS.ProcessEnv = process.env): ReplicaRole {
  const declared = (env.WORKER_ROLE ?? "").trim().toLowerCase();
  if (declared === "api" || declared === "worker" || declared === "all") return declared;
  if (declared !== "") {
    throw new ServiceUnavailableError(
      `WORKER_ROLE must be api, worker or all (got "${env.WORKER_ROLE}")`,
      {
        setting: "WORKER_ROLE",
      },
    );
  }
  return envFlagFrom(env, "RUN_WORKERS", false) ? "worker" : "api";
}

/** Whether this replica serves background work. `all` does both. */
export function workersEnabled(): boolean {
  return replicaRole() !== "api";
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
