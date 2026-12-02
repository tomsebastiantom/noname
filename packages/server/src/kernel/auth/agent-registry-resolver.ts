import type { RegisteredAgentRow } from "../../domains/agent/adapters/registry-postgres";

/**
 * Guard-side mapping from a ZITADEL machine identity (`act.sub`) to a live registered agent.
 *
 * The moduleState.resolver is registered by bootstrap because the auth guard must not import the agent domain. It fails
 * closed: when no moduleState.resolver is registered, an agent token is rejected rather than trusted.
 */
type ResolveAgent = (
  orgId: string,
  zitadelAgentUserId: string,
) => Promise<RegisteredAgentRow | null>;

/** The module's process-wide mutable state, in one named object rather than a loose binding. */
const moduleState: { resolver: ResolveAgent | null } = { resolver: null };

export function setAgentIdentityResolver(fn: ResolveAgent): void {
  moduleState.resolver = fn;
}

export async function resolveAgentIdentity(
  orgId: string,
  zitadelAgentUserId: string,
): Promise<RegisteredAgentRow | null> {
  if (!moduleState.resolver) return null;
  return moduleState.resolver(orgId, zitadelAgentUserId);
}
