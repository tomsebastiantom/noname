/**
 * Guard-side mapping from a ZITADEL machine identity (`act.sub`) to a live registered agent.
 *
 * The moduleState.resolver is registered by bootstrap because the auth guard must not import the agent domain. It fails
 * closed: when no moduleState.resolver is registered, an agent token is rejected rather than trusted.
 */
/**
 * The shape the guard needs from a registered agent. It is a **kernel port**, not the agent domain's row: the resolver asks for exactly these fields, and the storage
 * adapter imports this type so its row must satisfy them (SRV-C-08).
 */
export interface RegisteredAgentRow {
  id: string;
  orgId: string;
  slug: string;
  label: string;
  ownerUserId: string;
  zitadelAgentUserId: string | null;
  allowedTools: string[];
  /** Catalogue type the agent is built from; null/absent for rows registered before the column existed. */
  agentType?: string | null;
  createdAt: Date;
}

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
