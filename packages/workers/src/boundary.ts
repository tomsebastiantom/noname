import { apiSuccessSchema } from "@noname/contracts";

/**
 * The subset of a zod schema this module needs. Declared structurally so the edge does not take a dependency on zod just
 * to name a type it already receives.
 */
interface Reader<T> {
  safeParse(
    value: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } };
}

/**
 * The edge's one boundary reader.
 *
 * Workers talk to the origin in two places (schema, slug) and both used to assert the shape with `as`: an envelope cast
 * here, a payload cast there. A cast cannot fail, so a drifted origin was served as if it were valid — and the same
 * envelope logic was written twice. One reader, one failure vocabulary.
 */
export type ReadResult<T> =
  | { kind: "ok"; data: T }
  | { kind: "missing" }
  | { kind: "invalid"; detail: string };

/** Read a success envelope and parse its `data` against the route's contract. */
export function readEnvelopeData<T>(schema: Reader<T>, body: unknown): ReadResult<T> {
  const envelope = apiSuccessSchema.safeParse(body);
  if (!envelope.success) {
    return { kind: "invalid", detail: "response is not a { data } envelope" };
  }
  // Absent is not falsy: `{ data: 0 }` or `{ data: "" }` is a payload the schema must judge, not a miss.
  if (envelope.data.data === null || envelope.data.data === undefined) return { kind: "missing" };

  const parsed = schema.safeParse(envelope.data.data);
  if (!parsed.success) {
    return {
      kind: "invalid",
      detail: parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; "),
    };
  }
  return { kind: "ok", data: parsed.data };
}

/**
 * Parse a cached value against the same contract.
 *
 * The cache outlives a deploy: a KV entry written by the previous version can carry a shape this version no longer
 * accepts, and reading it with `getCached<T>` asserted it back into existence. Returning null treats that entry as a
 * miss, so the origin is consulted and the cache is rewritten by the current code.
 */
export function readCachedData<T>(schema: Reader<T>, value: unknown): T | null {
  if (value === null || value === undefined || value === false) return null;
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
