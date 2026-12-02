/**
 * Guard-side downscoping lookup: the permission set recorded when an agent token was minted, keyed by `jti`.
 *
 * Registered by bootstrap (the auth guard must not import the agent domain) and fails closed when absent.
 */
type ResolveGrant = (
  orgId: string,
  jti: string,
) => Promise<{
  agentId: string;
  subjectUserId: string;
  permissions: string[];
  expiresAt: Date;
} | null>;

/** The module's process-wide mutable state, in one named object rather than a loose binding. */
const moduleState: { resolver: ResolveGrant | null } = { resolver: null };

export function setAgentGrantResolver(fn: ResolveGrant): void {
  moduleState.resolver = fn;
}

export async function resolveAgentGrant(
  orgId: string,
  jti: string,
): Promise<{
  agentId: string;
  subjectUserId: string;
  permissions: string[];
  expiresAt: Date;
} | null> {
  if (!moduleState.resolver) return null;
  return moduleState.resolver(orgId, jti);
}
