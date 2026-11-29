import { describe, expect, it } from "vitest";
import { createTenantDirectoryPostgresStore } from "./postgres";

function capturingDb() {
  const values: Array<Record<string, unknown>> = [];
  const db = {
    insert: () => ({
      values: (input: Record<string, unknown>) => {
        values.push(input);
        return {
          onConflictDoUpdate: () => ({
            returning: async () => [{ ...input, createdAt: new Date(), updatedAt: new Date() }],
          }),
        };
      },
    }),
  };
  return { db, values };
}

describe("tenant directory provisioning default", () => {
  it("creates a tenant as pending, not ready, when the caller does not say otherwise", async () => {
    const { db, values } = capturingDb();
    const store = createTenantDirectoryPostgresStore(db as never);

    await store.upsert({ orgId: "org-1", slug: "tenant-one" });

    // "ready" would make an unprovisioned tenant eligible for releases the moment it is listed.
    expect(values[0]?.provisioningState).toBe("pending");
  });

  it("keeps an explicit provisioning state", async () => {
    const { db, values } = capturingDb();
    const store = createTenantDirectoryPostgresStore(db as never);

    await store.upsert({ orgId: "org-1", slug: "tenant-one", provisioningState: "ready" });

    expect(values[0]?.provisioningState).toBe("ready");
  });
});
