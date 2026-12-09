import type { TenantDirectoryService, TenantDirectoryStore, TenantSelectability } from "./ports";

/**
 * The directory answers one question for the release control plane: **may this org be selected?**
 *
 * It is deliberately fail-closed. An org with no directory row is `unknown_tenant`, not "probably fine" —
 * that is what stops a typo from becoming an orphan release pointer.
 */
export function createTenantDirectoryService(store: TenantDirectoryStore): TenantDirectoryService {
  return {
    list: (filter) => store.list(filter),
    get: (orgId) => store.get(orgId),
    findBySlug: (slug) => store.findBySlug(slug),
    upsert: (input) => store.upsert(input),
    backfill: () => store.backfill(),

    async selectability(orgId): Promise<TenantSelectability> {
      const entry = await store.get(orgId);
      if (!entry) return { selectable: false, reason: "unknown_tenant" };
      // A half-built tenant is not promotable: creation ran, but not to completion.
      if (entry.provisioningState !== "ready") {
        return { selectable: false, reason: "tenant_not_ready" };
      }
      if (entry.isPlatform) return { selectable: false, reason: "platform_org" };
      if (entry.status === "suspended") return { selectable: false, reason: "tenant_suspended" };
      if (entry.status === "offboarding")
        return { selectable: false, reason: "tenant_offboarding" };
      // A soft-deleted tenant keeps its rows for the retention window but must never receive a release.
      if (entry.status === "deleted") return { selectable: false, reason: "tenant_deleted" };
      if (entry.excludedReason) return { selectable: false, reason: "tenant_excluded" };
      return { selectable: true };
    },
  };
}
