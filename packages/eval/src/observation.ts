import type { EvalFailureKind } from "./types";

/**
 * What a check may observe. This is the whole world a check is allowed to touch: it reads through the harness instead of reaching a port, a browser or a
 * socket itself, so the same check runs against a live tenant, a replay or a fixture without changing its code.
 *
 * The interface is deliberately thin. Anything a check needs beyond it belongs in an observer upstream, not in an escape hatch here.
 */
export interface Observation {
  /** Read a JSON endpoint. Failures are values, not exceptions, so a check can assert on a 404 as easily as on a 200. */
  getJson<T>(
    path: string,
  ): Promise<
    { ok: true; data: T } | { ok: false; status: number; error: string; kind: EvalFailureKind }
  >;
}
