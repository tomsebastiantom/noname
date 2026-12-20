import type { PermissionKey, VerticalPermissionKey } from "@noname/auth";

/**
 * The permissions of the person who started the run (F4 §5.4/§13 item 5).
 *
 * An agent read must be bounded by what its delegator could read themselves: otherwise registering a read-only agent
 * becomes a way to export a tenant's high-PII datasets through the agent route. Recorded at task creation from the
 * session (never from the client's body), and read by the shared read tools.
 */
export interface AgentActorGrant {
  permissions: PermissionKey[];
  verticalPermissions?: VerticalPermissionKey[];
}

/**
 * Read the delegator's grant out of the task input.
 *
 * Strings only, deduplicated, and both vocabularies kept apart: the task input is written by the route (not by the
 * client) and re-read by the worker, so this is a projection of stored data, not a trust boundary — but reading it
 * defensively still keeps a hand-written task row from inventing a permission of the wrong type.
 */
export function parseActorGrant(value: unknown): AgentActorGrant | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const permissions = stringList(record.permissions);
  const verticalPermissions = stringList(record.verticalPermissions);
  return {
    permissions: permissions as PermissionKey[],
    ...(verticalPermissions.length > 0
      ? { verticalPermissions: verticalPermissions as VerticalPermissionKey[] }
      : {}),
  };
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
      ),
    ),
  ];
}
