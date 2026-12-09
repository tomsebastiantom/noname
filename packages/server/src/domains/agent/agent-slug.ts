import { ValidationError } from "../../kernel/errors/domain-error";

/**
 * The Agent namespace's object id **is** the agent's slug: `register` stores it and then grants
 * `{ namespace: "Agent", objectId: agent.slug, relation: "owners" }`. Keto namespaces are global, so tenant
 * isolation lives in the id and the id must carry the org (`ORG_SCOPED_NAMESPACES` in
 * `domains/auth/adapters/keto/authorization.ts`, SRV-ID-02).
 *
 * That rule used to be enforced **only** by the Keto adapter, i.e. after `storage.create` had already inserted the
 * row. A registration with a bare slug therefore answered 400 *and* left an agent that no one owns: it lists, it can
 * be run, and no owner can delete it (DEF-WE-1). The invariant is the aggregate's identity, so it is checked here,
 * before any write, and the error names the input fix instead of an infrastructure concept.
 *
 * Returns the normalized slug — trimmed and lowercased, exactly what `AgentRegistryStorage.create` stores — so the
 * row, the tuple and the caller all see one id. Normalization is idempotent, so applying the storage adapter's rule
 * here as well cannot produce a second shape.
 */
export function orgScopedAgentSlug(orgId: string, raw: string): string {
  const org = orgId.trim().toLowerCase();
  const slug = raw.trim().toLowerCase();
  if (!slug) throw new ValidationError("slug", "Invalid slug");
  const prefix = `${org}:`;
  if (!slug.includes(":")) {
    throw new ValidationError(
      "slug",
      `Agent ids are org-scoped — register "<orgId>:<name>", e.g. "${prefix}copy-assistant", got "${raw}"`,
    );
  }
  if (!slug.startsWith(prefix) || slug.length === prefix.length) {
    throw new ValidationError(
      "slug",
      `Agent ids must be scoped to your organization — register "${prefix}<name>", got "${raw}"`,
    );
  }
  return slug;
}
