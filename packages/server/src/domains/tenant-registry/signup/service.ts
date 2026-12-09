import { createHash, randomBytes, randomUUID } from "node:crypto";
import { isReservedStoreSlug, isValidStoreSlug } from "@noname/shared";
import { ContractError } from "../../../kernel/errors/domain-error";
import { isPostgresUniqueViolation } from "../../../kernel/errors/postgres-errors";
import {
  alreadyRegistered,
  invalidEmail,
  invalidSlug,
  invalidToken,
  notRetryable,
  notVerified,
  provisioningUnavailable,
  rateLimited,
  slugReserved,
  slugTaken,
} from "./errors";
import type {
  ProvisioningProgress,
  SignupMailPort,
  SignupProvisioningPort,
  SignupRateLimiter,
  SignupRow,
  SignupStore,
  SignupUrls,
} from "./ports";
import type { SignupStatus } from "./schema";

/**
 * Limits, and why these numbers.
 *
 * A signup is cheap for us (a row, an email) and expensive for the recipient of a mailbomb, so the per-email
 * limit is the tighter one: three attempts per ten minutes covers "I mistyped the slug" and stops a loop from
 * posting to somebody else's inbox. The per-IP bucket is looser because offices and carriers share addresses.
 * Polling gets its own generous bucket — a progress screen that reloads is not abuse, but an unbounded anonymous
 * read is still worth a ceiling.
 */
export const SIGNUP_LIMITS = {
  requestPerIp: { limit: 10, windowMs: 10 * 60_000 },
  requestPerEmail: { limit: 3, windowMs: 10 * 60_000 },
  verifyPerIp: { limit: 10, windowMs: 10 * 60_000 },
  statusPerIp: { limit: 120, windowMs: 60_000 },
  /** How long a verification link is good for. Long enough for a slow inbox, short enough to be a token. */
  verificationTtlMs: 24 * 60 * 60_000,
  /** A re-send after this long rotates the token; a faster repeat sends nothing (it is the same request). */
  resendCooldownMs: 5 * 60_000,
} as const;

/** The one failure code the anonymous status endpoint may report. Provider text stays in `last_error`. */
export const SIGNUP_FAILURE_CODE = "provisioning_failed" as const;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 320;

/** Ordered so the progress screen always lists the same steps, whether or not they ran yet. */
const STEP_ORDER = ["directory", "identity", "eval_account", "layouts", "invite"] as const;

export function normalizeEmail(input: string): string {
  return input.trim().toLowerCase();
}

/** SHA-256 hex. Tokens and IPs are stored by digest, never in clear. */
export function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export type SignupServiceDeps = {
  store: SignupStore;
  limiter: SignupRateLimiter;
  mail: SignupMailPort;
  provisioning: SignupProvisioningPort;
  urls: SignupUrls;
  /**
   * Whether an **existing operator-created tenant** already owns this slug.
   *
   * Signups reserve slugs in their own table; the tenant directory is the authority for tenants that were never
   * signed up through this flow. Without this check a signup could claim a live store's hostname.
   */
  slugTakenByTenant(slug: string): Promise<boolean>;
  /** Slugs the platform reserves beyond `@noname/shared`'s list (the operator host). */
  reservedSlugs?: readonly string[];
  now?: () => Date;
  newId?: () => string;
  newSecret?: () => string;
  hash?: (value: string) => string;
  /** Structured, low-cardinality logging. Never logs an email, a token or provider text. */
  log?: (event: string, details?: Record<string, unknown>) => void;
};

export type SignupRequestResult = { status: "pending_email" };
export type SignupProgressResult = {
  status: SignupStatus;
  slug: string;
  statusToken: string;
  loginUrl: string;
};
export type SignupStatusResult = {
  status: SignupStatus;
  slug: string;
  steps: Array<{
    name: (typeof STEP_ORDER)[number];
    status: "pending" | "done" | "failed" | "unknown";
  }>;
  loginUrl: string;
  failure: typeof SIGNUP_FAILURE_CODE | null;
};
export type SignupSlugResult = {
  slug: string;
  available: boolean;
  reason: "taken" | "reserved" | "invalid" | null;
};

/**
 * The self-serve signup flow.
 *
 * Three requests, one row:
 *
 *   POST /api/signup   → row `pending_email`, one verification email, constant response
 *   POST …/verify      → the token is spent (single-use CAS), the address is proven, the tenant is created
 *                        through the **existing** provisioning pipeline and handed to its queue
 *   GET  …/status      → the queue's progress, reconciled lazily into the row; safe fields only
 *
 * The end-to-end test of this file is the argument that the flow works: request → (mail) → verify → provision →
 * ready → login, with the tenant created by the same steps an operator's `POST /api/platform/tenants` uses.
 */
export function createSignupService(deps: SignupServiceDeps) {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUUID;
  const newSecret = deps.newSecret ?? newToken;
  const hash = deps.hash ?? hashSecret;
  const reserved = new Set(["platform", ...(deps.reservedSlugs ?? [])]);
  const log = deps.log ?? (() => {});

  function slugProblem(slug: string): "invalid" | "reserved" | null {
    if (!isValidStoreSlug(slug)) return "invalid";
    if (reserved.has(slug) || isReservedStoreSlug(slug)) return "reserved";
    return null;
  }

  async function allowed(
    scope: string,
    subject: string,
    limit: { limit: number; windowMs: number },
    at: Date,
  ): Promise<void> {
    const verdict = await deps.limiter.hit({
      key: `${scope}:${hash(subject)}`,
      limit: limit.limit,
      windowMs: limit.windowMs,
      now: at,
    });
    if (!verdict.allowed) throw rateLimited(verdict.retryAfterSeconds);
  }

  async function slugIsFree(slug: string, ignoreSignupId: string | null): Promise<boolean> {
    const claimed = await deps.store.findLiveBySlug(slug);
    if (claimed && claimed.id !== ignoreSignupId) return false;
    return !(await deps.slugTakenByTenant(slug));
  }

  /** Mail the link for a row, without ever failing the request because the transport did. */
  async function deliverVerification(row: SignupRow, token: string): Promise<void> {
    try {
      const delivered = await deps.mail.sendVerification({
        to: row.email,
        slug: row.slug,
        url: deps.urls.verifyUrl(token),
      });
      log("signup.verification_mail", { signupId: row.id, delivered: delivered.delivered });
    } catch (cause) {
      log("signup.verification_mail_failed", {
        signupId: row.id,
        error: cause instanceof Error ? cause.name : "unknown",
      });
    }
  }

  /** Where this row stands: its own status, reconciled with the provisioning record the queue is writing. */
  async function progressOf(row: SignupRow): Promise<{
    status: SignupStatus;
    progress: ProvisioningProgress | null;
  }> {
    if (!row.orgId) {
      // `verified` with no org is a first attempt that died before the org existed: it is a failure the retry
      // endpoint can resume, not a state a customer should sit in.
      return { status: row.status === "verified" ? "failed" : row.status, progress: null };
    }

    const progress = await deps.provisioning.get(row.orgId);
    if (!progress) return { status: row.status, progress: null };
    if (progress.state === "ready" && row.status !== "ready") return { status: "ready", progress };
    if (progress.state === "failed") return { status: "failed", progress };
    if (progress.state === "pending" || progress.state === "in_progress") {
      return { status: "provisioning", progress };
    }
    return { status: row.status, progress };
  }

  /**
   * Create the tenant and hand it to the queue. Shared by `verify` and `retry`, so the two cannot drift.
   *
   * The guard is first: a caller who has not proven the mailbox cannot reach tenant creation, whatever route
   * they came through. `idempotencyKey` is the signup id, so a retry after a crash joins the existing
   * provisioning record instead of creating a second tenant.
   */
  async function materialize(row: SignupRow): Promise<SignupRow> {
    if (!row.verifiedAt) throw notVerified();
    if (row.orgId) return row;

    if (!(await slugIsFree(row.slug, row.id))) {
      // The claim was lost between request and verification (an operator created the slug, or another signup
      // expired back into the pool). Marking the row failed releases its reservations so the person can start
      // over with a different address — leaving it `verified` would strand them with no way forward.
      log("signup.slug_lost", { signupId: row.id });
      await deps.store.update(row.id, {
        status: "failed",
        failureCode: SIGNUP_FAILURE_CODE,
        lastError: `slug "${row.slug}" was taken before verification`,
      });
      throw slugTaken(row.slug);
    }

    let orgId: string;
    try {
      const started = await deps.provisioning.start({
        slug: row.slug,
        idempotencyKey: `signup:${row.id}`,
        requestedBy: "signup",
      });
      orgId = started.orgId;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      log("signup.provisioning_start_failed", { signupId: row.id });
      await deps.store.update(row.id, {
        status: "failed",
        failureCode: SIGNUP_FAILURE_CODE,
        lastError: message,
      });
      throw provisioningUnavailable();
    }

    if (!orgId) {
      // The pipeline answered without an org id, which its own contract forbids. Recorded rather than papered over.
      await deps.store.update(row.id, {
        status: "failed",
        failureCode: SIGNUP_FAILURE_CODE,
        lastError: "provisioning returned no org id",
      });
      throw new ContractError("signup provisioning", ["no org id was created for the tenant"]);
    }

    let updated = await deps.store.update(row.id, {
      orgId,
      status: "provisioning",
      failureCode: null,
      lastError: null,
    });

    // The owner is created inside the tenant org. A failure here is recorded but **not** fatal: the queue's own
    // steps still run, and a retry re-invites idempotently. Losing the tenant because the invite failed would be
    // strictly worse than a tenant whose owner arrives a minute later.
    try {
      await deps.provisioning.invite(orgId, row.email);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      log("signup.owner_invite_failed", { signupId: row.id });
      updated = await deps.store.update(row.id, { lastError: `owner invite failed: ${message}` });
    }
    return updated;
  }

  return {
    /** Public: is this hostname claimable? Never answers anything about an email. */
    async slugAvailability(input: { slug: string }): Promise<SignupSlugResult> {
      const slug = input.slug.trim().toLowerCase();
      const problem = slugProblem(slug);
      if (problem) return { slug, available: false, reason: problem };
      const free = await slugIsFree(slug, null);
      return { slug, available: free, reason: free ? null : "taken" };
    },

    /**
     * Record a claim and mail the verification link.
     *
     * The response is the **same** for a new address, an address that already owns a site, and a repeat of a
     * request still in flight. The only differences are invisible from outside: an already-registered address
     * gets "sign in" mail instead of a verification link, and a repeat inside the cooldown gets no mail at all.
     */
    async request(input: {
      email: string;
      slug: string;
      ip: string;
    }): Promise<SignupRequestResult> {
      const at = now();
      const email = normalizeEmail(input.email);
      const slug = input.slug.trim().toLowerCase();

      // Limits first: validation is a cheap oracle for "is this address in use" only if it is unmetered.
      await allowed("signup:ip", input.ip, SIGNUP_LIMITS.requestPerIp, at);
      await allowed("signup:email", email, SIGNUP_LIMITS.requestPerEmail, at);

      if (!EMAIL_PATTERN.test(email) || email.length > MAX_EMAIL_LENGTH) throw invalidEmail();
      const problem = slugProblem(slug);
      if (problem === "invalid") {
        throw invalidSlug("lowercase letters, digits and single dashes, 1–63 characters");
      }
      if (problem === "reserved") throw slugReserved(slug);

      // Release claims whose verification window closed, so an abandoned signup cannot hold a hostname forever.
      await deps.store.expireStale(at);

      const existing = await deps.store.findLiveByEmail(email);
      if (existing?.orgId) {
        // Documented flow: the mailbox owner learns they already have a site. The caller learns nothing new.
        await Promise.resolve(
          deps.mail
            .sendAlreadyRegistered({ to: email, loginUrl: deps.urls.loginUrl(existing.slug) })
            .catch(() => ({ delivered: false })),
        );
        return { status: "pending_email" };
      }
      if (existing) {
        const sentAt = existing.verificationExpiresAt
          ? new Date(existing.verificationExpiresAt.getTime() - SIGNUP_LIMITS.verificationTtlMs)
          : null;
        const coolingDown =
          sentAt !== null && at.getTime() - sentAt.getTime() < SIGNUP_LIMITS.resendCooldownMs;
        if (existing.slug !== slug && !(await slugIsFree(slug, existing.id))) throw slugTaken(slug);
        if (coolingDown) return { status: "pending_email" };
        // Rotate: a fresh token and a fresh window. The previous link stops working, which is the point.
        const token = newSecret();
        const updated = await deps.store.update(existing.id, {
          slug,
          status: "pending_email",
          verificationTokenHash: hash(token),
          verificationSentAt: at,
          verificationExpiresAt: new Date(at.getTime() + SIGNUP_LIMITS.verificationTtlMs),
        });
        await deliverVerification(updated, token);
        return { status: "pending_email" };
      }

      if (!(await slugIsFree(slug, null))) throw slugTaken(slug);

      const token = newSecret();
      let created: SignupRow;
      try {
        created = await deps.store.create({
          id: newId(),
          email,
          slug,
          verificationTokenHash: hash(token),
          verificationExpiresAt: new Date(at.getTime() + SIGNUP_LIMITS.verificationTtlMs),
          now: at,
        });
      } catch (cause) {
        // Lost a race with a concurrent request for the same email or slug. Resolve it into the same answer the
        // sequential path would give, rather than leaking the constraint.
        if (!isPostgresUniqueViolation(cause)) throw cause;
        const raced = await deps.store.findLiveByEmail(email);
        if (raced) return { status: "pending_email" };
        throw slugTaken(slug);
      }
      await deliverVerification(created, token);
      return { status: "pending_email" };
    },

    /**
     * Spend the verification token, prove the address, and create the tenant.
     *
     * The token is consumed **before** the tenant exists, so a replayed link cannot create a second one; a
     * failure after that point is resumable through `retry`, which the response's status token authorises.
     */
    async verify(input: { token: string; ip: string }): Promise<SignupProgressResult> {
      await allowed("signup:verify", input.ip, SIGNUP_LIMITS.verifyPerIp, now());
      const statusToken = newSecret();
      const row = await deps.store.consumeVerification({
        tokenHash: hash(input.token),
        statusTokenHash: hash(statusToken),
        now: now(),
      });
      if (!row) throw invalidToken();

      const sameEmail = await deps.store.findLiveByEmail(row.email);
      if (sameEmail && sameEmail.id !== row.id && sameEmail.orgId) {
        throw alreadyRegistered(deps.urls.loginUrl(sameEmail.slug));
      }

      const ready = row.orgId ? row : await materialize(row);
      const { status } = await progressOf(ready);
      return {
        status,
        slug: ready.slug,
        statusToken,
        loginUrl: deps.urls.loginUrl(ready.slug),
      };
    },

    /** Poll the provisioning progress. Safe fields only; the tenant's data is not part of it. */
    async status(input: { statusToken: string; ip: string }): Promise<SignupStatusResult> {
      await allowed("signup:status", input.ip, SIGNUP_LIMITS.statusPerIp, now());
      const row = await deps.store.findByStatusTokenHash(hash(input.statusToken));
      if (!row) throw invalidToken(404);

      const { status, progress } = await progressOf(row);
      // Reconcile lazily: the poll is where the queue's completion becomes a customer-visible fact, so the row
      // is updated here instead of needing a callback out of the worker.
      if (status !== row.status) {
        await deps.store.update(row.id, {
          status,
          ...(status === "failed" ? { failureCode: SIGNUP_FAILURE_CODE } : {}),
          ...(status === "ready" ? { lastError: null } : {}),
        });
      }

      return {
        status,
        slug: row.slug,
        steps: stepsOf(progress),
        loginUrl: deps.urls.loginUrl(row.slug),
        failure: status === "failed" ? SIGNUP_FAILURE_CODE : null,
      };
    },

    /** Resume a failed (or half-started) setup. Idempotent: a ready or running signup is answered, not restarted. */
    async retry(input: { statusToken: string; ip: string }): Promise<SignupProgressResult> {
      await allowed("signup:verify", input.ip, SIGNUP_LIMITS.verifyPerIp, now());
      const row = await deps.store.findByStatusTokenHash(hash(input.statusToken));
      if (!row) throw invalidToken(404);
      if (!row.verifiedAt) throw notVerified();

      if (row.status === "provisioning" || row.status === "ready") {
        const { status } = await progressOf(row);
        return {
          status,
          slug: row.slug,
          statusToken: input.statusToken,
          loginUrl: deps.urls.loginUrl(row.slug),
        };
      }
      if (row.status !== "failed" && row.status !== "verified") throw notRetryable(row.status);

      const resumed =
        row.status === "failed" ? await deps.store.update(row.id, { status: "verified" }) : row;
      const materialized = await materialize(resumed);
      const { status } = await progressOf(materialized);
      return {
        status,
        slug: materialized.slug,
        statusToken: input.statusToken,
        loginUrl: deps.urls.loginUrl(materialized.slug),
      };
    },
  };
}

/**
 * The provisioning record's steps, in a fixed order and reduced to `{name, status}`.
 *
 * The record also carries per-step error text and layout detail; none of it is sent. A step's `unknown` stays
 * `unknown` — it means "did not apply to this run", and reporting it as done would be a claim we did not check.
 */
export function stepsOf(progress: ProvisioningProgress | null): SignupStatusResult["steps"] {
  if (!progress) return [];
  return STEP_ORDER.map((name) => ({
    name,
    status: progress.steps[name]?.status ?? ("pending" as const),
  }));
}

export type SignupService = ReturnType<typeof createSignupService>;
