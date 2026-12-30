/**
 * The canonical session correlation id of the observability read model.
 *
 * A session id is an opaque UUID the browser SDK generates (`x-session-id` correlation, never
 * authorization). The nil UUID is the analytics table's "no session" sentinel and is never a real
 * session. Browser spans may carry a bounded opaque id, but only valid UUIDs are session rows in
 * the Sessions workbench — the read model filters out anything else rather than inventing an
 * identity for it.
 */
export const OBSERVABILITY_SESSION_ID_RE =
  /^(?!00000000-0000-0000-0000-000000000000$)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isObservabilitySessionId(value: unknown): value is string {
  return typeof value === "string" && OBSERVABILITY_SESSION_ID_RE.test(value);
}
