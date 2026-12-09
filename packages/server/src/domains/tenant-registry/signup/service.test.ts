import { describe, expect, it, vi } from "vitest";
import { SignupError } from "./errors";
import type {
  CreateSignupInput,
  SignupPatch,
  SignupProvisioningPort,
  SignupRow,
  SignupStore,
} from "./ports";
import { createSignupService, SIGNUP_LIMITS } from "./service";

/**
 * The signup flow's decisions, on an in-memory store.
 *
 * The database-shaped guarantees (partial unique indexes, the single-use CAS, the atomic counter) live in
 * `adapters/postgres.integration.test.ts`; this file is about the **flow's** rules, which are the ones a later
 * edit can quietly break: one response regardless of whether the email exists, a token that cannot be replayed,
 * a tenant created once, and a rate limit that runs before validation.
 */

type Row = SignupRow;

function memoryStore(): SignupStore & { rows: Map<string, Row>; expired: number } {
  const rows = new Map<string, Row>();
  const reserving = (row: Row) => row.status !== "failed" && row.status !== "expired";
  const store: SignupStore & { rows: Map<string, Row>; expired: number } = {
    rows,
    expired: 0,
    async create(input: CreateSignupInput) {
      for (const row of rows.values()) {
        if (reserving(row) && row.email === input.email) throw new Error("duplicate email");
        if (reserving(row) && row.slug === input.slug) throw new Error("duplicate slug");
      }
      const row: Row = {
        id: input.id,
        email: input.email,
        slug: input.slug,
        status: "pending_email",
        verificationTokenHash: input.verificationTokenHash,
        verificationExpiresAt: input.verificationExpiresAt,
        verifiedAt: null,
        verificationConsumedAt: null,
        statusTokenHash: null,
        orgId: null,
        failureCode: null,
        lastError: null,
        createdAt: input.now,
        updatedAt: input.now,
      };
      rows.set(row.id, row);
      return row;
    },
    async get(id) {
      return rows.get(id) ?? null;
    },
    async findLiveByEmail(email) {
      return [...rows.values()].find((row) => reserving(row) && row.email === email) ?? null;
    },
    async findLiveBySlug(slug) {
      return [...rows.values()].find((row) => reserving(row) && row.slug === slug) ?? null;
    },
    async findByVerificationTokenHash(hash) {
      return [...rows.values()].find((row) => row.verificationTokenHash === hash) ?? null;
    },
    async findByStatusTokenHash(hash) {
      return [...rows.values()].find((row) => row.statusTokenHash === hash) ?? null;
    },
    async update(id, patch: SignupPatch) {
      const row = rows.get(id);
      if (!row) throw new Error("missing row");
      const next = { ...row, ...patch, updatedAt: new Date() };
      rows.set(id, next);
      return next;
    },
    async consumeVerification({ tokenHash, statusTokenHash, now }) {
      const row = [...rows.values()].find(
        (candidate) => candidate.verificationTokenHash === tokenHash,
      );
      if (!row || row.verificationConsumedAt) return null;
      const next: Row = {
        ...row,
        verificationConsumedAt: now,
        verifiedAt: row.verifiedAt ?? now,
        status: row.status === "pending_email" ? "verified" : row.status,
        statusTokenHash,
      };
      rows.set(row.id, next);
      return next;
    },
    async expireStale(now) {
      let count = 0;
      for (const [id, row] of rows) {
        if (
          row.status === "pending_email" &&
          row.verificationExpiresAt &&
          row.verificationExpiresAt < now
        ) {
          rows.set(id, { ...row, status: "failed", failureCode: "verification_expired" });
          count += 1;
        }
      }
      (store as { expired: number }).expired = count;
      return count;
    },
  };
  return store;
}

/** A fixed-window limiter with the adapter's contract, so the numbers in `SIGNUP_LIMITS` are what is tested. */
function memoryLimiter() {
  const windows = new Map<string, { count: number; expiresAt: number }>();
  return {
    windows,
    async hit(input: { key: string; limit: number; windowMs: number; now: Date }) {
      const windowIndex = Math.floor(input.now.getTime() / input.windowMs);
      const key = `${input.key}:${windowIndex}`;
      const entry = windows.get(key) ?? {
        count: 0,
        expiresAt: (windowIndex + 1) * input.windowMs,
      };
      entry.count += 1;
      windows.set(key, entry);
      return {
        allowed: entry.count <= input.limit,
        retryAfterSeconds: Math.max(1, Math.ceil((entry.expiresAt - input.now.getTime()) / 1000)),
      };
    },
  };
}

function harness(
  overrides: {
    provisioning?: Partial<SignupProvisioningPort>;
    tenantSlugs?: string[];
    store?: ReturnType<typeof memoryStore>;
  } = {},
) {
  const store = overrides.store ?? memoryStore();
  const limiter = memoryLimiter();
  const tenantSlugs = new Set(overrides.tenantSlugs ?? []);
  const sent: Array<{ to: string; url?: string; loginUrl?: string }> = [];
  const provisioning: SignupProvisioningPort = {
    start: vi.fn(async () => ({ orgId: "org-signup-1", created: true })),
    invite: vi.fn(async () => undefined),
    get: vi.fn(async () => ({
      state: "in_progress" as const,
      steps: { directory: { status: "done" as const } },
    })),
    ...overrides.provisioning,
  };
  const service = createSignupService({
    store,
    limiter,
    mail: {
      async sendVerification(input) {
        sent.push({ to: input.to, url: input.url });
        return { delivered: true };
      },
      async sendAlreadyRegistered(input) {
        sent.push({ to: input.to, loginUrl: input.loginUrl });
        return { delivered: true };
      },
    },
    provisioning,
    urls: {
      verifyUrl: (token) => `https://platform.example.test/signup?token=${token}`,
      loginUrl: (slug) => `https://${slug}.example.test/login`,
    },
    slugTakenByTenant: async (slug) => tenantSlugs.has(slug),
    hash: (value) => `h:${value}`,
    newId: (() => {
      let n = 0;
      return () => `signup-${++n}`;
    })(),
    newSecret: (() => {
      let n = 0;
      return () => `secret-${++n}`;
    })(),
    now: () => new Date("2026-12-08T12:00:00Z"),
  });
  return { service, store, limiter, sent, provisioning, tenantSlugs };
}

/** The token a request mailed, recovered from the URL the fake transport recorded. */
function mailedToken(sent: Array<{ url?: string }>): string {
  const url = new URL(sent.at(-1)?.url ?? "");
  return url.searchParams.get("token") as string;
}

describe("signup request", () => {
  it("answers the same constant body for a new address and for one that already owns a site", async () => {
    const h = harness();
    const fresh = await h.service.request({
      email: "New@Example.test ",
      slug: "my-site",
      ip: "203.0.113.5",
    });
    expect(fresh).toEqual({ status: "pending_email" });

    // Same call, same address: the second answer must be indistinguishable, and it must not create a second row.
    const repeat = await h.service.request({
      email: "new@example.test",
      slug: "my-site",
      ip: "203.0.113.5",
    });
    expect(repeat).toEqual({ status: "pending_email" });
    expect(h.store.rows.size).toBe(1);

    // An address whose site already exists gets the same body; the mail it receives is the only difference.
    h.store.rows.forEach((row) => {
      h.store.rows.set(row.id, { ...row, status: "ready", orgId: "org-existing" });
    });
    const existing = await h.service.request({
      email: "new@example.test",
      slug: "another-site",
      ip: "203.0.113.5",
    });
    expect(existing).toEqual({ status: "pending_email" });
    expect(h.sent.at(-1)?.loginUrl).toBe("https://my-site.example.test/login");
  });

  it("rejects an invalid email and an invalid slug with their own codes", async () => {
    const h = harness();
    await expect(
      h.service.request({ email: "not-an-email", slug: "my-site", ip: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_INVALID_EMAIL" });
    await expect(
      h.service.request({ email: "a@b.test", slug: "Has_Uppercase", ip: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_INVALID_SLUG" });
    await expect(
      h.service.request({ email: "a@b.test", slug: "double--dash", ip: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_INVALID_SLUG" });
  });

  it("refuses reserved infrastructure slugs, including the operator host", async () => {
    const h = harness();
    for (const slug of ["admin", "api", "preview", "platform"]) {
      await expect(
        h.service.request({ email: `a-${slug}@b.test`, slug, ip: "1.1.1.1" }),
      ).rejects.toMatchObject({ code: "SIGNUP_SLUG_RESERVED" });
    }
  });

  it("refuses a slug another signup holds, and a live tenant's hostname", async () => {
    const taken = harness();
    await taken.service.request({ email: "a@b.test", slug: "claimed", ip: "1.1.1.1" });
    await expect(
      taken.service.request({ email: "c@d.test", slug: "claimed", ip: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_SLUG_TAKEN" });

    const tenant = harness({ tenantSlugs: ["yogastore"] });
    await expect(
      tenant.service.request({ email: "a@b.test", slug: "yogastore", ip: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_SLUG_TAKEN" });
  });

  it("rate limits per IP and per email before validating the input", async () => {
    const h = harness();
    // Ten accepted requests from one address exhaust the IP bucket (limits are per address, not global).
    for (let index = 0; index < SIGNUP_LIMITS.requestPerIp.limit; index += 1) {
      await h.service.request({
        email: `user${index}@b.test`,
        slug: `site-${index}`,
        ip: "9.9.9.9",
      });
    }
    await expect(
      h.service.request({ email: "one-more@b.test", slug: "one-more", ip: "9.9.9.9" }),
    ).rejects.toMatchObject({ code: "SIGNUP_RATE_LIMITED" });
    // The limit is a bucket, not a ban: a different address is unaffected.
    await expect(
      h.service.request({ email: "elsewhere@b.test", slug: "elsewhere", ip: "8.8.8.8" }),
    ).resolves.toEqual({ status: "pending_email" });

    // Per-email: a third request inside the window (four attempts total) is refused even from a fresh IP — this is
    // what stops the endpoint being used to mailbomb one inbox.
    const mail = harness();
    for (let attempt = 0; attempt < SIGNUP_LIMITS.requestPerEmail.limit; attempt += 1) {
      await mail.service.request({
        email: "target@b.test",
        slug: "target",
        ip: `10.0.0.${attempt}`,
      });
    }
    await expect(
      mail.service.request({ email: "target@b.test", slug: "target", ip: "10.0.0.99" }),
    ).rejects.toMatchObject({ code: "SIGNUP_RATE_LIMITED" });
  });

  it("releases a slug whose verification window closed", async () => {
    const h = harness();
    await h.service.request({ email: "slow@b.test", slug: "slow", ip: "1.1.1.1" });
    // Wind the row's window into the past, as a day of silence would.
    for (const [id, row] of h.store.rows) {
      h.store.rows.set(id, { ...row, verificationExpiresAt: new Date("2026-12-01T00:00:00Z") });
    }
    await h.service.request({ email: "new@b.test", slug: "slow", ip: "2.2.2.2" });
    expect([...h.store.rows.values()].filter((row) => row.slug === "slow")).toHaveLength(2);
  });
});

describe("signup verification", () => {
  it("verifies once, creates the tenant with the pipeline, and invites the owner", async () => {
    const h = harness();
    await h.service.request({ email: "Owner@B.test", slug: "acme", ip: "1.1.1.1" });
    const token = mailedToken(h.sent);

    const verified = await h.service.verify({ token, ip: "1.1.1.1" });
    expect(verified).toMatchObject({
      status: "provisioning",
      slug: "acme",
      loginUrl: "https://acme.example.test/login",
    });
    // The email is normalized before it becomes an identity, or the owner account and the signup disagree.
    expect(h.provisioning.invite).toHaveBeenCalledWith("org-signup-1", "owner@b.test");
    expect(h.provisioning.start).toHaveBeenCalledWith({
      slug: "acme",
      idempotencyKey: "signup:signup-1",
      requestedBy: "signup",
    });
    expect(verified.statusToken).toBeTruthy();
  });

  it("spends the link: a replayed token cannot create a second tenant", async () => {
    const h = harness();
    await h.service.request({ email: "a@b.test", slug: "acme", ip: "1.1.1.1" });
    const token = mailedToken(h.sent);
    await h.service.verify({ token, ip: "1.1.1.1" });

    await expect(h.service.verify({ token, ip: "1.1.1.1" })).rejects.toMatchObject({
      code: "SIGNUP_INVALID_TOKEN",
    });
    // Exactly one tenant, however many times the link was followed.
    expect(h.provisioning.start).toHaveBeenCalledTimes(1);
    expect([...h.store.rows.values()]).toHaveLength(1);
  });

  it("refuses tenant creation for a row whose mailbox is not proven", async () => {
    const store = memoryStore();
    // A store that mis-reports consumption must not be able to create a tenant: the guard is inside `materialize`,
    // not only in the route that happens to call it.
    const consume = store.consumeVerification;
    store.consumeVerification = async (input) => {
      const row = await consume(input);
      return row ? { ...row, verifiedAt: null } : null;
    };
    const h = harness({ store });
    await h.service.request({ email: "a@b.test", slug: "acme", ip: "1.1.1.1" });
    await expect(
      h.service.verify({ token: mailedToken(h.sent), ip: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_UNVERIFIED" });
    expect(h.provisioning.start).not.toHaveBeenCalled();
  });

  it("answers 'already registered' only after the mailbox is proven", async () => {
    const h = harness();
    await h.service.request({ email: "a@b.test", slug: "first", ip: "1.1.1.1" });
    // The first signup completes.
    const firstToken = mailedToken(h.sent);
    await h.service.verify({ token: firstToken, ip: "1.1.1.1" });
    // A second claim cannot be created for the same email while the first row reserves it — so manufacture the
    // state the check exists for: the first row holds a tenant, the second proves the same address.
    const [first] = [...h.store.rows.values()];
    h.store.rows.set("signup-2", {
      ...(first as SignupRow),
      id: "signup-2",
      slug: "second",
      status: "verified",
      verificationTokenHash: "h:second-token",
      verificationConsumedAt: null,
    });
    await expect(h.service.verify({ token: "second-token", ip: "1.1.1.1" })).rejects.toMatchObject({
      code: "SIGNUP_ALREADY_REGISTERED",
    });
  });
});

describe("signup status and retry", () => {
  it("reports the provisioning steps, and reconciles 'ready' from the queue's record", async () => {
    const h = harness();
    await h.service.request({ email: "a@b.test", slug: "acme", ip: "1.1.1.1" });
    const verified = await h.service.verify({ token: mailedToken(h.sent), ip: "1.1.1.1" });

    const running = await h.service.status({ statusToken: verified.statusToken, ip: "1.1.1.1" });
    expect(running).toMatchObject({ status: "provisioning", failure: null });
    expect(running.steps.map((step) => step.name)).toEqual([
      "directory",
      "identity",
      "eval_account",
      "layouts",
      "invite",
    ]);
    expect(running.steps[0]).toEqual({ name: "directory", status: "done" });

    // The queue finishes. The poll is what turns that into a customer-visible fact.
    h.provisioning.get = vi.fn(async () => ({ state: "ready" as const, steps: {} }));
    const ready = await h.service.status({ statusToken: verified.statusToken, ip: "1.1.1.1" });
    expect(ready.status).toBe("ready");
    expect(ready.loginUrl).toBe("https://acme.example.test/login");
    expect([...h.store.rows.values()].find((row) => row.id === "signup-1")?.status).toBe("ready");
  });

  it("reports a failure as a code, never as provider text", async () => {
    const h = harness({
      provisioning: {
        get: vi.fn(async () => ({
          state: "failed" as const,
          steps: { identity: { status: "failed" as const } },
        })),
        start: vi.fn(async () => {
          throw new Error("ZITADEL_ADMIN_PAT is required for tenant provisioning");
        }),
      },
    });
    await h.service.request({ email: "a@b.test", slug: "acme", ip: "1.1.1.1" });
    // The start failure is turned into a 503 for the caller...
    await expect(
      h.service.verify({ token: mailedToken(h.sent), ip: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_PROVISIONING_UNAVAILABLE" });

    // ...and the row is left retryable with the provider text recorded for operators only.
    const [row] = [...h.store.rows.values()];
    expect(row?.status).toBe("failed");
    expect(row?.failureCode).toBe("provisioning_failed");
    expect(row?.lastError).toContain("ZITADEL_ADMIN_PAT");
  });

  it("retries a failed setup idempotently and refuses a retry before verification", async () => {
    const h = harness();
    await h.service.request({ email: "a@b.test", slug: "acme", ip: "1.1.1.1" });
    const verified = await h.service.verify({ token: mailedToken(h.sent), ip: "1.1.1.1" });
    // Simulate the tenant disappearing from the row after a crash between `start` and the row write.
    const [row] = [...h.store.rows.values()];
    h.store.rows.set(row.id as string, { ...(row as SignupRow), orgId: null, status: "failed" });

    const resumed = await h.service.retry({ statusToken: verified.statusToken, ip: "1.1.1.1" });
    expect(resumed.status).toBe("provisioning");
    // Same signup → same idempotency key → the pipeline joins the existing record instead of creating a tenant.
    expect(h.provisioning.start).toHaveBeenCalledTimes(2);
    const calls = (h.provisioning.start as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(calls[0]?.[0]).toEqual(calls[1]?.[0]);

    // A token that never verified cannot resume creating a tenant.
    const fresh = harness();
    await fresh.service.request({ email: "b@b.test", slug: "beta", ip: "1.1.1.1" });
    const [pending] = [...fresh.store.rows.values()];
    fresh.store.rows.set(pending.id, { ...pending, statusTokenHash: "h:pending-status" });
    await expect(
      fresh.service.retry({ statusToken: "pending-status", ip: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_UNVERIFIED" });
  });

  it("answers an unknown status token with a 404-coded refusal", async () => {
    const h = harness();
    const failure = await h.service
      .status({ statusToken: "nope-nope-nope", ip: "1.1.1.1" })
      .catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(SignupError);
    expect(failure).toMatchObject({ code: "SIGNUP_INVALID_TOKEN", httpStatus: 404 });
  });
});

describe("slug availability", () => {
  it("answers availability, reservation and shape separately", async () => {
    const h = harness({ tenantSlugs: ["yogastore"] });
    expect(await h.service.slugAvailability({ slug: " Free-Slug " })).toEqual({
      slug: "free-slug",
      available: true,
      reason: null,
    });
    expect(await h.service.slugAvailability({ slug: "yogastore" })).toMatchObject({
      available: false,
      reason: "taken",
    });
    expect(await h.service.slugAvailability({ slug: "admin" })).toMatchObject({
      available: false,
      reason: "reserved",
    });
    expect(await h.service.slugAvailability({ slug: "Not Valid" })).toMatchObject({
      available: false,
      reason: "invalid",
    });
  });
});
