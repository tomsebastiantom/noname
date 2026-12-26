import { describe, expect, it, vi } from "vitest";
import { SignupError } from "./errors";
import type {
  CreateSignupInput,
  ProvisioningProgress,
  SignupPatch,
  SignupProvisioningPort,
  SignupRow,
  SignupStore,
  SignupSweepResult,
} from "./ports";
import { createSignupService, stepsOf } from "./service";

/**
 * The signup flow's decisions, on an in-memory store.
 *
 * The database-shaped guarantees (partial unique indexes, the single-use/expiry CAS, the atomic counter, the jsonb
 * step merge) live in `flow.integration.test.ts`; this file is about the **flow's** rules, which are the ones a
 * later edit can quietly break:
 *
 *  - one response regardless of whether the email exists;
 *  - a token that cannot be replayed **or used after its 24 h window**;
 *  - a tenant created once, and a retry that actually resumes;
 *  - limits that are per address, shared only when there is no address, and per token for polling.
 */

type Row = SignupRow;

function memoryStore(): SignupStore & {
  rows: Map<string, Row>;
  sweeps: SignupSweepResult;
} {
  const rows = new Map<string, Row>();
  const reserving = (row: Row) => row.status !== "failed" && row.status !== "expired";
  const sweeps: SignupSweepResult = { expired: 0, purged: 0, statusTokensCleared: 0 };
  return {
    rows,
    sweeps,
    async create(input: CreateSignupInput) {
      for (const row of rows.values()) {
        if (reserving(row) && row.email === input.email) throw new Error("duplicate email");
        if (reserving(row) && row.slug === input.slug) throw new Error("duplicate slug");
      }
      const row: Row = {
        id: input.id,
        email: input.email,
        slug: input.slug,
        defaultLocale: input.defaultLocale,
        status: "pending_email",
        verificationTokenHash: input.verificationTokenHash,
        verificationExpiresAt: input.verificationExpiresAt,
        verificationSentAt: input.now,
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
    /** Mirrors the adapter: unspent **and** unexpired, re-establishing the reservation in the same write. */
    async consumeVerification({ tokenHash, statusTokenHash, now }) {
      const row = [...rows.values()].find(
        (candidate) => candidate.verificationTokenHash === tokenHash,
      );
      if (!row || row.verificationConsumedAt) return null;
      if (!row.verificationExpiresAt || row.verificationExpiresAt <= now) return null;
      const next: Row = {
        ...row,
        verificationConsumedAt: now,
        verifiedAt: row.verifiedAt ?? now,
        status: row.orgId ? row.status : "verified",
        statusTokenHash,
      };
      rows.set(row.id, next);
      return next;
    },
    async sweep(now) {
      const result: SignupSweepResult = { expired: 0, purged: 0, statusTokensCleared: 0 };
      for (const [id, row] of rows) {
        if (
          row.status === "pending_email" &&
          row.verificationExpiresAt &&
          row.verificationExpiresAt < now
        ) {
          rows.set(id, {
            ...row,
            status: "failed",
            failureCode: "verification_expired",
            verificationTokenHash: null,
          });
          result.expired += 1;
        }
      }
      Object.assign(sweeps, result);
      return result;
    },
  };
}

/** The adapter's fixed-window contract, so the buckets the service names are what get tested. */
function memoryLimiter() {
  const windows = new Map<string, { count: number; expiresAt: number }>();
  return {
    windows,
    keys: () => [...windows.keys()],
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
    now?: Date;
  } = {},
) {
  const store = overrides.store ?? memoryStore();
  const limiter = memoryLimiter();
  const tenantSlugs = new Set(overrides.tenantSlugs ?? []);
  const sent: Array<{ to: string; url?: string; loginUrl?: string }> = [];
  const ownerOrder: string[] = [];
  const ownerIssued: Array<{ orgId: string; userId: string; slug: string }> = [];
  const ownerSent: Array<{ orgId: string; userId: string; to: string; slug: string; url: string }> =
    [];
  const logs: Array<{ event: string; details?: Record<string, unknown> }> = [];
  const provisioning: SignupProvisioningPort = {
    start: vi.fn(async () => ({ orgId: "org-signup-1", created: true })),
    resume: vi.fn(async () => undefined),
    invite: vi.fn(async () => {
      ownerOrder.push("invite");
      return { userId: "owner-user-1" };
    }),
    get: vi.fn(async () => ({
      state: "in_progress" as const,
      steps: { directory: { status: "done" as const } },
      // Fresh by construction: the harness clock is in the past, so a real "now" is never a stalled run.
      updatedAt: new Date().toISOString(),
      attempts: 1,
    })),
    ...overrides.provisioning,
  };
  const ownerLink = {
    issue: vi.fn(async (input: { orgId: string; userId: string; slug: string }) => {
      ownerOrder.push("link");
      ownerIssued.push(input);
      return {
        url: `https://${input.slug}.example.test/login?userID=${input.userId}&code=CODE123&orgID=${input.orgId}&redirect=%2Fadmin`,
      };
    }),
  };
  const ownerMail = {
    send: vi.fn(
      async (input: { orgId: string; userId: string; to: string; slug: string; url: string }) => {
        ownerOrder.push("mail");
        ownerSent.push(input);
        return { queued: true };
      },
    ),
  };
  const clock = { at: overrides.now ?? new Date("2026-12-08T12:00:00Z") };
  const service = createSignupService({
    store,
    limiter,
    mail: {
      async sendVerification(input) {
        sent.push({ to: input.to, url: input.url });
        return { queued: true };
      },
      async sendAlreadyRegistered(input) {
        sent.push({ to: input.to, loginUrl: input.loginUrl });
        return { queued: true };
      },
    },
    ownerLink,
    ownerMail,
    provisioning,
    urls: {
      verifyUrl: (token) => `https://platform.example.test/signup?token=${token}`,
      // The first admin signs in and lands on the dashboard, not the storefront.
      loginUrl: (slug) => `https://${slug}.example.test/login?redirect=%2Fadmin`,
    },
    slugTakenByTenant: async (slug) => tenantSlugs.has(slug),
    hash: (value) => `h:${value}`,
    log: (event, details) => {
      logs.push({ event, ...(details ? { details } : {}) });
    },
    newId: (() => {
      let n = 0;
      return () => `signup-${++n}`;
    })(),
    newSecret: (() => {
      let n = 0;
      return () => `secret-${++n}`;
    })(),
    now: () => clock.at,
  });
  /** Request with a valid default unless the case is specifically about the locale. */
  const request = (input: {
    email: string;
    slug: string;
    address: string | null;
    defaultLocale?: string;
  }) => service.request({ defaultLocale: "en-US", ...input });
  return {
    service,
    request,
    store,
    limiter,
    sent,
    ownerOrder,
    ownerIssued,
    ownerSent,
    ownerLink,
    ownerMail,
    logs,
    provisioning,
    tenantSlugs,
    clock,
  };
}

/** The token a request mailed, recovered from the URL the fake transport recorded. */
function mailedToken(sent: Array<{ url?: string }>): string {
  const url = new URL(sent.at(-1)?.url ?? "");
  return url.searchParams.get("token") as string;
}

describe("signup request", () => {
  it("answers the same constant body for a new address and for one that already owns a site", async () => {
    const h = harness();
    const fresh = await h.request({
      email: "New@Example.test ",
      slug: "my-site",
      address: "203.0.113.5",
    });
    expect(fresh).toEqual({ status: "pending_email" });

    // Same call, same address: the second answer must be indistinguishable, and it must not create a second row.
    const repeat = await h.request({
      email: "new@example.test",
      slug: "my-site",
      address: "203.0.113.5",
    });
    expect(repeat).toEqual({ status: "pending_email" });
    expect(h.store.rows.size).toBe(1);

    // An address whose site already exists gets the same body; the mail it receives is the only difference.
    h.store.rows.forEach((row) => {
      h.store.rows.set(row.id, { ...row, status: "ready", orgId: "org-existing" });
    });
    // A real tenant is ready long after the signup mail, so the mail cooldown has elapsed.
    h.clock.at = new Date("2026-12-08T12:30:00Z");
    const existing = await h.request({
      email: "new@example.test",
      slug: "another-site",
      address: "203.0.113.5",
    });
    expect(existing).toEqual({ status: "pending_email" });
    expect(h.sent.at(-1)?.loginUrl).toBe("https://my-site.example.test/login?redirect=%2Fadmin");
  });

  it("rejects an invalid email and an invalid slug with their own codes", async () => {
    const h = harness();
    await expect(
      h.request({ email: "not-an-email", slug: "my-site", address: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_INVALID_EMAIL" });
    await expect(
      h.request({ email: "a@b.test", slug: "Has_Uppercase", address: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_INVALID_SLUG" });
    await expect(
      h.request({ email: "a@b.test", slug: "double--dash", address: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_INVALID_SLUG" });
  });

  it("refuses reserved infrastructure slugs, including the operator host", async () => {
    const h = harness();
    for (const slug of ["admin", "api", "preview", "platform"]) {
      await expect(
        h.request({ email: `a-${slug}@b.test`, slug, address: "1.1.1.1" }),
      ).rejects.toMatchObject({ code: "SIGNUP_SLUG_RESERVED" });
    }
  });

  it("refuses a slug another signup holds, and a live tenant's hostname", async () => {
    const taken = harness();
    await taken.request({ email: "a@b.test", slug: "claimed", address: "1.1.1.1" });
    await expect(
      taken.request({ email: "c@d.test", slug: "claimed", address: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_SLUG_TAKEN" });

    const tenant = harness({ tenantSlugs: ["yogastore"] });
    await expect(
      tenant.request({ email: "a@b.test", slug: "yogastore", address: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_SLUG_TAKEN" });
  });

  /**
   * The P0 this replaced: behind the edge every caller had no address and shared one bucket, so ten requests from
   * one stranger closed signup for the platform. These three cases are that defect's regression test.
   */
  it("limits per address, so a fresh address is never throttled by another address's window", async () => {
    const h = harness();
    for (let index = 0; index < 10; index += 1) {
      await h.request({
        email: `user${index}@b.test`,
        slug: `site-${index}`,
        address: `198.51.100.${index}`,
      });
    }
    // Ten different addresses have each used one attempt; an eleventh address is untouched by their windows.
    await expect(
      h.request({ email: "eleventh@b.test", slug: "eleventh", address: "198.51.100.200" }),
    ).resolves.toEqual({ status: "pending_email" });

    // And one of those addresses cannot spend another address's budget: its own eleventh attempt is refused.
    for (let attempt = 0; attempt < 9; attempt += 1) {
      await h.request({
        email: `again-${attempt}@b.test`,
        slug: `again-${attempt}`,
        address: "198.51.100.0",
      });
    }
    await expect(
      h.request({ email: "overflow@b.test", slug: "overflow", address: "198.51.100.0" }),
    ).rejects.toMatchObject({ code: "SIGNUP_RATE_LIMITED" });
  });

  it("bounds callers with no address through a separate shared bucket", async () => {
    const h = harness();
    // Ten unaddressed requests fit the shared minute; the eleventh is refused — a bound, not an open door.
    for (let index = 0; index < 10; index += 1) {
      await expect(
        h.request({ email: `anon${index}@b.test`, slug: `anon-${index}`, address: null }),
      ).resolves.toEqual({ status: "pending_email" });
    }
    await expect(
      h.request({ email: "anon-one-more@b.test", slug: "anon-one-more", address: null }),
    ).rejects.toMatchObject({ code: "SIGNUP_RATE_LIMITED" });

    // The shared bucket is not the address buckets: an addressed caller is unaffected by it.
    await expect(
      h.request({ email: "addressed@b.test", slug: "addressed", address: "203.0.113.77" }),
    ).resolves.toEqual({ status: "pending_email" });
    // The shared bucket is its own key, not the literal "unknown" address: an address called "unknown" gets its own.
    expect(h.limiter.keys().some((key) => key.startsWith("signup:request:shared"))).toBe(true);
    expect(h.limiter.keys().some((key) => key.includes("h:unknown"))).toBe(false);
  });

  it("rate limits per email before any decision that could reveal the address exists", async () => {
    const h = harness();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await h.request({
        email: "target@b.test",
        slug: "target",
        address: `10.0.0.${attempt}`,
      });
    }
    await expect(
      h.request({ email: "target@b.test", slug: "target", address: "10.0.0.99" }),
    ).rejects.toMatchObject({ code: "SIGNUP_RATE_LIMITED" });
  });

  it("does not re-send inside the cooldown, on the verification path or the already-registered one", async () => {
    const h = harness();
    await h.request({ email: "owner@b.test", slug: "one", address: "1.1.1.1" });
    await h.request({ email: "owner@b.test", slug: "one", address: "1.1.1.1" });
    expect(h.sent).toHaveLength(1);

    // Same for an address that already owns a site: the "you already have a site" mail is throttled too, or the
    // branch becomes an unbounded way to post to one inbox. (Wind past the cooldown *and* the email window: a real
    // tenant is ready hours later, and this is still the same request as far as the mail is concerned.)
    h.clock.at = new Date("2026-12-08T12:30:00Z");
    h.store.rows.forEach((row) => {
      h.store.rows.set(row.id, { ...row, status: "ready", orgId: "org-1" });
    });
    await h.request({ email: "owner@b.test", slug: "one", address: "1.1.1.1" });
    expect(h.sent).toHaveLength(2);
    await h.request({ email: "owner@b.test", slug: "one", address: "1.1.1.1" });
    expect(h.sent).toHaveLength(2);
  });

  it("releases a slug whose verification window closed, and forgets its hash", async () => {
    const h = harness();
    await h.request({ email: "slow@b.test", slug: "slow", address: "1.1.1.1" });
    const [row] = [...h.store.rows.values()];
    // Wind the row's window into the past, as a day and a half of silence would.
    h.store.rows.set(row.id, {
      ...row,
      verificationExpiresAt: new Date("2026-12-01T00:00:00Z"),
    });
    h.clock.at = new Date("2026-12-08T12:00:00Z");
    await h.request({ email: "new@b.test", slug: "slow", address: "2.2.2.2" });

    const old = h.store.rows.get(row.id);
    expect(old?.status).toBe("failed");
    expect(old?.verificationTokenHash).toBeNull();
    expect([...h.store.rows.values()].filter((entry) => entry.slug === "slow")).toHaveLength(2);
  });
});

describe("explicit site default", () => {
  it("rejects a missing/unsupported locale before the limiter and creates nothing", async () => {
    const h = harness();
    for (const defaultLocale of ["sv-SE", "en", "not a locale", ""]) {
      await expect(
        h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1", defaultLocale }),
      ).rejects.toMatchObject({
        code: "SIGNUP_INVALID_LOCALE",
        details: { field: "defaultLocale" },
      });
    }
    // Not one row, not one mail, and no rate-limit budget spent on the caller's typo.
    expect(h.store.rows.size).toBe(0);
    expect(h.sent).toHaveLength(0);
    expect(h.limiter.keys()).toEqual([]);
  });

  it("persists the canonical choice on request and carries it into provisioning on verify", async () => {
    const h = harness();
    await h.request({
      email: "a@b.test",
      slug: "acme",
      address: "1.1.1.1",
      defaultLocale: "fr-ca",
    });
    const [row] = [...h.store.rows.values()];
    expect(row?.defaultLocale).toBe("fr-CA");

    await h.service.verify({ token: mailedToken(h.sent), address: "1.1.1.1" });
    expect(h.provisioning.start).toHaveBeenCalledWith({
      slug: "acme",
      defaultLocale: "fr-CA",
      idempotencyKey: "signup:signup-1",
      requestedBy: "signup",
    });
  });

  it("updates the stored default when a repeat request rotates the token", async () => {
    const h = harness();
    await h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });
    h.clock.at = new Date("2026-12-08T12:30:00Z");
    await h.request({
      email: "a@b.test",
      slug: "acme",
      address: "1.1.1.1",
      defaultLocale: "de-DE",
    });
    expect([...h.store.rows.values()][0]?.defaultLocale).toBe("de-DE");
  });

  it("fails closed for a legacy row with no stored default, never inventing en-US", async () => {
    const h = harness();
    await h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });
    const [row] = [...h.store.rows.values()];
    h.store.rows.set(row.id, { ...row, defaultLocale: null });

    await expect(
      h.service.verify({ token: mailedToken(h.sent), address: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_INVALID_LOCALE", details: { field: "defaultLocale" } });
    expect(h.provisioning.start).not.toHaveBeenCalled();
    const failed = h.store.rows.get(row.id);
    expect(failed?.status).toBe("failed");
    expect(failed?.lastError).toContain("no stored default");
  });

  it("retry carries the stored default rather than guessing a new one", async () => {
    const h = harness();
    await h.request({
      email: "a@b.test",
      slug: "acme",
      address: "1.1.1.1",
      defaultLocale: "es-MX",
    });
    const verified = await h.service.verify({ token: mailedToken(h.sent), address: "1.1.1.1" });
    const [row] = [...h.store.rows.values()];
    h.store.rows.set(row.id, { ...row, orgId: null, status: "failed" });

    await h.service.retry({ statusToken: verified.statusToken, address: "1.1.1.1" });
    const calls = (h.provisioning.start as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1]?.[0]).toMatchObject({ defaultLocale: "es-MX" });
  });
});

describe("signup verification", () => {
  it("verifies once, creates the tenant with the pipeline, and invites the owner", async () => {
    const h = harness();
    await h.request({ email: "Owner@B.test", slug: "acme", address: "1.1.1.1" });
    const token = mailedToken(h.sent);

    const verified = await h.service.verify({ token, address: "1.1.1.1" });
    expect(verified).toMatchObject({
      status: "provisioning",
      slug: "acme",
      loginUrl: "https://acme.example.test/login?redirect=%2Fadmin",
    });
    // The email is normalized before it becomes an identity, or the owner account and the signup disagree.
    expect(h.provisioning.invite).toHaveBeenCalledWith("org-signup-1", "owner@b.test");
    expect(h.provisioning.start).toHaveBeenCalledWith({
      slug: "acme",
      defaultLocale: "en-US",
      idempotencyKey: "signup:signup-1",
      requestedBy: "signup",
    });
    expect(verified.statusToken).toBeTruthy();
  });

  it("issues the owner's set-password link (redirect /admin) and branded mail after the invite, in order", async () => {
    const h = harness();
    await h.request({ email: "Owner@B.test", slug: "acme", address: "1.1.1.1" });
    const token = mailedToken(h.sent);

    await h.service.verify({ token, address: "1.1.1.1" });

    expect(h.provisioning.invite).toHaveBeenCalledWith("org-signup-1", "owner@b.test");
    expect(h.ownerLink.issue).toHaveBeenCalledWith({
      orgId: "org-signup-1",
      userId: "owner-user-1",
      slug: "acme",
    });
    expect(h.ownerSent).toEqual([
      {
        orgId: "org-signup-1",
        userId: "owner-user-1",
        to: "owner@b.test",
        slug: "acme",
        url: "https://acme.example.test/login?userID=owner-user-1&code=CODE123&orgID=org-signup-1&redirect=%2Fadmin",
      },
    ]);
    expect(h.ownerOrder).toEqual(["invite", "link", "mail"]);
    expect(h.ownerSent[0]?.url).toContain("redirect=%2Fadmin");
    expect(h.logs).toContainEqual({
      event: "signup.owner_set_password_mail",
      details: { signupId: "signup-1", queued: true },
    });
  });

  it("logs and still provisions when the owner link request fails; no mail is sent", async () => {
    const h = harness();
    h.ownerLink.issue.mockRejectedValueOnce(
      new Error("ZITADEL v2 /users/owner-user-1/password_reset → 400: User is not yet initialized"),
    );
    await h.request({ email: "owner@b.test", slug: "acme", address: "1.1.1.1" });
    const token = mailedToken(h.sent);

    const verified = await h.service.verify({ token, address: "1.1.1.1" });

    expect(verified.status).toBe("provisioning");
    expect(h.ownerLink.issue).toHaveBeenCalledTimes(1);
    expect(h.ownerMail.send).not.toHaveBeenCalled();
    expect(h.logs).toContainEqual({
      event: "signup.owner_set_password_link_failed",
      details: { signupId: "signup-1", error: "Error" },
    });
  });

  it("logs queued:false and still provisions when the owner mail transport cannot enqueue", async () => {
    const h = harness();
    h.ownerMail.send.mockResolvedValueOnce({ queued: false });
    await h.request({ email: "owner@b.test", slug: "acme", address: "1.1.1.1" });
    const token = mailedToken(h.sent);

    const verified = await h.service.verify({ token, address: "1.1.1.1" });

    expect(verified.status).toBe("provisioning");
    expect(h.ownerLink.issue).toHaveBeenCalledTimes(1);
    expect(h.ownerMail.send).toHaveBeenCalledTimes(1);
    expect(h.logs).toContainEqual({
      event: "signup.owner_set_password_mail",
      details: { signupId: "signup-1", queued: false },
    });
  });

  it("does not invent a user id: no link or mail when the invite returns none, and the signup still proceeds", async () => {
    const h = harness({
      provisioning: { invite: vi.fn(async () => ({ userId: null })) },
    });
    await h.request({ email: "owner@b.test", slug: "acme", address: "1.1.1.1" });
    const token = mailedToken(h.sent);

    const verified = await h.service.verify({ token, address: "1.1.1.1" });

    expect(verified.status).toBe("provisioning");
    expect(h.ownerLink.issue).not.toHaveBeenCalled();
    expect(h.ownerMail.send).not.toHaveBeenCalled();
    expect(h.logs).toContainEqual({
      event: "signup.owner_invite_missing_user",
      details: { signupId: "signup-1" },
    });
  });

  it("retry issues a fresh owner link/mail only when the invite step never completed", async () => {
    const h = harness();
    await h.request({ email: "owner@b.test", slug: "acme", address: "1.1.1.1" });
    const verified = await h.service.verify({ token: mailedToken(h.sent), address: "1.1.1.1" });
    // Verify already sent the first link/mail.
    expect(h.ownerLink.issue).toHaveBeenCalledTimes(1);
    expect(h.ownerMail.send).toHaveBeenCalledTimes(1);

    // The invite step failed (never completed): retry re-invites and mints a fresh link/mail.
    h.provisioning.get = vi.fn(async () => ({
      state: "in_progress" as const,
      steps: { invite: { status: "failed" as const } },
      updatedAt: new Date().toISOString(),
      attempts: 1,
    }));
    await h.service.retry({ statusToken: verified.statusToken, address: "1.1.1.1" });
    expect(h.provisioning.invite).toHaveBeenCalledTimes(2);
    expect(h.ownerLink.issue).toHaveBeenCalledTimes(2);
    expect(h.ownerMail.send).toHaveBeenCalledTimes(2);

    // The invite step is now done: another retry does not re-invite or send a second mail.
    h.provisioning.get = vi.fn(async () => ({
      state: "in_progress" as const,
      steps: { invite: { status: "done" as const } },
      updatedAt: new Date().toISOString(),
      attempts: 1,
    }));
    await h.service.retry({ statusToken: verified.statusToken, address: "1.1.1.1" });
    expect(h.ownerLink.issue).toHaveBeenCalledTimes(2);
    expect(h.ownerMail.send).toHaveBeenCalledTimes(2);
  });

  it("spends the link: a replayed token cannot create a second tenant", async () => {
    const h = harness();
    await h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });
    const token = mailedToken(h.sent);
    await h.service.verify({ token, address: "1.1.1.1" });

    await expect(h.service.verify({ token, address: "1.1.1.1" })).rejects.toMatchObject({
      code: "SIGNUP_INVALID_TOKEN",
    });
    expect(h.provisioning.start).toHaveBeenCalledTimes(1);
    expect([...h.store.rows.values()]).toHaveLength(1);
  });

  /** P1-1: the 24 h the email promises is the CAS's predicate, not a sentence in a template. */
  it("refuses a link past its 24 h window, and creates no org", async () => {
    const h = harness();
    await h.request({ email: "slow@b.test", slug: "acme", address: "1.1.1.1" });
    const token = mailedToken(h.sent);
    h.clock.at = new Date("2026-12-09T12:00:01Z"); // 24 h + 1 s later

    await expect(h.service.verify({ token, address: "1.1.1.1" })).rejects.toMatchObject({
      code: "SIGNUP_INVALID_TOKEN",
    });
    expect(h.provisioning.start).not.toHaveBeenCalled();
    expect(h.provisioning.invite).not.toHaveBeenCalled();
  });

  /** P1-1: a stale link followed after a new request is a coded refusal, not a 500 with an orphan org. */
  it("refuses a superseded link with a code and still creates no org", async () => {
    const h = harness();
    await h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });
    const staleToken = mailedToken(h.sent);
    // The window closes, the sweep releases the claim, and the person starts again with the same address.
    h.clock.at = new Date("2026-12-09T12:00:01Z");
    await h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });

    await expect(h.service.verify({ token: staleToken, address: "1.1.1.1" })).rejects.toMatchObject(
      {
        code: "SIGNUP_INVALID_TOKEN",
      },
    );
    expect(h.provisioning.start).not.toHaveBeenCalled();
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
    await h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });
    await expect(
      h.service.verify({ token: mailedToken(h.sent), address: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_UNVERIFIED" });
    expect(h.provisioning.start).not.toHaveBeenCalled();
  });
});

describe("signup status and retry", () => {
  it("reports the provisioning steps, and reconciles 'ready' from the queue's record", async () => {
    const h = harness();
    await h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });
    const verified = await h.service.verify({ token: mailedToken(h.sent), address: "1.1.1.1" });

    const running = await h.service.status({ statusToken: verified.statusToken });
    expect(running).toMatchObject({ status: "provisioning", failure: null });
    expect(running.steps.map((step) => step.name)).toEqual([
      "directory",
      "identity",
      "eval_account",
      "layouts",
      "site_locale",
      "invite",
    ]);
    expect(running.steps[0]).toEqual({ name: "directory", status: "done" });

    h.provisioning.get = vi.fn(async () => ({ state: "ready" as const, steps: {} }));
    const ready = await h.service.status({ statusToken: verified.statusToken });
    expect(ready.status).toBe("ready");
    expect(ready.loginUrl).toBe("https://acme.example.test/login?redirect=%2Fadmin");
    expect([...h.store.rows.values()].find((row) => row.id === "signup-1")?.status).toBe("ready");
  });

  it("negotiates the legacy six-step default and the v2 seven-step vocabulary", async () => {
    const h = harness();
    await h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });
    const verified = await h.service.verify({ token: mailedToken(h.sent), address: "1.1.1.1" });

    // Default (v1): an old open tab still receives exactly its six-name closed vocabulary, even when the
    // record behind it carries the new step and a failed status.
    h.provisioning.get = vi.fn(async () => ({
      state: "failed" as const,
      steps: {
        directory: { status: "done" as const },
        notification_templates: { status: "failed" as const },
      },
      updatedAt: new Date().toISOString(),
      attempts: 1,
    }));
    const legacy = await h.service.status({ statusToken: verified.statusToken });
    expect(legacy.steps.map((step) => step.name)).toEqual([
      "directory",
      "identity",
      "eval_account",
      "layouts",
      "site_locale",
      "invite",
    ]);
    expect(legacy.steps.find((step) => step.name === "notification_templates")).toBeUndefined();

    // v2: the current vocabulary, including the failed new step and an old record's missing entry as pending.
    const extended = await h.service.status({
      statusToken: verified.statusToken,
      steps: "v2",
    });
    expect(extended.steps.map((step) => step.name)).toEqual([
      "directory",
      "identity",
      "eval_account",
      "layouts",
      "site_locale",
      "notification_templates",
      "invite",
    ]);
    expect(extended.steps.find((step) => step.name === "notification_templates")).toEqual({
      name: "notification_templates",
      status: "failed",
    });

    h.provisioning.get = vi.fn(async () => ({ state: "in_progress" as const, steps: {} }));
    const missing = await h.service.status({
      statusToken: verified.statusToken,
      steps: "v2",
    });
    expect(missing.steps.find((step) => step.name === "notification_templates")).toEqual({
      name: "notification_templates",
      status: "pending",
    });
  });

  it("projects v2 done/unknown statuses and the empty-record default", () => {
    const progress: ProvisioningProgress = {
      state: "in_progress",
      steps: {
        directory: { status: "done" },
        notification_templates: { status: "done" },
      },
      updatedAt: null,
      attempts: 1,
    };
    expect(stepsOf(progress, "v2").find((step) => step.name === "notification_templates")).toEqual({
      name: "notification_templates",
      status: "done",
    });
    expect(
      stepsOf({ ...progress, steps: { notification_templates: { status: "unknown" } } }, "v2"),
    ).toContainEqual({ name: "notification_templates", status: "unknown" });
    expect(stepsOf(null)).toEqual([]);
    expect(stepsOf(null, "v2")).toEqual([]);
  });

  /** P0b: polling is bounded per token, so one screen (or one noisy client) cannot exhaust a shared bucket. */
  it("rate limits status per token, never per address", async () => {
    const h = harness();
    await h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });
    const verified = await h.service.verify({ token: mailedToken(h.sent), address: "1.1.1.1" });
    for (let index = 0; index < 120; index += 1) {
      await h.service.status({ statusToken: verified.statusToken });
    }
    await expect(h.service.status({ statusToken: verified.statusToken })).rejects.toMatchObject({
      code: "SIGNUP_RATE_LIMITED",
    });
    // Another signup's token has its own window.
    const other = harness();
    await other.request({ email: "b@b.test", slug: "beta", address: "1.1.1.1" });
    const otherVerified = await other.service.verify({
      token: mailedToken(other.sent),
      address: "1.1.1.1",
    });
    await expect(
      other.service.status({ statusToken: otherVerified.statusToken }),
    ).resolves.toMatchObject({ status: "provisioning" });
    // And the bucket is keyed by the token, not by an address: no `signup:status` key carries an address hash.
    expect(h.limiter.keys().every((key) => !key.startsWith("signup:status:address"))).toBe(true);
  });

  it("reports a failure as a code, never as provider text", async () => {
    const h = harness({
      provisioning: {
        start: vi.fn(async () => {
          throw new Error("ZITADEL_ADMIN_PAT is required for tenant provisioning");
        }),
      },
    });
    await h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });
    const verify = h.service
      .verify({ token: mailedToken(h.sent), address: "1.1.1.1" })
      .catch((cause: unknown) => cause);
    const failure = await verify;
    // The 503 carries the status token, so the caller can poll and retry instead of starting a second claim.
    expect(failure).toMatchObject({ code: "SIGNUP_PROVISIONING_UNAVAILABLE" });
    expect((failure as SignupError).details?.statusToken).toEqual(expect.any(String));

    const [row] = [...h.store.rows.values()];
    expect(row?.status).toBe("failed");
    expect(row?.failureCode).toBe("provisioning_failed");
    expect(row?.lastError).toContain("ZITADEL_ADMIN_PAT");

    // The status endpoint reports the code, not the provider's sentence.
    const status = await h.service.status({
      statusToken: (failure as SignupError).details?.statusToken as string,
    });
    expect(status).toMatchObject({ status: "failed", failure: "provisioning_failed" });
    expect(JSON.stringify(status)).not.toContain("ZITADEL");
  });

  /** P1-2: retry resumes a *failed provisioning record* and re-invites; the old version silently did neither. */
  it("resumes a failed provisioning record and re-invites a lost owner", async () => {
    const h = harness();
    await h.request({ email: "owner@b.test", slug: "acme", address: "1.1.1.1" });
    const verified = await h.service.verify({ token: mailedToken(h.sent), address: "1.1.1.1" });
    const [row] = [...h.store.rows.values()];
    h.store.rows.set(row.id, {
      ...row,
      status: "failed",
      failureCode: "provisioning_failed",
    });
    const get = vi
      .fn()
      .mockResolvedValueOnce({
        state: "failed",
        steps: { identity: { status: "failed" } },
        updatedAt: new Date().toISOString(),
        attempts: 1,
      })
      .mockResolvedValue({
        state: "in_progress",
        steps: { invite: { status: "done" } },
        updatedAt: new Date().toISOString(),
        attempts: 2,
      });
    h.provisioning.get = get;

    const resumed = await h.service.retry({
      statusToken: verified.statusToken,
      address: "1.1.1.1",
    });
    expect(resumed.status).toBe("provisioning");
    // The pipeline was actually asked to run again…
    expect(h.provisioning.resume).toHaveBeenCalledTimes(1);
    expect(h.provisioning.resume).toHaveBeenCalledWith("org-signup-1");
    // …and the owner invite, whose step never completed, was retried.
    expect(h.provisioning.invite).toHaveBeenCalledTimes(2);
  });

  it("does not resume a run that is still going, and refuses a retry before verification", async () => {
    const h = harness();
    await h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });
    const verified = await h.service.verify({ token: mailedToken(h.sent), address: "1.1.1.1" });
    (h.provisioning.resume as unknown as { mock: { calls: unknown[] } }).mock.calls.length = 0;

    // `in_progress` and an invite already done: nothing to resume, nothing to re-invite.
    h.provisioning.get = vi.fn(async () => ({
      state: "in_progress" as const,
      steps: { invite: { status: "done" as const } },
      updatedAt: new Date().toISOString(),
      attempts: 1,
    }));
    await h.service.retry({ statusToken: verified.statusToken, address: "1.1.1.1" });
    expect(h.provisioning.resume).not.toHaveBeenCalled();

    // A token that never verified cannot resume creating a tenant.
    const fresh = harness();
    await fresh.request({ email: "b@b.test", slug: "beta", address: "1.1.1.1" });
    const [pending] = [...fresh.store.rows.values()];
    fresh.store.rows.set(pending.id, { ...pending, statusTokenHash: "h:pending-status" });
    await expect(
      fresh.service.retry({ statusToken: "pending-status", address: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_UNVERIFIED" });
  });

  it("retries a tenant creation that never started, with the same idempotency key", async () => {
    const h = harness();
    await h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });
    const verified = await h.service.verify({ token: mailedToken(h.sent), address: "1.1.1.1" });
    const [row] = [...h.store.rows.values()];
    h.store.rows.set(row.id, { ...row, orgId: null, status: "failed" });

    await h.service.retry({ statusToken: verified.statusToken, address: "1.1.1.1" });
    const calls = (h.provisioning.start as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[0]).toEqual(calls[1]?.[0]);
  });

  it("answers an unknown status token with a 404-coded refusal", async () => {
    const h = harness();
    const failure = await h.service
      .status({ statusToken: "nope-nope-nope" })
      .catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(SignupError);
    expect(failure).toMatchObject({ code: "SIGNUP_INVALID_TOKEN", httpStatus: 404 });
  });

  /**
   * A unique violation is two different facts here (the email index and the slug index), and neither is a 500.
   *
   * Both branches were untested in round 2 because the CAS null path covered the replay tests; these stubs throw
   * the driver error the real reserve write would, so the mapping itself is exercised.
   */
  it("maps a reservation collision at verify to the fact it represents", async () => {
    const conflict = (constraint: string) =>
      Object.assign(new Error("duplicate key value violates unique constraint"), {
        code: "23505",
        constraint,
      });

    const slugCase = harness();
    await slugCase.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });
    const slugRow = [...slugCase.store.rows.values()][0] as SignupRow;
    slugCase.store.consumeVerification = async () => {
      throw conflict("tenant_signups_slug_live_uq");
    };
    await expect(
      slugCase.service.verify({ token: mailedToken(slugCase.sent), address: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_SLUG_TAKEN", details: { reason: "taken" } });
    // The claim is named from the token the caller presented.
    expect(slugRow.slug).toBe("acme");

    const emailCase = harness();
    await emailCase.request({ email: "b@b.test", slug: "beta", address: "1.1.1.1" });
    emailCase.store.consumeVerification = async () => {
      throw conflict("tenant_signups_email_live_uq");
    };
    await expect(
      emailCase.service.verify({ token: mailedToken(emailCase.sent), address: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_SUPERSEDED" });

    // An unnamed 23505 cannot be attributed to a field; the conservative answer is "a newer signup exists" (explicit
    // in `reservationConflict`: guessing "slug taken" would point the UI at the wrong input).
    const unnamedCase = harness();
    await unnamedCase.request({ email: "c@d.test", slug: "gamma", address: "1.1.1.1" });
    unnamedCase.store.consumeVerification = async () => {
      throw Object.assign(new Error("duplicate key value violates unique constraint"), {
        code: "23505",
      });
    };
    await expect(
      unnamedCase.service.verify({ token: mailedToken(unnamedCase.sent), address: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_SUPERSEDED" });
  });

  it("maps a reservation collision during retry instead of surfacing a 500", async () => {
    const h = harness();
    await h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });
    const verified = await h.service.verify({ token: mailedToken(h.sent), address: "1.1.1.1" });
    const [row] = [...h.store.rows.values()];
    // A failed claim with no tenant: the retry re-establishes the reservation, and a newer signup already holds it.
    h.store.rows.set(row.id, { ...row, orgId: null, status: "failed" });
    const update = h.store.update;
    h.store.update = async (id, patch) => {
      if (patch.status === "verified") {
        throw Object.assign(new Error("duplicate key value violates unique constraint"), {
          code: "23505",
          constraint: "tenant_signups_email_live_uq",
        });
      }
      return update(id, patch);
    };

    await expect(
      h.service.retry({ statusToken: verified.statusToken, address: "1.1.1.1" }),
    ).rejects.toMatchObject({ code: "SIGNUP_SUPERSEDED" });
    expect(h.provisioning.start).toHaveBeenCalledTimes(1); // only the original verify
  });

  /** A run whose worker died is a failure a person can act on, not a screen that spins forever. */
  it("reports a stalled run as a failure and resumes it on retry", async () => {
    const h = harness();
    await h.request({ email: "a@b.test", slug: "acme", address: "1.1.1.1" });
    const verified = await h.service.verify({ token: mailedToken(h.sent), address: "1.1.1.1" });
    // Last touched an hour before the frozen harness clock: past the ten-minute staleness threshold.
    h.provisioning.get = vi.fn(async () => ({
      state: "in_progress" as const,
      steps: { directory: { status: "done" as const } },
      updatedAt: new Date("2026-12-08T11:00:00Z").toISOString(),
      attempts: 1,
    }));

    const stalled = await h.service.status({ statusToken: verified.statusToken });
    expect(stalled).toMatchObject({ status: "failed", failure: "provisioning_stalled" });
    const [row] = [...h.store.rows.values()];
    expect(row?.status).toBe("failed");
    expect(row?.failureCode).toBe("provisioning_stalled");
    // The code is the only provider-free fact in the payload.
    expect(JSON.stringify(stalled)).not.toContain("dead worker");

    (h.provisioning.resume as unknown as { mock: { calls: unknown[] } }).mock.calls.length = 0;
    // Still stale: the worker that died has not come back, so the retry is what resumes the run.
    h.provisioning.get = vi.fn(async () => ({
      state: "in_progress" as const,
      steps: { invite: { status: "done" as const } },
      updatedAt: new Date("2026-12-08T11:00:00Z").toISOString(),
      attempts: 1,
    }));
    await h.service.retry({ statusToken: verified.statusToken, address: "1.1.1.1" });
    expect(h.provisioning.resume).toHaveBeenCalledWith("org-signup-1");
  });
});

describe("slug availability", () => {
  const at = "1.1.1.1";

  it("answers availability, reservation and shape separately", async () => {
    const h = harness({ tenantSlugs: ["yogastore"] });
    expect(await h.service.slugAvailability({ slug: " Free-Slug ", address: at })).toEqual({
      slug: "free-slug",
      available: true,
      reason: null,
    });
    expect(await h.service.slugAvailability({ slug: "yogastore", address: at })).toMatchObject({
      available: false,
      reason: "taken",
    });
    expect(await h.service.slugAvailability({ slug: "admin", address: at })).toMatchObject({
      available: false,
      reason: "reserved",
    });
    expect(await h.service.slugAvailability({ slug: "Not Valid", address: at })).toMatchObject({
      available: false,
      reason: "invalid",
    });
  });

  /** The probe is anonymous and costs two indexed reads, so it has its own bucket rather than riding unbounded. */
  it("bounds the availability probe per address", async () => {
    const h = harness();
    for (let index = 0; index < 60; index += 1) {
      await h.service.slugAvailability({ slug: `probe-${index}`, address: "203.0.113.10" });
    }
    await expect(
      h.service.slugAvailability({ slug: "probe-over", address: "203.0.113.10" }),
    ).rejects.toMatchObject({ code: "SIGNUP_RATE_LIMITED" });
    // A different caller is unaffected, and the key is a bucket of its own (not the signup request bucket).
    await expect(
      h.service.slugAvailability({ slug: "probe-other", address: "203.0.113.11" }),
    ).resolves.toMatchObject({ available: true });
    expect(h.limiter.keys().some((key) => key.startsWith("signup:slug:address:"))).toBe(true);
  });
});
