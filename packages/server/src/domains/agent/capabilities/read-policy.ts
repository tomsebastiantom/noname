import type { PermissionName } from "@noname/auth";
import { ValidationError } from "../../../kernel/errors/domain-error";
import type { AgentActorGrant } from "../actor-grant";
import { grantHasPermission } from "../scope";

/**
 * The shared read policy for agent read capabilities (F4 gap G2, Â§13 item 5).
 *
 * Kept framework-free so domain capability definitions can use it without importing the Mastra
 * adapter modules. The same policy is still used by the remaining direct read tools.
 */

/** The hard ceiling on rows any single read tool returns, whatever the model asks for. */
export const AGENT_READ_ROW_CAP = 100;

/** The window a windowed read defaults to when the model names none: recent enough to be useful, bounded by design. */
export const DEFAULT_READ_WINDOW_DAYS = 7;

/** A read may not ask for more than this window, so one call cannot become a table scan. */
export const MAX_READ_WINDOW_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Clamp the model's `limit` to the tool's cap. Absent means the default page, not "everything". */
export function clampReadLimit(
  requested: number | undefined,
  ceiling = AGENT_READ_ROW_CAP,
): number {
  if (requested === undefined) return Math.min(25, ceiling);
  return Math.max(1, Math.min(requested, ceiling));
}

/**
 * Resolve a `{from, to}` window: default the last week, refuse a window longer than {@link MAX_READ_WINDOW_DAYS}.
 *
 * A refusal (rather than a silent clamp) because a silently narrowed window is a wrong answer the model cannot see:
 * it would report "no orders in the last quarter" from a query that only ever looked at 90 days.
 */
export function resolveReadWindow(
  from: string | undefined,
  to: string | undefined,
  now: Date = new Date(),
): { from: Date; to: Date } {
  const end = to ? new Date(to) : now;
  if (Number.isNaN(end.getTime()))
    throw new ValidationError("window.to", "is not a valid ISO date");
  const start = from ? new Date(from) : new Date(end.getTime() - DEFAULT_READ_WINDOW_DAYS * DAY_MS);
  if (Number.isNaN(start.getTime()))
    throw new ValidationError("window.from", "is not a valid ISO date");
  if (start > end) throw new ValidationError("window", "from must be before to");
  if (end.getTime() - start.getTime() > MAX_READ_WINDOW_DAYS * DAY_MS) {
    throw new ValidationError("window", `may span at most ${MAX_READ_WINDOW_DAYS} days`);
  }
  return { from: start, to: end };
}

/** A model-readable refusal object, kept identical to the pre-capability read tools. */
export function refuse(...reasons: [string, Record<string, unknown>?]): Record<string, unknown> {
  const [reason, extra] = reasons;
  return { allowed: false, reason, ...(extra ?? {}) };
}

/**
 * The delegator's grant, or null when the run has none (an internal/scheduled run).
 *
 * Returning the refusal object keeps every read's failure shape identical â€” a model reading
 * `allowed:false` learns "not permitted", not "call again with a different argument".
 */
export function authorizeRead(
  scope: { runContext: { actorGrant?: AgentActorGrant } | null },
  permission: PermissionName,
  tool: string,
): Record<string, unknown> | null {
  const grant = scope.runContext?.actorGrant;
  if (!grant) {
    return refuse("missing_actor_grant", { tool, permission });
  }
  if (!grantHasPermission(grant, permission)) {
    return refuse("forbidden", { tool, permission });
  }
  return null;
}
