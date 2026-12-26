import { describe, expect, it, vi } from "vitest";
import { listAllTenants } from "./service";

/**
 * Repair/backfill must not inherit `TenantDirectoryStore.list`'s default 500-row page. This proves the
 * helper pages until a short page, preserving order, and would fail against a single-list implementation.
 */
describe("listAllTenants", () => {
  const tenants = Array.from({ length: 5 }, (_, index) => ({
    orgId: `org-${index}`,
    slug: `tenant-${index}`,
  }));

  it("walks every page instead of stopping at the first directory page", async () => {
    const list = vi.fn(async (filter?: { limit?: number; offset?: number }) =>
      tenants.slice(filter?.offset ?? 0, (filter?.offset ?? 0) + (filter?.limit ?? 500)),
    );

    const all = await listAllTenants({ list }, 2);

    expect(all).toEqual(tenants);
    expect(list.mock.calls.map(([filter]) => filter)).toEqual([
      { limit: 2, offset: 0 },
      { limit: 2, offset: 2 },
      { limit: 2, offset: 4 },
    ]);
  });

  it("returns an empty directory without a second request", async () => {
    const list = vi.fn(async () => []);
    await expect(listAllTenants({ list }, 2)).resolves.toEqual([]);
    expect(list).toHaveBeenCalledTimes(1);
  });
});
