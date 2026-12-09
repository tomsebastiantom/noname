import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import { createTenantDirectoryPostgresStore } from "../../tenant-registry/adapters/postgres";
import { createTenantProvisioningStore } from "../provisioning/adapters/postgres";
import { createTenantProvisioningService } from "../provisioning/service";
import { createSignupPostgresStore, createSignupRateLimiter } from "./adapters/postgres";
import { createSignupService } from "./service";

/**
 * The signup flow against a **real Postgres**, including the tenant it creates.
 *
 * The unit tests prove the decisions; this file proves the two things only a database can:
 *
 *  1. the reservation is in the schema, not in the service — the partial unique indexes refuse a second live
 *     claim for an email or a slug, and release it once the row is `failed` with no tenant;
 *  2. the single-use token is one `UPDATE … WHERE verification_consumed_at is null`, so two concurrent
 *     verifications cannot both create a tenant.
 *
 * It also runs the **existing** provisioning pipeline behind the signup — same `createTenantProvisioningService`
 * the operator route uses, driven with a stub `ProvisionerPort` in place of ZITADEL (an external IdP is not
 * something a lane may call) — and ends at the state the UI polls for: `ready`, with a directory row that is
 * ready and a `tenant_provisioning` record whose steps are done.
 *
 * Skipped unless `DATABASE_URL` points at a database with `db:migrate` applied:
 *
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:30432/noname_l32_signup \
 *     pnpm vitest run packages/server/src/domains/tenant-registry/signup/flow.integration.test.ts
 */
const databaseUrl = process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);

describe.skipIf(!databaseUrl)("signup against a real database", () => {
  let db: Database;
  let store: ReturnType<typeof createSignupPostgresStore>;
  let limiter: ReturnType<typeof createSignupRateLimiter>;
  let directory: ReturnType<typeof createTenantDirectoryPostgresStore>;
  let provisioningStore: ReturnType<typeof createTenantProvisioningStore>;
  const orgIds: string[] = [];

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    store = createSignupPostgresStore(db);
    limiter = createSignupRateLimiter(db);
    directory = createTenantDirectoryPostgresStore(db, { listTenantSlugs: async () => [] });
    provisioningStore = createTenantProvisioningStore(db);
  });

  afterAll(async () => {
    // Scoped by this run: a cleanup failure cannot poison another lane's run, and nothing else is touched.
    await db.execute(`delete from tenant_signups where email like '%@${RUN}.test'`);
    await db.execute(`delete from signup_rate_limits where key like 'it-${RUN}%'`);
    for (const orgId of orgIds) {
      await db.execute(`delete from tenant_provisioning where org_id = '${orgId}'`);
      await db.execute(`delete from tenant_directory where org_id = '${orgId}'`);
    }
  });

  it("reserves an email and a slug once, and releases them when the claim dies", async () => {
    const email = `unique@${RUN}.test`;
    const created = await store.create({
      id: `signup-${RUN}-a`,
      email,
      slug: `unique-${RUN}`,
      verificationTokenHash: `hash-${RUN}-a`,
      verificationExpiresAt: new Date(Date.now() + 60_000),
      now: new Date(),
    });
    expect(created.status).toBe("pending_email");

    // The partial unique index, not a service check: a second live claim for either value is refused by Postgres.
    await expect(
      store.create({
        id: `signup-${RUN}-b`,
        email,
        slug: `other-${RUN}`,
        verificationTokenHash: `hash-${RUN}-b`,
        verificationExpiresAt: new Date(Date.now() + 60_000),
        now: new Date(),
      }),
    ).rejects.toThrow(/duplicate|unique/i);
    await expect(
      store.create({
        id: `signup-${RUN}-c`,
        email: `other@${RUN}.test`,
        slug: `unique-${RUN}`,
        verificationTokenHash: `hash-${RUN}-c`,
        verificationExpiresAt: new Date(Date.now() + 60_000),
        now: new Date(),
      }),
    ).rejects.toThrow(/duplicate|unique/i);

    // Expiring an unverified claim releases both: an abandoned signup must not hold a hostname forever.
    const released = await store.expireStale(new Date(Date.now() + 120_000));
    expect(released).toBeGreaterThanOrEqual(1);
    const after = await store.create({
      id: `signup-${RUN}-d`,
      email,
      slug: `unique-${RUN}`,
      verificationTokenHash: `hash-${RUN}-d`,
      verificationExpiresAt: new Date(Date.now() + 60_000),
      now: new Date(),
    });
    expect(after.slug).toBe(`unique-${RUN}`);
  });

  it("spends a verification token exactly once, even under two concurrent calls", async () => {
    const email = `once@${RUN}.test`;
    const row = await store.create({
      id: `signup-${RUN}-once`,
      email,
      slug: `once-${RUN}`,
      verificationTokenHash: `hash-once-${RUN}`,
      verificationExpiresAt: new Date(Date.now() + 60_000),
      now: new Date(),
    });

    const results = await Promise.all([
      store.consumeVerification({
        tokenHash: `hash-once-${RUN}`,
        statusTokenHash: `status-a-${RUN}`,
        now: new Date(),
      }),
      store.consumeVerification({
        tokenHash: `hash-once-${RUN}`,
        statusTokenHash: `status-b-${RUN}`,
        now: new Date(),
      }),
    ]);
    // Exactly one caller wins the CAS; the other gets null and reports an invalid link.
    expect(results.filter((result) => result !== null)).toHaveLength(1);
    const rowAfter = await store.get(row.id);
    expect(rowAfter?.verifiedAt).toBeInstanceOf(Date);
    expect(rowAfter?.verificationConsumedAt).toBeInstanceOf(Date);
    expect(rowAfter?.status).toBe("verified");
  });

  it("counts atomically per window and refuses past the limit", async () => {
    const now = new Date();
    const key = `it-${RUN}:probe`;
    const verdicts = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      verdicts.push(await limiter.hit({ key, limit: 3, windowMs: 60_000, now }));
    }
    expect(verdicts.map((verdict) => verdict.allowed)).toEqual([true, true, true, false]);
    expect(verdicts[3]?.retryAfterSeconds).toBeGreaterThan(0);
    // A later window is a different row: the previous window cannot exhaust the next one.
    const later = await limiter.hit({
      key,
      limit: 3,
      windowMs: 60_000,
      now: new Date(now.getTime() + 61_000),
    });
    expect(later.allowed).toBe(true);
  });

  it("runs the whole flow to a ready tenant through the existing provisioning pipeline", async () => {
    const email = `owner@${RUN}.test`;
    const slug = `flow-${RUN}`;
    const sent: Array<{ to: string; url: string }> = [];

    const provisioner = {
      ensureOrg: vi.fn(async (name: string) => {
        const orgId = `org-${name}`;
        orgIds.push(orgId);
        return { orgId, created: true };
      }),
      retireOrg: vi.fn(async () => ({ retired: true })),
      ensureHumanAdmin: vi.fn(async () => ({ userId: `user-${slug}` })),
      ensurePlatformOperator: vi.fn(async () => ({ userId: "platform-op" })),
      deactivateEvalAccount: vi.fn(async () => ({ deactivated: true })),
      ensureProjectGrant: vi.fn(async () => undefined),
      ensureEvalAccount: vi.fn(async () => ({ userId: `eval-${slug}` })),
    };
    const enqueued: string[] = [];
    const provisioning = createTenantProvisioningService(
      provisioningStore,
      {
        upsert: async (input) => {
          await directory.upsert({
            orgId: input.orgId,
            slug: input.slug,
            provisioningState: input.provisioningState,
          });
        },
        list: async () => [],
        setStatus: async () => undefined,
      },
      provisioner,
      async (orgId) => {
        enqueued.push(orgId);
      },
      undefined,
      async () => ({ created: [], present: [], conflicts: [], missing: [], productDocs: [] }),
    );

    const service = createSignupService({
      store,
      limiter,
      mail: {
        async sendVerification(input) {
          sent.push({ to: input.to, url: input.url });
          return { delivered: true };
        },
        async sendAlreadyRegistered() {
          return { delivered: true };
        },
      },
      provisioning: {
        async start(input) {
          const { record } = await provisioning.start(input);
          return { orgId: record.orgId, created: true };
        },
        invite: async (orgId, address) => {
          await provisioning.invite(orgId, address);
        },
        get: async (orgId) => {
          const record = await provisioning.get(orgId);
          return record ? { state: record.state, steps: record.steps } : null;
        },
      },
      urls: {
        verifyUrl: (token) => `https://platform.example.test/signup?token=${token}`,
        loginUrl: (value) => `https://${value}.example.test/login`,
      },
      slugTakenByTenant: async (value) => (await directory.findBySlug(value)) !== null,
      newId: () => `signup-${RUN}-flow`,
      now: () => new Date(),
    });

    await service.request({ email, slug, ip: "198.51.100.7" });
    const token = new URL(sent[0]?.url as string).searchParams.get("token") as string;

    const verified = await service.verify({ token, ip: "198.51.100.7" });
    expect(verified.status).toBe("provisioning");
    expect(verified.loginUrl).toBe(`https://${slug}.example.test/login`);
    // The queue owns the run: the request recorded intent and handed it over.
    expect(enqueued).toHaveLength(1);
    // The owner exists inside the new tenant's org, as ORG_OWNER, before anything is polled.
    expect(provisioner.ensureHumanAdmin).toHaveBeenCalledWith({ orgId: `org-${slug}`, email });

    // The provisioning run, as the worker would execute it.
    const record = await provisioning.run(`org-${slug}`);
    expect(record.state).toBe("ready");
    expect(record.steps.identity?.status).toBe("done");
    expect(record.steps.eval_account?.status).toBe("done");
    expect(record.steps.layouts?.status).toBe("done");

    // The poll reconciles that completion into the customer-visible status.
    const status = await service.status({ statusToken: verified.statusToken, ip: "198.51.100.7" });
    expect(status.status).toBe("ready");
    expect(status.failure).toBeNull();
    expect(status.steps).toEqual([
      { name: "directory", status: "done" },
      { name: "identity", status: "done" },
      { name: "eval_account", status: "done" },
      { name: "layouts", status: "done" },
      { name: "invite", status: "done" },
    ]);

    // And the tenant is real: the directory row a release wave reads is `ready`, so it can be selected.
    const entry = await directory.get(`org-${slug}`);
    expect(entry?.provisioningState).toBe("ready");
    expect(entry?.slug).toBe(slug);
  });
});
