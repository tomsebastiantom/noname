import { describe, expect, it, vi } from "vitest";
import type { CreateProvisioningInput, ProvisioningRecord, ProvisioningStore } from "./ports";
import { createTenantProvisioningService } from "./service";

function memoryStore(): ProvisioningStore & { rows: Map<string, ProvisioningRecord> } {
  const rows = new Map<string, ProvisioningRecord>();
  return {
    rows,
    async create(input: CreateProvisioningInput) {
      const existing = rows.get(input.orgId);
      if (existing) return existing;
      const record: ProvisioningRecord = {
        orgId: input.orgId,
        idempotencyKey: input.idempotencyKey,
        state: "pending",
        steps: { directory: { status: "pending" } },
        requestedBy: input.requestedBy,
        attempts: 0,
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        finishedAt: null,
      };
      rows.set(input.orgId, record);
      return record;
    },
    async get(orgId) {
      return rows.get(orgId) ?? null;
    },
    async findByIdempotencyKey(key) {
      return [...rows.values()].find((row) => row.idempotencyKey === key) ?? null;
    },
    async update(orgId, patch) {
      const current = rows.get(orgId);
      if (!current) throw new Error("missing");
      const next = { ...current, ...patch, updatedAt: new Date() } as ProvisioningRecord;
      rows.set(orgId, next);
      return next;
    },
    /** Mirrors the adapter's `jsonb ||`: one key changes, the rest of the map survives. */
    async mergeStep(orgId, key, step) {
      const current = rows.get(orgId);
      if (!current) throw new Error("missing");
      const next = {
        ...current,
        steps: { ...current.steps, [key]: step },
        updatedAt: new Date(),
      } as ProvisioningRecord;
      rows.set(orgId, next);
      return next;
    },
  };
}

const input = {
  orgId: "org-new",
  slug: "acme",
  idempotencyKey: "acme:org-new",
  requestedBy: "provisioner-1",
};

describe("tenant provisioning", () => {
  it("is idempotent: the same tenant or key returns the existing record", async () => {
    const store = memoryStore();
    const directory = { upsert: vi.fn(async () => {}) };
    const service = createTenantProvisioningService(store, directory);

    const first = await service.start(input);
    const second = await service.start(input);

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.record.orgId).toBe(first.record.orgId);
    expect(store.rows.size).toBe(1);
  });

  it("hands the run to the queue when one is configured, without running it inline", async () => {
    const store = memoryStore();
    const directory = { upsert: vi.fn(async () => {}) };
    const enqueue = vi.fn(async () => {});
    const service = createTenantProvisioningService(store, directory, undefined, enqueue);

    const created = await service.start(input);

    expect(created.created).toBe(true);
    expect(enqueue).toHaveBeenCalledWith("org-new");
    // The queue owns execution now: the directory must not have been touched by the request.
    expect(directory.upsert).not.toHaveBeenCalled();
  });

  it("runs the directory step first, then marks the tenant ready", async () => {
    const store = memoryStore();
    const calls: string[] = [];
    const directory = {
      upsert: vi.fn(async ({ provisioningState }: { provisioningState: string }) => {
        calls.push(provisioningState);
      }),
    };
    const service = createTenantProvisioningService(store, directory);

    await store.create(input);
    const done = await service.run("org-new");

    expect(calls).toEqual(["in_progress", "ready"]);
    expect(done.state).toBe("ready");
    expect(done.steps.directory?.status).toBe("done");
    expect(done.finishedAt).toBeInstanceOf(Date);
  });

  it("records a failed step and leaves the tenant not-ready", async () => {
    const store = memoryStore();
    const directory = {
      upsert: vi.fn(async () => {
        throw new Error("slug already taken");
      }),
    };
    const service = createTenantProvisioningService(store, directory);

    await store.create(input);
    await expect(service.run("org-new")).rejects.toThrow("slug already taken");

    const row = await store.get("org-new");
    expect(row?.state).toBe("failed");
    expect(row?.lastError).toBe("slug already taken");
    expect(row?.steps.directory).toMatchObject({ status: "failed", error: "slug already taken" });
  });

  it("materializes tenant-owned layouts and records the report", async () => {
    const store = memoryStore();
    const directory = { upsert: vi.fn(async () => {}) };
    const ensureLayouts = vi.fn(async () => ({
      created: ["home"],
      present: [],
      conflicts: [],
      missing: [],
      productDocs: [],
    }));

    const service = createTenantProvisioningService(
      store,
      directory,
      undefined,
      undefined,
      undefined,
      ensureLayouts,
    );

    await store.create(input);
    const done = await service.run("org-new");

    expect(done.state).toBe("ready");
    expect(done.steps.layouts).toMatchObject({ status: "done" });
    expect(done.steps.layouts?.detail).toMatchObject({ created: ["home"], missing: [] });
    expect(ensureLayouts).toHaveBeenCalledWith("org-new");
  });

  it("fails the run when a required tenant layout is missing", async () => {
    const store = memoryStore();
    const directory = { upsert: vi.fn(async () => {}) };
    const ensureLayouts = vi.fn(async () => ({
      created: [],
      present: [],
      conflicts: [],
      missing: ["home"],
      productDocs: [],
    }));
    const service = createTenantProvisioningService(
      store,
      directory,
      undefined,
      undefined,
      undefined,
      ensureLayouts,
    );

    await store.create(input);
    await expect(service.run("org-new")).rejects.toThrow("layout defaults incomplete");

    const row = await store.get("org-new");
    expect(row?.state).toBe("failed");
    expect(row?.steps.layouts).toMatchObject({ status: "failed" });
    expect(row?.steps.layouts?.error).toContain("home");
  });

  it("marks the layouts step unknown when no materializer is configured, and still finishes", async () => {
    const store = memoryStore();
    const directory = { upsert: vi.fn(async () => {}) };
    const service = createTenantProvisioningService(store, directory);

    await store.create(input);
    const done = await service.run("org-new");

    expect(done.state).toBe("ready");
    expect(done.steps.layouts?.status).toBe("unknown");
  });
});

describe("provisioning identity steps (SRV-ID-08)", () => {
  it("grants the eval role to the record's org, and refuses when the IdP resolves a different one", async () => {
    const store = memoryStore();
    const directory = { upsert: vi.fn(async () => {}) };
    const granted: string[] = [];
    const provisioner = {
      // The IdP "found" some other org for the slug — the failure the finding describes.
      ensureOrg: vi.fn(async () => ({ orgId: "org-someone-else" })),
      ensureProjectGrant: vi.fn(async (orgId: string) => {
        granted.push(orgId);
      }),
      ensureEvalAccount: vi.fn(async () => ({ ok: true })),
    };
    const service = createTenantProvisioningService(store, directory, provisioner as never);

    await store.create(input);
    await expect(service.run("org-new")).rejects.toThrow(
      /resolved slug "acme" to org org-someone-else/,
    );

    // The grant must not have been made at all: wrong-org authority is worse than a failed run.
    expect(granted).toEqual([]);
    const row = await store.get("org-new");
    expect(row?.state).toBe("failed");
    expect(row?.steps.identity).toMatchObject({ status: "failed" });
  });

  it("grants the eval role to the tenant's own org when the IdP agrees", async () => {
    const store = memoryStore();
    const directory = { upsert: vi.fn(async () => {}) };
    const granted: string[] = [];
    const provisioner = {
      ensureOrg: vi.fn(async () => ({ orgId: "org-new" })),
      ensureProjectGrant: vi.fn(async (orgId: string) => {
        granted.push(orgId);
      }),
      ensureEvalAccount: vi.fn(async () => ({ ok: true })),
    };
    const service = createTenantProvisioningService(store, directory, provisioner as never);

    await store.create(input);
    const done = await service.run("org-new");

    expect(granted).toEqual(["org-new"]);
    expect(done.steps.identity?.status).toBe("done");
  });

  it("retires the org it created when a later step fails (SRV-ID-08)", async () => {
    const store = memoryStore();
    const directory = { upsert: vi.fn(async () => {}) };
    const provisioner = {
      // This run creates the org, then the grant fails — the half-provisioned state the finding describes.
      ensureOrg: vi.fn(async () => ({ orgId: "org-new", created: true })),
      ensureProjectGrant: vi.fn(async () => {
        throw new Error("grant failed");
      }),
      retireOrg: vi.fn(async () => ({ retired: true })),
    };
    const service = createTenantProvisioningService(store, directory, provisioner as never);

    await store.create(input);
    await expect(service.run("org-new")).rejects.toThrow(/grant failed/);

    expect(provisioner.retireOrg).toHaveBeenCalledWith("org-new");
    // The row says what happened, including that it was taken back.
    expect(store.rows.get("org-new")?.lastError).toMatch(/retired the org this run created/);
    expect(store.rows.get("org-new")?.state).toBe("failed");
  });

  it("does not retire an org that already existed before the run (SRV-ID-08)", async () => {
    const store = memoryStore();
    const directory = { upsert: vi.fn(async () => {}) };
    const provisioner = {
      ensureOrg: vi.fn(async () => ({ orgId: "org-new", created: false })),
      ensureProjectGrant: vi.fn(async () => {
        throw new Error("grant failed");
      }),
      retireOrg: vi.fn(async () => ({ retired: true })),
    };
    const service = createTenantProvisioningService(store, directory, provisioner as never);

    await store.create(input);
    await expect(service.run("org-new")).rejects.toThrow(/grant failed/);

    // Retiring a pre-existing tenant because a later step failed would be worse than the failure.
    expect(provisioner.retireOrg).not.toHaveBeenCalled();
  });
});
