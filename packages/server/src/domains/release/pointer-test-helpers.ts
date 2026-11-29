import type { PointerStore, TenantReleasePointerDTO } from "./ports";

/**
 * In-memory PointerStore shared by the release tests. Mirrors the Postgres adapter's upsert,
 * including the ownership fields — a fake that dropped them would let an ownership bug pass.
 */
export function memoryPointerStore() {
  const rows = new Map<string, TenantReleasePointerDTO>();
  const store: PointerStore = {
    async get(orgId) {
      return rows.get(orgId) ?? null;
    },
    async set(input) {
      const row: TenantReleasePointerDTO = {
        orgId: input.orgId,
        releaseId: input.releaseId,
        releaseOrgId: input.releaseOrgId,
        previousReleaseId: input.previousReleaseId,
        previousReleaseOrgId: input.previousReleaseOrgId,
        channel: input.channel ?? null,
        updatedBy: input.updatedBy,
        updatedAt: new Date(),
      };
      rows.set(input.orgId, row);
      return row;
    },
  };
  return { store, rows };
}
