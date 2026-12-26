import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import type { SiteSlugClaimer } from "../../../kernel/documents/ports";
import { createPostgresDocumentStorage } from "../../documents/adapters/postgres";
import { createSiteLocaleSettingsService } from "../../documents/services/locale-settings.service";
import { createTenantSettingsService } from "../../documents/services/tenant-settings.service";
import { createSiteDomainService } from "../../tenant/site-domain";
import { createTenantDirectoryPostgresStore } from "../../tenant-registry/adapters/postgres";
import { createTenantProvisioningStore } from "../provisioning/adapters/postgres";
import { invitedUserId } from "../provisioning/ports";
import { createTenantProvisioningService } from "../provisioning/service";
import { createSiteLocaleInitializer } from "../provisioning/site-locale";
import { createSignupPostgresStore, createSignupRateLimiter } from "./adapters/postgres";
import { createSignupService } from "./service";

/**
 * The signup flow against a **real Postgres**, including the tenant it creates.
 *
 * The unit tests prove the decisions; this file proves the things only a database can:
 *
 *  1. the reservation is in the schema, not in the service — the partial unique indexes refuse a second live claim
 *     for an email or a slug, and release it once the row is `failed` with no tenant;
 *  2. the CAS is single-use **and unexpired** (`verification_expires_at > now()`), so the 24 h the email promises is
 *     the database's rule; a stale link is a coded refusal, never a half-built tenant;
 *  3. the housekeeping sweep releases expired claims (including their token hash), deletes abandoned PII and retires
 *     stale polling tokens;
 *  4. `mergeStep` lets the owner invite and the queue's run write different keys of the same step map without one
 *     erasing the other — the defect this replaced was read-modify-write over a snapshot.
 *
 * It also runs the **existing** provisioning pipeline behind the signup — the same `createTenantProvisioningService`
 * and `createSiteLocaleInitializer` the operator route uses, driven with a stub `ProvisionerPort` in place of
 * ZITADEL (an external IdP is not something a lane may call) — and ends at the state the UI polls for: `ready`,
 * with a ready directory row, `tenant_settings.slug` + explicit default written, and `resolveStoreSlug` resolving
 * the slug to the new org (the walk defect: settings had `slug: null`, so the tenant was unreachable).
 *
 * The layout materializer is stubbed here (it is the documents domain's; `documents/services/layout-defaults.test.ts`
 * owns its creation). What this file asserts is the *step outcome*: `layouts: done`, and a `ready` directory row —
 * which is what the live walk then has to confirm end to end (a published `home` layout and a rendering storefront).
 *
 * Skipped unless `DATABASE_URL` points at a database with `db:migrate` applied:
 *
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:30432/noname_l32_r2 \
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
      await db.execute(`delete from documents where org_id = '${orgId}'`);
    }
  });

  /** A complete provisioning stack with the IdP replaced by a stub; nothing leaves the process. */
  function provisioningStack() {
    const documentStorage = createPostgresDocumentStorage(db);
    const tenantSettings = createTenantSettingsService(documentStorage);
    // Real site-domain claim chain over the real settings store + directory row: a slug claim must
    // match the directory, audit `tenant.slug.changed`, purge `slug:<new>` and sync the projection.
    const purged: string[] = [];
    const audits: Array<{ action: string; metadata?: Record<string, unknown> }> = [];
    const siteDirectory = {
      get: async (orgId: string) => {
        const entry = await directory.get(orgId);
        return entry ? { orgId: entry.orgId, slug: entry.slug } : null;
      },
      upsert: async (input: { orgId: string; slug: string }) => {
        await directory.upsert({ orgId: input.orgId, slug: input.slug });
        return input;
      },
    };
    const siteDomain = createSiteDomainService({
      settings: tenantSettings,
      audit: {
        async audit(input) {
          audits.push({
            action: input.action,
            ...(input.metadata ? { metadata: input.metadata as Record<string, unknown> } : {}),
          });
          return input;
        },
        async listAudit() {
          return [];
        },
      },
      cache: {
        assertReady: () => undefined,
        purge: async (slugs) => {
          purged.push(...slugs.map((slug) => `slug:${slug}`));
          return slugs.map((slug) => `slug:${slug}`);
        },
      },
      directory: siteDirectory,
    });
    const claimSlug: SiteSlugClaimer = async (input) => {
      const changed = await siteDomain.claim({
        orgId: input.orgId,
        actorOrgId: input.orgId,
        slug: input.slug,
        actorId: input.actor.actorId,
        actorType: input.actor.actorType,
        via: input.actor.via,
        ...(input.patch ? { patch: input.patch } : {}),
      });
      return { settings: changed.settings };
    };
    const siteLocales = createSiteLocaleSettingsService(documentStorage, tenantSettings, {
      claimSlug,
    });
    const provisioner = {
      ensureOrg: vi.fn(async (name: string) => {
        const orgId = `org-${name}`;
        if (!orgIds.includes(orgId)) orgIds.push(orgId);
        return { orgId, created: true };
      }),
      retireOrg: vi.fn(async () => ({ retired: true })),
      // L89: first admin is created ACTIVE and granted ORG_OWNER + project roles inside the provisioner.
      ensureActiveHumanAdmin: vi.fn(async () => ({ userId: "owner-user" })),
      ensureFirstAdmin: vi.fn(async () => ({ userId: "owner-user" })),
      ensurePlatformOperator: vi.fn(async () => ({ userId: "platform-op" })),
      deactivateEvalAccount: vi.fn(async () => ({ deactivated: true })),
      ensureProjectGrant: vi.fn(async () => undefined),
      ensureEvalAccount: vi.fn(async () => ({ userId: "eval-user" })),
    };
    const enqueued: string[] = [];
    const service = createTenantProvisioningService(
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
      // Stubbed on purpose (see the file comment): the documents domain owns materializing `home`.
      async () => ({ created: ["home"], present: [], conflicts: [], missing: [], productDocs: [] }),
      // The real site-init adapter over the real locale service: writes the slug + explicit default in
      // one settings upsert (or fails the run), so the final org is resolvable and servable.
      createSiteLocaleInitializer(siteLocales),
    );
    return { provisioning: service, provisioner, enqueued, tenantSettings, purged, audits };
  }

  function signupService(stack: ReturnType<typeof provisioningStack>, now: () => Date) {
    const sent: Array<{ to: string; url: string }> = [];
    const ownerSent: Array<{
      orgId: string;
      userId: string;
      to: string;
      slug: string;
      url: string;
    }> = [];
    const service = createSignupService({
      store,
      limiter,
      mail: {
        async sendVerification(input) {
          sent.push({ to: input.to, url: input.url });
          return { queued: true };
        },
        async sendAlreadyRegistered() {
          return { queued: true };
        },
      },
      ownerLink: {
        async issue(input) {
          return {
            url: `https://${input.slug}.example.test/login?userID=${input.userId}&code=CODE123&orgID=${input.orgId}&redirect=%2Fadmin`,
          };
        },
      },
      ownerMail: {
        async send(input) {
          ownerSent.push(input);
          return { queued: true };
        },
      },
      provisioning: {
        async start(input) {
          const { record } = await stack.provisioning.start(input);
          return { orgId: record.orgId, created: true };
        },
        /**
         * What composition does with a queue: hand the existing record back for another run. Here it runs inline,
         * which is the same `service.run` the worker calls.
         */
        async resume(orgId) {
          await stack.provisioning.run(orgId);
        },
        invite: async (orgId, address) => {
          const record = await stack.provisioning.invite(orgId, address);
          return { userId: invitedUserId(record) ?? null };
        },
        get: async (orgId) => {
          const record = await stack.provisioning.get(orgId);
          return record
            ? {
                state: record.state,
                steps: record.steps,
                updatedAt: record.updatedAt.toISOString(),
                attempts: record.attempts,
              }
            : null;
        },
      },
      urls: {
        verifyUrl: (token) => `https://platform.example.test/signup?token=${token}`,
        loginUrl: (value) => `https://${value}.example.test/login?redirect=%2Fadmin`,
      },
      slugTakenByTenant: async (value) => (await directory.findBySlug(value)) !== null,
      newId: () => `signup-${RUN}-${randomUUID().slice(0, 6)}`,
      now,
    });
    return { service, sent, ownerSent };
  }

  it("reserves an email and a slug once, and releases them when the claim dies", async () => {
    const email = `unique@${RUN}.test`;
    const created = await store.create({
      id: `signup-${RUN}-a`,
      email,
      slug: `unique-${RUN}`,
      defaultLocale: "en-US",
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
        defaultLocale: "en-US",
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
        defaultLocale: "en-US",
        verificationTokenHash: `hash-${RUN}-c`,
        verificationExpiresAt: new Date(Date.now() + 60_000),
        now: new Date(),
      }),
    ).rejects.toThrow(/duplicate|unique/i);

    // The sweep expires the unverified claim: the reservation is released **and** the token hash is gone.
    const swept = await store.sweep(new Date(Date.now() + 120_000));
    expect(swept.expired).toBeGreaterThanOrEqual(1);
    expect((await store.get(created.id))?.verificationTokenHash).toBeNull();
    const after = await store.create({
      id: `signup-${RUN}-d`,
      email,
      slug: `unique-${RUN}`,
      defaultLocale: "en-US",
      verificationTokenHash: `hash-${RUN}-d`,
      verificationExpiresAt: new Date(Date.now() + 60_000),
      now: new Date(),
    });
    expect(after.slug).toBe(`unique-${RUN}`);
  });

  it("spends a verification token exactly once, even under two concurrent calls", async () => {
    const row = await store.create({
      id: `signup-${RUN}-once`,
      email: `once@${RUN}.test`,
      slug: `once-${RUN}`,
      defaultLocale: "en-US",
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
    expect(results.filter((result) => result !== null)).toHaveLength(1);
    const rowAfter = await store.get(row.id);
    expect(rowAfter?.verifiedAt).toBeInstanceOf(Date);
    expect(rowAfter?.status).toBe("verified");
  });

  /** P1-1, the database half: the window is a predicate, so an expired token cannot be consumed at all. */
  it("refuses an expired token at the CAS, with no row change", async () => {
    const row = await store.create({
      id: `signup-${RUN}-stale`,
      email: `stale@${RUN}.test`,
      slug: `stale-${RUN}`,
      defaultLocale: "en-US",
      verificationTokenHash: `hash-stale-${RUN}`,
      verificationExpiresAt: new Date("2026-12-01T00:00:00Z"),
      now: new Date("2026-11-30T00:00:00Z"),
    });
    const consumed = await store.consumeVerification({
      tokenHash: `hash-stale-${RUN}`,
      statusTokenHash: `status-stale-${RUN}`,
      now: new Date("2026-12-02T00:00:00Z"),
    });
    expect(consumed).toBeNull();
    const untouched = await store.get(row.id);
    expect(untouched?.verifiedAt).toBeNull();
    expect(untouched?.verificationConsumedAt).toBeNull();
  });

  it("counts atomically per window and refuses past the limit", async () => {
    const now = new Date();
    const key = `it-${RUN}:probe`;
    const verdicts = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      verdicts.push(await limiter.hit({ key, limit: 3, windowMs: 60_000, now }));
    }
    expect(verdicts.map((verdict) => verdict.allowed)).toEqual([true, true, true, false]);
    const later = await limiter.hit({
      key,
      limit: 3,
      windowMs: 60_000,
      now: new Date(now.getTime() + 61_000),
    });
    expect(later.allowed).toBe(true);
  });

  /** P2-6: two writers, one step map. The merge keeps both keys; the old read-modify-write dropped one. */
  it("merges a step written by the invite without losing the run's steps", async () => {
    const stack = provisioningStack();
    const slug = `merge-${RUN}`;
    await stack.provisioning.start({
      slug,
      defaultLocale: "en-US",
      idempotencyKey: `merge:${RUN}`,
      requestedBy: "test",
    });
    const orgId = `org-${slug}`;
    await stack.provisioning.run(orgId);
    const before = await stack.provisioning.get(orgId);
    expect(before?.state).toBe("ready");

    // The invite arrives after the run, holding a snapshot from before it: a whole-map write would erase the run.
    const stale = await provisioningStore.get(orgId);
    await provisioningStore.mergeStep(orgId, "invite", {
      status: "done",
      at: new Date().toISOString(),
    });
    const after = await provisioningStore.get(orgId);
    expect(after?.steps.invite?.status).toBe("done");
    expect(after?.steps.layouts?.status).toBe("done");
    expect(after?.steps.identity?.status).toBe("done");
    // And the stale snapshot really was stale — this is the state that used to be written back wholesale.
    expect(stale?.steps.invite).toBeUndefined();
  });

  it("runs the whole flow to a ready tenant, survives a failed run on retry, and re-invites the owner", async () => {
    const stack = provisioningStack();
    const clock = { at: new Date() };
    const { service, sent, ownerSent } = signupService(stack, () => clock.at);
    const email = `owner@${RUN}.test`;
    const slug = `flow-${RUN}`;

    await service.request({ email, slug, defaultLocale: "fr-CA", address: "198.51.100.7" });
    const token = new URL(sent[0]?.url as string).searchParams.get("token") as string;

    const verified = await service.verify({ token, address: "198.51.100.7" });
    expect(verified.status).toBe("provisioning");
    expect(verified.loginUrl).toBe(`https://${slug}.example.test/login?redirect=%2Fadmin`);
    // The queue owns the run: the request recorded intent and handed it over.
    expect(stack.enqueued).toHaveLength(1);
    // Signup owner gets the branded set-password link after the invite, with the /admin redirect (RFC §6.3).
    expect(ownerSent).toEqual([
      {
        orgId: `org-${slug}`,
        userId: "owner-user",
        to: email,
        slug,
        url: `https://${slug}.example.test/login?userID=owner-user&code=CODE123&orgID=org-${slug}&redirect=%2Fadmin`,
      },
    ]);
    expect(stack.provisioner.ensureFirstAdmin).toHaveBeenCalledWith({
      orgId: `org-${slug}`,
      email,
    });

    // The provisioning run, as the worker would execute it.
    clock.at = new Date(clock.at.getTime() + 5_000);
    const record = await stack.provisioning.run(`org-${slug}`);
    expect(record.state).toBe("ready");
    expect(record.steps.layouts?.status).toBe("done");
    expect(record.defaultLocale).toBe("fr-CA");
    expect(record.steps.site_locale).toMatchObject({
      status: "done",
      detail: { defaultLocale: "fr-CA", slug, initialized: true },
    });
    // The site-init step wrote the public identity and default in the same settings row: the tenant
    // is resolvable by hostname (the walk defect was `tenant_settings.slug = null`) and servable.
    expect(await stack.tenantSettings.resolveStoreSlug(slug)).toBe(`org-${slug}`);
    const saved = await stack.tenantSettings.getFresh?.(`org-${slug}`);
    expect(saved).toMatchObject({
      slug,
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });
    // The slug was claimed through the site-domain chain, so a pre-claim negative cache is purged and
    // the claim is audited with previousSlug:null; the directory row already held the slug (matched).
    expect(stack.purged).toContain(`slug:${slug}`);
    const slugAudits = stack.audits.filter((entry) => entry.action === "tenant.slug.changed");
    expect(slugAudits).toHaveLength(1);
    expect(slugAudits[0]?.metadata).toMatchObject({ previousSlug: null, slug });

    const status = await service.status({ statusToken: verified.statusToken });
    expect(status.status).toBe("ready");
    expect(status.loginUrl).toBe(`https://${slug}.example.test/login?redirect=%2Fadmin`);
    expect(status.failure).toBeNull();
    expect(status.steps).toEqual([
      { name: "directory", status: "done" },
      { name: "identity", status: "done" },
      { name: "eval_account", status: "done" },
      { name: "layouts", status: "done" },
      { name: "site_locale", status: "done" },
      { name: "notification_templates", status: "unknown" },
      { name: "invite", status: "done" },
    ]);
    const entry = await directory.get(`org-${slug}`);
    expect(entry?.provisioningState).toBe("ready");

    // Now the failure the retry endpoint exists for: the run failed, the invite never completed.
    await provisioningStore.update(`org-${slug}`, {
      state: "failed",
      steps: {
        ...(await provisioningStore.get(`org-${slug}`))?.steps,
        invite: { status: "pending" },
      },
      lastError: "identity failed",
    });
    await store.update((await store.findLiveByEmail(email))?.id as string, {
      status: "failed",
      failureCode: "provisioning_failed",
    });
    const failed = await service.status({ statusToken: verified.statusToken });
    expect(failed).toMatchObject({ status: "failed", failure: "provisioning_failed" });

    // Retry: the failed record is resumed (`start` alone would do nothing for it) and the owner is re-invited.
    const resumed = await service.retry({
      statusToken: verified.statusToken,
      address: "198.51.100.7",
    });
    expect(resumed.status).toBe("ready");
    const afterRetry = await provisioningStore.get(`org-${slug}`);
    expect(afterRetry?.steps.invite?.status).toBe("done");
    expect(afterRetry?.state).toBe("ready");
    // Retry is idempotent for site-init: the configured default and stored slug are never overwritten.
    expect(afterRetry?.steps.site_locale).toMatchObject({
      status: "done",
      detail: { defaultLocale: "fr-CA", slug, initialized: false },
    });
    expect(await stack.tenantSettings.resolveStoreSlug(slug)).toBe(`org-${slug}`);
    expect(await stack.tenantSettings.getFresh?.(`org-${slug}`)).toMatchObject({
      slug,
      defaultLocale: "fr-CA",
    });
    // Retry re-converges (re-purges `slug:<new>`) without inventing a second slug-change audit.
    expect(stack.purged.filter((key) => key === `slug:${slug}`).length).toBeGreaterThanOrEqual(2);
    expect(stack.audits.filter((entry) => entry.action === "tenant.slug.changed")).toHaveLength(1);
  });
});
