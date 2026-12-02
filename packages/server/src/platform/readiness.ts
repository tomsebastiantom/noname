import { noteSwallowed } from "./swallowed";
/**
 * Readiness probes registered by the domain that owns the dependency (SRV-C-07).
 *
 * `shared/` is the layer every domain depends on. Importing the ClickHouse adapter from `shared/metrics.ts` for two
 * gauges reversed that: the module reported on a dependency it could not own, and any importer of `metrics` loaded a
 * ClickHouse client. The owning domain registers a probe here; the gauge reads it.
 */

export type ReadinessProbe = () => { ready: boolean; attempts?: number };

const probes = new Map<string, ReadinessProbe>();

export function registerReadinessProbe(name: string, probe: ReadinessProbe): void {
  probes.set(name, probe);
}

/** No probe is "not ready": a readiness gauge must fail closed. */
export function readinessOf(name: string): { ready: boolean; attempts?: number } {
  const probe = probes.get(name);
  if (!probe) return { ready: false, attempts: 0 };
  try {
    return probe();
  } catch (cause) {
    noteSwallowed("platform.readiness", cause);
    return { ready: false, attempts: 0 };
  }
}

/** Test seam. */
export function resetReadinessProbes(): void {
  probes.clear();
}
