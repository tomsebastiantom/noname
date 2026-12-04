import { hasPermission, isPermissionKey, PERMISSIONS, type PermissionKey } from "./permissions";
import type { PermissionName, VerticalPermissionKey } from "./vertical-permissions";

export type ActorType = "human" | "agent" | "machine";

/**
 * A vertical permission the caller holds, kept beside the core set (VER-03 item 7).
 *
 * Deliberately a second field rather than widening `permissions`: `PermissionKey[]` is the core
 * vocabulary every existing consumer already has, and merging a vertical key into it would either lie
 * about the type or force every consumer to widen. Only humans can hold one (a vertical role key comes
 * from the IdP); agents and machine principals stay core-only.
 */
export interface VerticalActorPermissions {
  verticalPermissions?: readonly VerticalPermissionKey[];
}

export interface HumanActor extends VerticalActorPermissions {
  type: "human";
  userId: string;
  permissions: PermissionKey[];
}

export interface AgentActor extends VerticalActorPermissions {
  type: "agent";
  agentId: string;
  agentSlug: string;
  onBehalfOf: string;
  orgId: string;
  permissions: PermissionKey[];
}

/**
 * A service principal — not a person and not an agent acting on someone's behalf.
 *
 * It exists so background work (the eval service first) can hold an explicit, revocable permission set
 * without borrowing a human's JWT. `orgId` scopes it to one tenant; permissions are checked exactly like a
 * human's, so a service token with `machines:read` cannot write definitions.
 */
export interface MachineActor extends VerticalActorPermissions {
  type: "machine";
  serviceId: string;
  orgId: string;
  permissions: PermissionKey[];
}

export type AuthActor = HumanActor | AgentActor | MachineActor;

/** Platform permissions an agent may ever receive (no publish, admin, or scope). */
export const AGENT_ALLOWED_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSIONS.STOREFRONT_VIEW,
  PERMISSIONS.CONTENT_DRAFT_WRITE,
  PERMISSIONS.LAYOUT_DRAFT_WRITE,
  PERMISSIONS.PAGE_DRAFT_WRITE,
];

const AGENT_ALLOWED = new Set<PermissionKey>(AGENT_ALLOWED_PERMISSIONS);

/** effective_agent_permissions ⊆ creator_permissions */
export function intersectAgentPermissions(
  creatorPermissions: Iterable<PermissionKey>,
  requested?: Iterable<PermissionKey>,
): PermissionKey[] {
  const creator = new Set(creatorPermissions);
  const pool = requested ? [...requested] : AGENT_ALLOWED_PERMISSIONS;
  const out: PermissionKey[] = [];
  for (const permission of pool) {
    if (AGENT_ALLOWED.has(permission) && creator.has(permission)) {
      out.push(permission);
    }
  }
  return out;
}

/**
 * Guard helper: does this actor hold the required name?
 *
 * A core key is checked against the actor's core set, a vertical key against its vertical set — the two
 * vocabularies are separate on purpose (RFC-VERTICAL-PERMISSIONS §3), and this is the single place that
 * knows how to read both.
 */
export function actorHasPermission(actor: AuthActor, permission: PermissionName): boolean {
  if (isPermissionKey(permission)) return hasPermission(actor.permissions, permission);
  return (actor.verticalPermissions ?? []).some((granted) => granted === permission);
}
