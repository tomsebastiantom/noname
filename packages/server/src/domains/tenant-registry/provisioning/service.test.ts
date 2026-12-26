import { PLATFORM_ROLES } from "@noname/auth";
import { ALL_VERTICAL_MANIFESTS } from "@noname/verticals/manifests";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { createZitadelProvisioner } from "./adapters/zitadel";
import type { CreateProvisioningInput, ProvisioningRecord, ProvisioningStore } from "./ports";
import { createTenantProvisioningService } from "./service";

/**
 * The RFC §7.1 tenant project-role catalog, derived here from its two sources (`PLATFORM_ROLES` and the
 * vertical manifests) so the assertion is about the service's behaviour, not about a hard-coded copy.
 */
const EXPECTED_TENANT_CATALOG = [
  ...new Set([
    ...PLATFORM_ROLES,
    ...ALL_VERTICAL_MANIFESTS.flatMap((manifest) => Object.keys(manifest.roles)),
    "eval_reader",
  ]),
];

function memoryStore(): ProvisioningStore & { rows: Map<string, ProvisioningRecord> } {
  const rows = new Map<string, ProvisioningRecord>();
  return {
    rows,
    async create(input: CreateProvisioningInput) {
      const existing = rows.get(input.orgId);
      if (existing) return existing;
      const record: ProvisioningRecord = {
        orgId: input.orgId,
        slug: input.slug,
        defaultLocale: input.defaultLocale ?? null,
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
    /**
     * Mirrors the adapter's `jsonb ||`: the named keys change, the rest of the map survives. A write that replaced the
     * whole map here would let a stale snapshot erase another writer's step — the defect these tests pin.
     */
    async mergeSteps(orgId, steps) {
      const current = rows.get(orgId);
      if (!current) throw new Error("missing");
      const next = {
        ...current,
        steps: { ...current.steps, ...steps },
        updatedAt: new Date(),
      } as ProvisioningRecord;
      rows.set(orgId, next);
      return next;
    },
    /** The one-key case of `mergeSteps`. */
    async mergeStep(orgId, key, step) {
      return this.mergeSteps(orgId, { [key]: step });
    },
  };
}

const input = {
  orgId: "org-new",
  slug: "acme",
  defaultLocale: "en-US",
  idempotencyKey: "acme:org-new",
  requestedBy: "provisioner-1",
};

/** A working site-locale initializer for runs that should reach ready. */
function localeInitializer(defaultLocale: string = "en-US") {
  return vi.fn(
    async (_orgId: string, input: { defaultLocale: string | null; slug: string | null }) => ({
      defaultLocale: input.defaultLocale ?? defaultLocale,
      initialized: input.defaultLocale !== null,
      slug: input.slug,
    }),
  );
}

/** A complete directory stub: the port is `{ upsert, list, setStatus }`, so new tests need not partial-cast. */
function directoryPort() {
  return {
    upsert: vi.fn(async () => {}),
    list: vi.fn(async () => []),
    setStatus: vi.fn(async () => {}),
  };
}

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
    const initializer = localeInitializer();
    const service = createTenantProvisioningService(
      store,
      directory,
      undefined,
      undefined,
      undefined,
      undefined,
      initializer,
    );

    await store.create(input);
    const done = await service.run("org-new");

    expect(calls).toEqual(["in_progress", "ready"]);
    expect(done.state).toBe("ready");
    expect(done.steps.directory?.status).toBe("done");
    expect(done.steps.site_locale).toMatchObject({
      status: "done",
      detail: { defaultLocale: "en-US", initialized: true, slug: "acme" },
    });
    expect(initializer).toHaveBeenCalledWith("org-new", {
      defaultLocale: "en-US",
      slug: "acme",
    });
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
      localeInitializer(),
    );

    await store.create(input);
    const done = await service.run("org-new");

    expect(done.state).toBe("ready");
    expect(done.steps.layouts).toMatchObject({ status: "done" });
    expect(done.steps.layouts?.detail).toMatchObject({ created: ["home"], missing: [] });
    expect(ensureLayouts).toHaveBeenCalledWith("org-new");
    expect(done.steps.site_locale).toMatchObject({ status: "done" });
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
    const service = createTenantProvisioningService(
      store,
      directory,
      undefined,
      undefined,
      undefined,
      undefined,
      localeInitializer(),
    );

    await store.create(input);
    const done = await service.run("org-new");

    expect(done.state).toBe("ready");
    expect(done.steps.layouts?.status).toBe("unknown");
    expect(done.steps.site_locale?.status).toBe("done");
  });
});

describe("provisioning notification template defaults (D-034)", () => {
  const report = (overrides: Record<string, unknown> = {}) => ({
    contentType: "created" as const,
    welcome: "created" as const,
    missing: [],
    conflicts: [],
    ...overrides,
  });

  it("ensures notification templates after site_locale and records the step before ready", async () => {
    const store = memoryStore();
    const calls: string[] = [];
    const directory = {
      ...directoryPort(),
      upsert: vi.fn(async ({ provisioningState }: { provisioningState: string }) => {
        calls.push(`directory:${provisioningState}`);
      }),
    };
    const initializer = vi.fn(
      async (_orgId: string, input: { defaultLocale: string | null; slug: string | null }) => {
        calls.push("site_locale");
        return {
          defaultLocale: input.defaultLocale ?? "en-US",
          initialized: input.defaultLocale !== null,
          slug: input.slug,
        };
      },
    );
    const ensureNotificationTemplates = vi.fn(async () => {
      calls.push("notification_templates");
      return report();
    });
    const service = createTenantProvisioningService(
      store,
      directory,
      undefined,
      undefined,
      undefined,
      undefined,
      initializer,
      ensureNotificationTemplates,
    );

    await store.create(input);
    const done = await service.run("org-new");

    expect(done.state).toBe("ready");
    expect(done.steps.notification_templates).toMatchObject({
      status: "done",
      detail: report(),
    });
    expect(ensureNotificationTemplates).toHaveBeenCalledWith("org-new");
    expect(calls).toEqual([
      "directory:in_progress",
      "site_locale",
      "notification_templates",
      "directory:ready",
    ]);
  });

  it("fails the run, instead of ready, when the welcome template cannot be ensured", async () => {
    const store = memoryStore();
    const directory = directoryPort();
    const ensureNotificationTemplates = vi.fn(async () =>
      report({
        contentType: "present",
        welcome: "conflict",
        missing: ["welcome"],
        conflicts: ["welcome: template is archived"],
      }),
    );
    const service = createTenantProvisioningService(
      store,
      directory,
      undefined,
      undefined,
      undefined,
      undefined,
      localeInitializer(),
      ensureNotificationTemplates,
    );

    await store.create(input);
    await expect(service.run("org-new")).rejects.toThrow("notification templates incomplete");

    const row = await store.get("org-new");
    expect(row?.state).toBe("failed");
    expect(row?.steps.notification_templates).toMatchObject({ status: "failed" });
    expect(row?.steps.notification_templates?.detail).toEqual(
      report({
        contentType: "present",
        welcome: "conflict",
        missing: ["welcome"],
        conflicts: ["welcome: template is archived"],
      }),
    );
    expect(row?.lastError).toContain("welcome");
    expect(directory.upsert).not.toHaveBeenCalledWith(
      expect.objectContaining({ provisioningState: "ready" }),
    );
  });

  it("marks the notification_templates step unknown when no ensurer is configured", async () => {
    const store = memoryStore();
    const directory = directoryPort();
    const service = createTenantProvisioningService(
      store,
      directory,
      undefined,
      undefined,
      undefined,
      undefined,
      localeInitializer(),
    );

    await store.create(input);
    const done = await service.run("org-new");

    expect(done.state).toBe("ready");
    expect(done.steps.notification_templates?.status).toBe("unknown");
  });
});

/**
 * G3: the run's step writes must be per-key merges, never the snapshot it read.
 *
 * The interleaving is the point. A step merged **before** `run()` reads the record is carried by the snapshot and
 * survives even a whole-map write; the defect only reproduces when the merge lands **inside** the run's window — the
 * invite is a separate operator/signup action, so that is the real sequence. These tests merge from inside
 * `ensureLayouts`, which the run calls after its read and before its terminal write.
 */
describe("provisioning step writes never erase a key they did not name (G3)", () => {
  const inviteAt = "2026-12-09T00:00:05.000Z";
  const layoutsReport = (missing: string[]) => ({
    created: missing.length === 0 ? ["home"] : [],
    present: [],
    conflicts: [],
    missing,
    productDocs: [],
  });
  /** Complete on purpose: the test is about the step map, and a partial port would only add type noise. */
  const directoryPort = () => ({
    upsert: vi.fn(async () => {}),
    list: vi.fn(async () => []),
    setStatus: vi.fn(async () => {}),
  });

  it("keeps a step another writer merged when the run writes its terminal ready state", async () => {
    const store = memoryStore();
    const directory = directoryPort();
    const ensureLayouts = vi.fn(async (orgId: string) => {
      // A second writer, inside the run's window: the invite merges its own key.
      await store.mergeStep(orgId, "invite", { status: "done", at: inviteAt });
      return layoutsReport([]);
    });
    const service = createTenantProvisioningService(
      store,
      directory,
      undefined,
      undefined,
      undefined,
      ensureLayouts,
      localeInitializer(),
    );

    await store.create(input);
    const done = await service.run("org-new");

    expect(done.state).toBe("ready");
    expect(done.steps.directory?.status).toBe("done");
    expect(done.steps.layouts?.status).toBe("done");
    expect(done.steps.site_locale?.status).toBe("done");
    // Written by the invite, never named by the run: the terminal write must leave it exactly as it was.
    expect(done.steps.invite).toEqual({ status: "done", at: inviteAt });
  });

  it("keeps a step another writer merged when the run fails", async () => {
    const store = memoryStore();
    const directory = directoryPort();
    const ensureLayouts = vi.fn(async (orgId: string) => {
      await store.mergeStep(orgId, "invite", { status: "done", at: inviteAt });
      // A required key is missing: the failure branch writes the step map too.
      return layoutsReport(["home"]);
    });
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
    expect(row?.steps.layouts?.status).toBe("failed");
    expect(row?.steps.invite).toEqual({ status: "done", at: inviteAt });
  });
});

describe("provisioning identity steps (SRV-ID-08)", () => {
  it("grants the tenant catalog to the record's org, and refuses when the IdP resolves a different one", async () => {
    const store = memoryStore();
    const directory = { upsert: vi.fn(async () => {}) };
    const granted: Array<{ orgId: string; roleKeys: readonly string[] }> = [];
    const provisioner = {
      // The IdP "found" some other org for the slug — the failure the finding describes.
      ensureOrg: vi.fn(async () => ({ orgId: "org-someone-else" })),
      ensureProjectGrant: vi.fn(async (orgId: string, roleKeys: readonly string[]) => {
        granted.push({ orgId, roleKeys });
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

  it("grants the full tenant project-role catalog to the tenant's own org when the IdP agrees", async () => {
    const store = memoryStore();
    const directory = { upsert: vi.fn(async () => {}) };
    const granted: Array<{ orgId: string; roleKeys: readonly string[] }> = [];
    const credentials: Array<Record<string, unknown>> = [];
    const provisioner = {
      ensureOrg: vi.fn(async () => ({ orgId: "org-new" })),
      ensureProjectGrant: vi.fn(async (orgId: string, roleKeys: readonly string[]) => {
        granted.push({ orgId, roleKeys });
      }),
      ensureEvalAccount: vi.fn(async () => ({ userId: "eval-user" })),
    };
    const service = createTenantProvisioningService(
      store,
      directory,
      provisioner as never,
      undefined,
      async (input) => {
        credentials.push(input as unknown as Record<string, unknown>);
      },
      undefined,
      localeInitializer(),
    );

    await store.create(input);
    const done = await service.run("org-new");

    // The whole catalog, not just `eval_reader` (B1/D3): staff project-role grants need it in the tenant grant.
    expect(granted).toEqual([{ orgId: "org-new", roleKeys: EXPECTED_TENANT_CATALOG }]);
    expect(done.steps.identity?.status).toBe("done");
    // The eval account's credential audit still records the tenant-scoped `eval_reader` grant once.
    expect(credentials).toEqual([
      {
        orgId: "org-new",
        accountId: "eval-user",
        accountName: "eval-runner-org-new",
        roleKey: "eval_reader",
      },
    ]);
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

describe("explicit site default in provisioning", () => {
  it("validates defaultLocale before ensuring an org (no orphan IdP org on a bad locale)", async () => {
    const store = memoryStore();
    const directory = { upsert: vi.fn(async () => {}) };
    const ensureOrg = vi.fn(async () => ({ orgId: "org-created", created: true }));
    const service = createTenantProvisioningService(
      store,
      directory,
      { ensureOrg } as never,
      undefined,
      undefined,
      undefined,
      localeInitializer(),
    );

    await expect(
      service.start({
        slug: "acme",
        defaultLocale: "sv-SE",
        idempotencyKey: "acme:bad-locale",
        requestedBy: "operator-1",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "defaultLocale" } });
    expect(ensureOrg).not.toHaveBeenCalled();
    expect(store.rows.size).toBe(0);
  });

  it("writes the site default after layouts and before the directory becomes ready", async () => {
    const store = memoryStore();
    const order: string[] = [];
    const directory = {
      upsert: vi.fn(async ({ provisioningState }: { provisioningState: string }) => {
        order.push(`directory:${provisioningState}`);
      }),
    };
    const ensureLayouts = vi.fn(async () => {
      order.push("layouts");
      return { created: ["home"], present: [], conflicts: [], missing: [], productDocs: [] };
    });
    const initializer = vi.fn(
      async (_orgId: string, input: { defaultLocale: string | null; slug: string | null }) => {
        order.push(`site_locale:${input.defaultLocale}:${input.slug}`);
        return {
          defaultLocale: input.defaultLocale ?? "en-US",
          initialized: true,
          slug: input.slug,
        };
      },
    );
    const service = createTenantProvisioningService(
      store,
      directory,
      undefined,
      undefined,
      undefined,
      ensureLayouts,
      initializer,
    );

    await store.create({ ...input, defaultLocale: "fr-CA" });
    const done = await service.run("org-new");

    expect(order).toEqual([
      "directory:in_progress",
      "layouts",
      "site_locale:fr-CA:acme",
      "directory:ready",
    ]);
    expect(done.state).toBe("ready");
    expect(done.steps.site_locale).toMatchObject({
      status: "done",
      detail: { defaultLocale: "fr-CA", initialized: true, slug: "acme" },
    });
  });

  it("fails the run when locale initialization fails, leaves the directory not ready, and retries idempotently", async () => {
    const store = memoryStore();
    const directory = {
      upsert: vi.fn(async () => {}),
      list: vi.fn(async () => []),
      setStatus: vi.fn(async () => {}),
    };
    let attempts = 0;
    const initializer = vi.fn(
      async (_orgId: string, input: { defaultLocale: string | null; slug: string | null }) => {
        attempts += 1;
        if (attempts === 1) throw new Error("settings store unavailable");
        return {
          defaultLocale: input.defaultLocale ?? "en-US",
          initialized: attempts === 2,
          slug: input.slug,
        };
      },
    );
    const service = createTenantProvisioningService(
      store,
      directory,
      undefined,
      undefined,
      undefined,
      async () => ({ created: ["home"], present: [], conflicts: [], missing: [], productDocs: [] }),
      initializer,
    );

    await store.create(input);
    await expect(service.run("org-new")).rejects.toThrow("settings store unavailable");

    const failed = await store.get("org-new");
    expect(failed?.state).toBe("failed");
    expect(failed?.steps.site_locale).toMatchObject({
      status: "failed",
      error: "settings store unavailable",
    });
    // The directory never reached `ready`: the public gate cannot serve a default-less tenant.
    expect(directory.upsert.mock.calls.map(([arg]) => arg.provisioningState)).toEqual([
      "in_progress",
    ]);

    // A retry re-runs the step; initialization is idempotent and the directory only flips ready after it.
    const done = await service.run("org-new");
    expect(done.state).toBe("ready");
    expect(done.steps.site_locale?.status).toBe("done");
    expect(directory.upsert.mock.calls.map(([arg]) => arg.provisioningState)).toEqual([
      "in_progress",
      "in_progress",
      "ready",
    ]);
  });

  it("fails closed for a legacy record with no stored default unless an explicit default already exists", async () => {
    const store = memoryStore();
    const directory = { upsert: vi.fn(async () => {}) };
    const initializer = vi.fn(
      async (_orgId: string, input: { defaultLocale: string | null; slug: string | null }) => {
        if (input.defaultLocale === null) {
          throw new Error("no stored site default and none configured");
        }
        return { defaultLocale: input.defaultLocale, initialized: true, slug: input.slug };
      },
    );
    const service = createTenantProvisioningService(
      store,
      directory,
      undefined,
      undefined,
      undefined,
      async () => ({ created: ["home"], present: [], conflicts: [], missing: [], productDocs: [] }),
      initializer,
    );

    await store.create({ ...input, defaultLocale: undefined });
    await expect(service.run("org-new")).rejects.toThrow("no stored site default");
    const row = await store.get("org-new");
    expect(row?.state).toBe("failed");
    expect(row?.steps.site_locale?.status).toBe("failed");
  });
});

describe("first-admin invite", () => {
  it("ensures the full catalog grant before touching the human, then records ORG_OWNER + project-role credentials and merges the step", async () => {
    const store = memoryStore();
    const directory = directoryPort();
    const order: string[] = [];
    const grantCalls: Array<{ orgId: string; roleKeys: readonly string[] }> = [];
    const credentials: Array<Record<string, unknown>> = [];

    // The step is the last thing the invite writes; record when it lands so ordering is asserted end to end.
    const mergeStep = store.mergeStep.bind(store);
    store.mergeStep = async (orgId, key, step) => {
      if (key === "invite" && step.status === "done") order.push("step:done");
      return mergeStep(orgId, key, step);
    };

    const provisioner = {
      ensureProjectGrant: vi.fn(async (orgId: string, roleKeys: readonly string[]) => {
        order.push("grant");
        grantCalls.push({ orgId, roleKeys });
      }),
      ensureFirstAdmin: vi.fn(async () => {
        order.push("human");
        return { userId: "owner-1" };
      }),
    };
    const service = createTenantProvisioningService(
      store,
      directory,
      provisioner as never,
      undefined,
      async (credential) => {
        order.push(`credential:${credential.roleKey}`);
        credentials.push(credential as unknown as Record<string, unknown>);
      },
      undefined,
      localeInitializer(),
    );

    await store.create(input);
    await store.mergeStep("org-new", "directory", { status: "done" });
    const after = await service.invite("org-new", "owner@example.test");

    // D6: the tenant grant carries the whole catalog and is ensured before the human is touched (the async
    // identity run may not have finished); then the human, its ORG_OWNER and project roles, audit, step.
    expect(grantCalls).toEqual([{ orgId: "org-new", roleKeys: EXPECTED_TENANT_CATALOG }]);
    expect(provisioner.ensureFirstAdmin).toHaveBeenCalledWith({
      orgId: "org-new",
      email: "owner@example.test",
    });
    expect(order).toEqual([
      "grant",
      "human",
      "credential:ORG_OWNER",
      "credential:admin",
      "credential:commerce:operator",
      "step:done",
    ]);
    // Credential audit: ORG_OWNER and the granted project roles (RFC §7.3) — one row per role, same account.
    expect(credentials).toEqual([
      {
        orgId: "org-new",
        accountId: "owner-1",
        accountName: "owner@example.test",
        roleKey: "ORG_OWNER",
      },
      {
        orgId: "org-new",
        accountId: "owner-1",
        accountName: "owner@example.test",
        roleKey: "admin",
      },
      {
        orgId: "org-new",
        accountId: "owner-1",
        accountName: "owner@example.test",
        roleKey: "commerce:operator",
      },
    ]);
    expect(after.steps.invite).toMatchObject({
      status: "done",
      detail: { userId: "owner-1", email: "owner@example.test" },
    });
    // Merged, not rewritten: another writer's step survives the invite.
    expect(after.steps.directory?.status).toBe("done");
  });

  it("fails the invite before touching the human when the tenant project grant cannot be ensured", async () => {
    const store = memoryStore();
    const directory = directoryPort();
    const provisioner = {
      ensureProjectGrant: vi.fn(async () => {
        throw new Error("grant ensure failed");
      }),
      ensureFirstAdmin: vi.fn(async () => ({ userId: "owner-1" })),
    };
    const recordCredential = vi.fn(async () => {});
    const service = createTenantProvisioningService(
      store,
      directory,
      provisioner as never,
      undefined,
      recordCredential,
      undefined,
      localeInitializer(),
    );

    await store.create(input);
    await expect(service.invite("org-new", "owner@example.test")).rejects.toThrow(
      "grant ensure failed",
    );

    // Failure ordering (RFC §9.3): no human is created and no credential is audited when the grant cannot be
    // ensured — the operator retries, and a role-less human is never left behind.
    expect(provisioner.ensureFirstAdmin).not.toHaveBeenCalled();
    expect(recordCredential).not.toHaveBeenCalled();
    const row = await store.get("org-new");
    expect(row).not.toBeNull();
    expect(row?.state).toBe("pending");
    expect(row?.steps.invite).toMatchObject({
      status: "failed",
      error: "grant ensure failed",
    });
    expect(row?.lastError).toContain("grant ensure failed");
  });

  it("records a failed invite and rethrows, leaving the tenant record in place", async () => {
    const store = memoryStore();
    const directory = directoryPort();
    const provisioner = {
      ensureProjectGrant: vi.fn(async () => {}),
      ensureFirstAdmin: vi.fn(async () => {
        throw new Error("IdP user create failed");
      }),
    };
    const recordCredential = vi.fn(async () => {});
    const service = createTenantProvisioningService(
      store,
      directory,
      provisioner as never,
      undefined,
      recordCredential,
      undefined,
      localeInitializer(),
    );

    await store.create(input);
    await expect(service.invite("org-new", "owner@example.test")).rejects.toThrow(
      "IdP user create failed",
    );
    const row = await store.get("org-new");
    expect(row).not.toBeNull();
    // The grant succeeded before the human failed, so it was called once; no credential was recorded.
    expect(provisioner.ensureProjectGrant).toHaveBeenCalledWith("org-new", EXPECTED_TENANT_CATALOG);
    expect(recordCredential).not.toHaveBeenCalled();
    expect(row?.steps.invite).toMatchObject({
      status: "failed",
      error: "IdP user create failed",
    });
    expect(row?.lastError).toContain("IdP user create failed");
    // The tenant itself is never rolled back for an invite failure.
    expect(row?.state).toBe("pending");
  });

  it("fails closed when the ORG_OWNER membership cannot be verified: no credential audit, failed step, rethrow", async () => {
    const store = memoryStore();
    const directory = directoryPort();
    const provisioner = {
      ensureProjectGrant: vi.fn(async () => {}),
      ensureFirstAdmin: vi.fn(async () => {
        // The adapter's exhaustion error (P2-1/F2): the member exists but its roles never became readable.
        throw new ServiceUnavailableError(
          "org member user-1 in org org-new exists (membership add answered Already-Exists) but its roles could not be read to add ORG_OWNER; retry the invite",
          { reason: "MEMBER_ROLES_UNVERIFIED", userId: "user-1", orgId: "org-new" },
        );
      }),
    };
    const recordCredential = vi.fn(async () => {});
    const service = createTenantProvisioningService(
      store,
      directory,
      provisioner as never,
      undefined,
      recordCredential,
      undefined,
      localeInitializer(),
    );

    await store.create(input);
    await expect(service.invite("org-new", "owner@example.test")).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      details: { reason: "MEMBER_ROLES_UNVERIFIED" },
    });

    // No success, no credential audit, no step `done`: the invite is failed and the caller can retry.
    expect(recordCredential).not.toHaveBeenCalled();
    const row = await store.get("org-new");
    expect(row?.steps.invite?.status).toBe("failed");
    expect(row?.steps.invite?.error).toContain("could not be read to add ORG_OWNER");
    expect(row?.lastError).toContain("could not be read to add ORG_OWNER");
    expect(row?.state).toBe("pending");
  });
});

/**
 * Review F3: the bootstrap password is passed once to ZITADEL's create call, and must never reach
 * `steps.invite.error` / `lastError` (and therefore never Postgres or the provisioning API) even when the
 * IdP/gateway reflects the request body in its error response. This drives the **real** adapter + service
 * with only the HTTP boundary stubbed.
 */
describe("first-admin invite never persists the bootstrap password", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.ZITADEL_ISSUER;
    delete process.env.ZITADEL_ADMIN_PAT;
    delete process.env.ZITADEL_PROJECT_ID;
  });

  it("redacts an echoing create error before writing the failed step and lastError", async () => {
    process.env.ZITADEL_ISSUER = "http://zitadel.test";
    process.env.ZITADEL_ADMIN_PAT = "test-pat";
    process.env.ZITADEL_PROJECT_ID = "test-project";
    const password = "echoed-secret-bootstrap-password";
    const requests: string[] = [];
    let createdGrant: {
      grantId: string;
      grantedOrgId: string;
      grantedRoleKeys: string[];
    } | null = null;
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        requests.push(`${method} ${url}`);
        // Grant ensure (runs first): roles, grant search, create.
        if (url.endsWith("/roles")) return json({});
        if (url.endsWith("/grants/_search")) {
          return json({ result: createdGrant ? [createdGrant] : [] });
        }
        if (url.endsWith("/grants") && method === "POST") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            grantedOrgId?: string;
            roleKeys?: string[];
          };
          createdGrant = {
            grantId: "grant-new",
            grantedOrgId: body.grantedOrgId ?? "",
            grantedRoleKeys: body.roleKeys ?? [],
          };
          return json({});
        }
        // Human: the create fails with a body that reflects the request (and its password).
        if (url.endsWith("/users/_search")) return json({ result: [] });
        if (url.endsWith("/v2/users/human")) {
          return json(
            {
              message: `AddHumanUser rejected password ${password}`,
              echo: { password: { password, changeRequired: false } },
            },
            500,
          );
        }
        return json({ message: `unexpected ${method} ${url}` }, 500);
      }),
    );

    const store = memoryStore();
    const service = createTenantProvisioningService(
      store,
      directoryPort(),
      createZitadelProvisioner({
        newPassword: () => password,
        roleGrantRetries: 1,
        roleGrantRetryMs: 0,
      }) as never,
      undefined,
      undefined,
      undefined,
      localeInitializer(),
    );
    await store.create(input);

    await expect(service.invite("org-new", "owner@example.test")).rejects.toThrow(
      /response body redacted/,
    );

    const row = await store.get("org-new");
    expect(row?.steps.invite?.status).toBe("failed");
    expect(row?.steps.invite?.error).toContain("response body redacted");
    expect(row?.steps.invite?.error).not.toContain(password);
    expect(row?.lastError).not.toContain(password);
    expect(JSON.stringify(row)).not.toContain(password);
    // Nothing past the failed create: no membership read/write, no project-role writer call (there is no
    // AuthorizationService HTTP call reachable here because `ensureFirstAdmin` never gets past the create).
    expect(requests.some((request) => request.includes("/orgs/me/members"))).toBe(false);
  });
});
