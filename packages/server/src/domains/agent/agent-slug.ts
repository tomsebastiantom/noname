import { ValidationError } from "../../kernel/errors/domain-error";

/**
 * The Agent namespace's object id **is** the agent's slug: `register` stores it and then grants
 * `{ namespace: "Agent", objectId: agent.slug, relation: "owners" }`. Keto namespaces are global, so tenant
 * isolation lives in the id and the id must carry the org (`ORG_SCOPED_NAMESPACES` in
 * `domains/auth/adapters/keto/authorization.ts`, SRV-ID-02).
 *
 * The authenticated request already carries the authoritative org id, so a caller registers the **tenant-local
 * name** (`copy-assistant`) and this function owns the internal prefix. Accepting a fully scoped value for the
 * same org keeps existing API clients and scripts working, but a value carrying another org's prefix is refused:
 * a registration can never write another tenant's tuple. The result is canonical `<org>:<local-name>`, trimmed
 * and lowercased, which is what `AgentRegistryStorage.create` stores, so the row, the tuple and the caller all
 * see one id.
 *
 * That rule used to be enforced **only** by the Keto adapter, i.e. after `storage.create` had already inserted the
 * row. A registration with an unscoped slug therefore answered 400 *and* left an agent that no one owns (DEF-WE-1).
 * The invariant is the aggregate's identity, so it is checked here, before any write.
 */
export function orgScopedAgentSlug(orgId: string, raw: string): string {
  const org = orgId.trim().toLowerCase();
  const slug = raw.trim().toLowerCase();
  if (!slug) throw new ValidationError("slug", "Invalid slug");
  if (!org) throw new ValidationError("slug", "Cannot register an agent without an organization");

  const prefix = `${org}:`;
  if (slug.startsWith(prefix)) {
    const local = slug.slice(prefix.length);
    if (!local) throw new ValidationError("slug", "Invalid slug");
    if (local.includes(":")) {
      throw new ValidationError(
        "slug",
        `Agent ids must have the form "${prefix}<name>" with one colon, got "${raw}"`,
      );
    }
    return `${org}:${local}`;
  }

  if (slug.includes(":")) {
    throw new ValidationError(
      "slug",
      `Agent ids must be scoped to your organization — pass a tenant-local name, e.g. "copy-assistant", got "${raw}"`,
    );
  }

  return `${org}:${slug}`;
}
