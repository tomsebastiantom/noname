import { createHash, randomBytes, randomUUID } from "node:crypto";
import { SIGNUP_PROVISIONING_STEP_NAMES, type SignupStatusSteps } from "@noname/contracts";
import { canonicalSiteLocale } from "@noname/documents";
import { isReservedStoreSlug, isValidStoreSlug } from "@noname/shared";
import { ContractError } from "../../../kernel/errors/domain-error";
import {
  isPostgresUniqueViolation,
  uniqueViolationConstraint,
} from "../../../kernel/errors/postgres-errors";
import {
  invalidEmail,
  invalidLocale,
  invalidSlug,
  invalidToken,
  notRetryable,
  notVerified,
  provisioningUnavailable,
  rateLimited,
  type SignupError,
  slugReserved,
  slugTaken,
  superseded,
} from "./errors";
import type {
  ProvisioningProgress,
  SignupLimits,
  SignupMailPort,
  SignupOwnerLinkPort,
  SignupOwnerMailPort,
  SignupProvisioningPort,
  SignupRateLimiter,
  SignupRow,
  SignupStore,
  SignupUrls,
} from "./ports";
import type { SignupStatus } from "./schema";

/**
 * Default limits. The reasoning — including why the unaddressed bucket is per minute and status polling is keyed
 * by token — is documented on `SignupLimits` in `ports.ts`; here are only the numbers.
 */
export const SIGNUP_LIMITS: SignupLimits = {
  requestPerAddress: { limit: 10, windowMs: 10 * 60_000 },
  /** One shared bucket for callers the edge did not stamp: 10/min is ten times looser than one address per 10 min. */
  requestShared: { limit: 10, windowMs: 60_000 },
  /** Tighter than the address bucket: three mails per inbox per window is already generous, and it is the abuse we care about. */
  requestPerEmail: { limit: 3, windowMs: 10 * 60_000 },
  verifyPerAddress: { limit: 10, windowMs: 10 * 60_000 },
  verifyShared: { limit: 10, windowMs: 60_000 },
  /** A progress screen polling every 2.5 s is 24/min; four times that is headroom, not a limit anyone meets. */
  statusPerToken: { limit: 120, windowMs: 60_000 },
  /** The debounced availability probe: 60/min per address, 120/min shared when the edge stamped no address. */
  slugPerAddress: { limit: 60, windowMs: 60_000 },
  slugShared: { limit: 120, windowMs: 60_000 },
  /** Long enough for a slow inbox, short enough to be a token. Enforced by the CAS. */
  verificationTtlMs: 24 * 60 * 60_000,
  /** A re-send after this long rotates the token; a faster repeat sends nothing (it is the same request). */
  resendCooldownMs: 5 * 60_000,
  /** Unverified claims are PII we have no reason to keep: a month covers a slow person, then it is deleted. */
  abandonedRetentionMs: 30 * 24 * 60 * 60_000,
  /** A finished signup does not need a pollable bearer for a week. */
  statusTokenTtlMs: 7 * 24 * 60 * 60_000,
};

/** The failure codes the anonymous status endpoint may report. Provider text stays in `last_error`. */
export const SIGNUP_FAILURE_CODE = "provisioning_failed" as const;
/** The run stopped moving (a dead worker), which is a failure to a person but not a failed step. */
export const SIGNUP_STALLED_CODE = "provisioning_stalled" as const;
export type SignupFailure = typeof SIGNUP_FAILURE_CODE | typeof SIGNUP_STALLED_CODE;

/** A run that has not touched its record for this long is treated as dead. Generous: IdP steps can be slow. */
const STALLED_RUN_MS = 10 * 60_000;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 320;

/**
 * The frozen v1 status vocabulary: the six-step list old clients shipped with.
 *
 * Never derive this from `SIGNUP_PROVISIONING_STEP_NAMES` and never add to it: an old still-open client validates the
 * status payload against this closed six-name schema, so a step added to v2 must not leak into the legacy answer. The
 * current ordered vocabulary is the contract's single source (`SIGNUP_PROVISIONING_STEP_NAMES`).
 */
const LEGACY_STEP_ORDER = [
  "directory",
  "identity",
  "eval_account",
  "layouts",
  "site_locale",
  "invite",
] as const;

export function normalizeEmail(input: string): string {
  return input.trim().toLowerCase();
}

/** SHA-256 hex. Tokens and addresses are stored by digest, never in clear. */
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
  /**
   * The RFC D5 owner set-password mechanism: a ZITADEL `returnCode` link (redirect `/admin`) and the branded
   * Noname email from the platform org. Composition wires the shared auth issuer/mailer; a link/mail failure
   * after the invite is logged and never fails the signup (the ready screen's Forgot-password fallback works on
   * the ACTIVE owner).
   */
  ownerLink: SignupOwnerLinkPort;
  ownerMail: SignupOwnerMailPort;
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
  /** Overrides for tests; production uses `SIGNUP_LIMITS`. */
  limits?: Partial<SignupLimits>;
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
    name: string;
    status: "pending" | "done" | "failed" | "unknown";
  }>;
  loginUrl: string;
  failure: SignupFailure | null;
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
 *   POST …/verify      → the token is spent (single-use, unexpired CAS), the address is proven, the tenant is
 *                        created through the **existing** provisioning pipeline and handed to its queue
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
  const limits: SignupLimits = { ...SIGNUP_LIMITS, ...deps.limits };
  const reserved = new Set(["platform", ...(deps.reservedSlugs ?? [])]);
  const log = deps.log ?? (() => {});

  function slugProblem(slug: string): "invalid" | "reserved" | null {
    if (!isValidStoreSlug(slug)) return "invalid";
    if (reserved.has(slug) || isReservedStoreSlug(slug)) return "reserved";
    return null;
  }

  /**
   * Count one attempt against one bucket.
   *
   * The address is hashed into the key, never stored: a limiter table must not become a record of who signed up.
   * An absent address means the deployment never stamped `x-client-address`, and the caller falls into the shared
   * bucket — a bound on the aggregate, deliberately not address-keyed because there is no address to key on.
   */
  async function count(bucketKey: string, bucket: SignupBucketLike, at: Date): Promise<void> {
    const verdict = await deps.limiter.hit({
      key: bucketKey,
      limit: bucket.limit,
      windowMs: bucket.windowMs,
      now: at,
    });
    if (!verdict.allowed) throw rateLimited(verdict.retryAfterSeconds);
  }

  type SignupBucketLike = { limit: number; windowMs: number };

  /** Per-address when the edge stamped one, shared when it did not (the forms precedent). */
  async function countByAddress(
    scope: string,
    address: string | null,
    perAddress: SignupBucketLike,
    shared: SignupBucketLike,
    at: Date,
  ): Promise<void> {
    if (!address) {
      await count(`${scope}:shared`, shared, at);
      return;
    }
    await count(`${scope}:address:${hash(address)}`, perAddress, at);
  }

  async function slugIsFree(slug: string, ignoreSignupId: string | null): Promise<boolean> {
    const claimed = await deps.store.findLiveBySlug(slug);
    if (claimed && claimed.id !== ignoreSignupId) return false;
    return !(await deps.slugTakenByTenant(slug));
  }

  /** Mail the link for a row, without ever failing the request because the transport did. */
  async function deliverVerification(row: SignupRow, token: string): Promise<void> {
    try {
      const queued = await deps.mail.sendVerification({
        to: row.email,
        slug: row.slug,
        url: deps.urls.verifyUrl(token),
      });
      log("signup.verification_mail", { signupId: row.id, queued: queued.queued });
    } catch (cause) {
      log("signup.verification_mail_failed", {
        signupId: row.id,
        error: cause instanceof Error ? cause.name : "unknown",
      });
    }
  }

  /**
   * Make the signup's address the tenant's owner and email its set-password link (RFC §6.3).
   *
   * Idempotent at both ends (the IdP is idempotent by email, the provisioning step is a merge), and an invite
   * failure is recorded rather than fatal — losing the tenant because the invite hiccuped would be strictly worse
   * than a tenant whose owner arrives on the retry. After the invite succeeds, the code/link and mail are issued
   * through the injected auth ports; a link/mail failure there is logged and never turns a recorded signup into an
   * error (the owner is ACTIVE, so Forgot password works; the ready copy keeps that fallback).
   */
  async function inviteOwner(row: SignupRow, orgId: string): Promise<boolean> {
    let userId: string | null;
    try {
      userId = (await deps.provisioning.invite(orgId, row.email)).userId;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      log("signup.owner_invite_failed", { signupId: row.id });
      await deps.store.update(row.id, { lastError: `owner invite failed: ${message}` });
      return false;
    }
    if (!userId) {
      // The invite step completed without a user id: do not invent one, do not fail the invite, and let the
      // ready screen's Forgot-password fallback (which now works on the ACTIVE owner) cover the person.
      log("signup.owner_invite_missing_user", { signupId: row.id });
      return true;
    }

    let url: string;
    try {
      url = (await deps.ownerLink.issue({ orgId, userId, slug: row.slug })).url;
    } catch (cause) {
      log("signup.owner_set_password_link_failed", {
        signupId: row.id,
        error: cause instanceof Error ? cause.name : "unknown",
      });
      return true;
    }
    try {
      const sent = await deps.ownerMail.send({
        orgId,
        userId,
        to: row.email,
        slug: row.slug,
        url,
      });
      log("signup.owner_set_password_mail", { signupId: row.id, queued: sent.queued });
    } catch (cause) {
      log("signup.owner_set_password_mail_failed", {
        signupId: row.id,
        error: cause instanceof Error ? cause.name : "unknown",
      });
    }
    return true;
  }

  /**
   * Map a reservation collision onto the fact it represents.
   *
   * Two unique indexes back the reservation (email and slug), and Postgres names the one it violated, so the
   * caller gets "that address is taken" for a slug and "a newer signup exists" for an email instead of a raw
   * `23505` → 500. `row` is the claim being written, when the caller still holds it.
   *
   * **An unnamed constraint maps to `SIGNUP_SUPERSEDED` on purpose.** The driver usually names it, but not always
   * (a proxy, a driver change, a wrapped error); guessing "slug taken" would point the UI at the wrong field, while
   * "a newer signup for this address exists, use the newest email" is true for the email index and harmless for a
   * slug collision (the caller restarts and picks another address).
   */
  function reservationConflict(cause: unknown, row: SignupRow | null): SignupError | null {
    if (!isPostgresUniqueViolation(cause)) return null;
    const constraint = uniqueViolationConstraint(cause) ?? "";
    if (constraint.includes("slug") && row) return slugTaken(row.slug);
    return superseded();
  }

  /**
   * Is this `in_progress` run actually dead?
   *
   * A worker that dies mid-run leaves the record `in_progress` with nobody to reclaim it; without this the progress
   * screen would spin forever and `retry` would refuse to touch it. The threshold is generous (ten minutes) because
   * the IdP steps can be slow, and the only consequence of a false positive is one extra idempotent run.
   */
  function isStalled(progress: ProvisioningProgress | null, at: Date): boolean {
    if (progress?.state !== "in_progress" || !progress.updatedAt) return false;
    const updated = Date.parse(progress.updatedAt);
    if (Number.isNaN(updated)) return false;
    return at.getTime() - updated > STALLED_RUN_MS;
  }

  /**
   * Where this row stands: its own status, reconciled with the provisioning record the queue is writing.
   *
   * `failure` is returned alongside because "failed" is two different events to a person — the run failed, or the
   * run stopped moving — and the UI's retry button is the right next step for both.
   */
  async function progressOf(row: SignupRow): Promise<{
    status: SignupStatus;
    progress: ProvisioningProgress | null;
    failure: SignupFailure | null;
  }> {
    if (!row.orgId) {
      // No tenant yet and the mailbox is proven: either the first attempt died before the org existed
      // (`verified`) or it died during it (`failed`). Both are the failure the retry endpoint resumes, and neither
      // is a state a customer should sit in.
      return row.status === "verified" || row.status === "failed"
        ? { status: "failed", progress: null, failure: SIGNUP_FAILURE_CODE }
        : { status: row.status, progress: null, failure: null };
    }

    const progress = await deps.provisioning.get(row.orgId);
    if (!progress) return { status: row.status, progress: null, failure: null };
    if (progress.state === "ready" && row.status !== "ready") {
      return { status: "ready", progress, failure: null };
    }
    if (progress.state === "failed") {
      return { status: "failed", progress, failure: SIGNUP_FAILURE_CODE };
    }
    if (isStalled(progress, now())) {
      return { status: "failed", progress, failure: SIGNUP_STALLED_CODE };
    }
    if (progress.state === "pending" || progress.state === "in_progress") {
      return { status: "provisioning", progress, failure: null };
    }
    return { status: row.status, progress, failure: null };
  }

  /**
   * Create the tenant and hand it to the queue. Shared by `verify` and `retry`, so the two cannot drift.
   *
   * The guard is first: a caller who has not proven the mailbox cannot reach tenant creation, whatever route they
   * came through. `idempotencyKey` is the signup id, so a retry after a crash joins the existing provisioning
   * record instead of creating a second tenant.
   */
  async function materialize(row: SignupRow, statusToken: string): Promise<SignupRow> {
    if (!row.verifiedAt) throw notVerified();
    if (row.orgId) return row;

    // Fail closed for a legacy row verified without a stored default: inventing `en-US` here is the
    // implicit default this flow exists to remove. The row is released so the person can start again
    // and choose a language.
    const defaultLocale = canonicalSiteLocale(row.defaultLocale);
    if (!defaultLocale) {
      log("signup.default_locale_missing", { signupId: row.id });
      await deps.store.update(row.id, {
        status: "failed",
        failureCode: SIGNUP_FAILURE_CODE,
        lastError: "the signup row has no stored default site locale",
      });
      throw invalidLocale("This signup has no saved site language. Start again to choose one.");
    }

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
        defaultLocale,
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
      // The mailbox is proven and the row is failed-but-resumable, so the caller gets the token to poll/retry with.
      throw provisioningUnavailable(statusToken);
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

    let updated: SignupRow;
    try {
      updated = await deps.store.update(row.id, {
        orgId,
        status: "provisioning",
        failureCode: null,
        lastError: null,
      });
    } catch (cause) {
      const mapped = reservationConflict(cause, row);
      if (!mapped) throw cause;
      // Another live claim took this email or slug between the free-check and this write. The org exists and is
      // not ours to keep: record the failure (the row is released so the person can start over) and answer with a
      // code. This is the residual race the CAS reservation makes very unlikely, not a normal path.
      log("signup.reservation_lost", { signupId: row.id });
      await deps.store.update(row.id, {
        status: "failed",
        failureCode: SIGNUP_FAILURE_CODE,
        lastError: "another claim took the email or slug during tenant creation",
      });
      throw mapped;
    }

    await inviteOwner(updated, orgId);
    return updated;
  }

  return {
    /** Public: is this hostname claimable? Never answers anything about an email. */
    async slugAvailability(input: {
      slug: string;
      address: string | null;
    }): Promise<SignupSlugResult> {
      // Anonymous and two indexed reads per call: it gets the same per-address/shared shape as the other routes
      // rather than riding unbounded on a public URL.
      await countByAddress(
        "signup:slug",
        input.address,
        limits.slugPerAddress,
        limits.slugShared,
        now(),
      );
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
     * request still in flight. The only differences are invisible from outside: an already-registered address gets
     * "sign in" mail instead of a verification link, and a repeat inside the cooldown gets no mail at all.
     */
    async request(input: {
      email: string;
      slug: string;
      /** The chosen public-site default; a supported site locale (canonicalized here). */
      defaultLocale: string;
      address: string | null;
    }): Promise<SignupRequestResult> {
      const at = now();
      // Validate the caller's own language choice before the limiter and before any decision that
      // could reveal whether an address or slug exists: a bad locale spends no rate-limit budget and
      // can never create a row or tenant.
      const defaultLocale = canonicalSiteLocale(input.defaultLocale);
      if (!defaultLocale) throw invalidLocale();
      const email = normalizeEmail(input.email);
      const slug = input.slug.trim().toLowerCase();

      // The HTTP boundary parses the body's *shape* first (zod); the limiter runs before any decision that could
      // reveal whether an address or slug exists, which is the property that matters.
      await countByAddress(
        "signup:request",
        input.address,
        limits.requestPerAddress,
        limits.requestShared,
        at,
      );
      await count(`signup:request:email:${hash(email)}`, limits.requestPerEmail, at);

      if (!EMAIL_PATTERN.test(email) || email.length > MAX_EMAIL_LENGTH) throw invalidEmail();
      const problem = slugProblem(slug);
      if (problem === "invalid") {
        throw invalidSlug("lowercase letters, digits and single dashes, 1–63 characters");
      }
      if (problem === "reserved") throw slugReserved(slug);

      // Housekeeping, bounded and cheap: release unverified claims whose window closed, drop abandoned PII, retire
      // stale polling tokens. It runs here because this is the only path that always has a caller and never blocks.
      const swept = await deps.store.sweep(at);
      if (swept.expired + swept.purged + swept.statusTokensCleared > 0) {
        log("signup.swept", { ...swept });
      }

      const existing = await deps.store.findLiveByEmail(email);
      if (existing?.orgId) {
        // Documented flow: the mailbox owner learns they already have a site. The caller learns nothing new, and
        // this mail is subject to the same cooldown as a verification mail — otherwise the branch is an unbounded
        // way to post to one inbox.
        if (!coolingDown(existing, at)) {
          await deps.store.update(existing.id, { verificationSentAt: at });
          await deps.mail
            .sendAlreadyRegistered({ to: email, loginUrl: deps.urls.loginUrl(existing.slug) })
            .catch(() => ({ queued: false }));
        }
        return { status: "pending_email" };
      }
      if (existing) {
        if (existing.slug !== slug && !(await slugIsFree(slug, existing.id))) throw slugTaken(slug);
        if (coolingDown(existing, at)) return { status: "pending_email" };
        // Rotate: a fresh token and a fresh window. The previous link stops working, which is the point.
        const token = newSecret();
        const updated = await deps.store.update(existing.id, {
          slug,
          defaultLocale,
          status: "pending_email",
          verificationTokenHash: hash(token),
          verificationSentAt: at,
          verificationExpiresAt: new Date(at.getTime() + limits.verificationTtlMs),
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
          defaultLocale,
          verificationTokenHash: hash(token),
          verificationExpiresAt: new Date(at.getTime() + limits.verificationTtlMs),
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
     * The token is consumed **before** the tenant exists, so a replayed link cannot create a second one; the CAS
     * also enforces the 24 h window the mail promises. A failure after that point is resumable through `retry`,
     * which the response's status token authorises — and which the 503 carries in its details.
     */
    async verify(input: { token: string; address: string | null }): Promise<SignupProgressResult> {
      await countByAddress(
        "signup:verify",
        input.address,
        limits.verifyPerAddress,
        limits.verifyShared,
        now(),
      );
      const statusToken = newSecret();
      let row: SignupRow | null;
      try {
        row = await deps.store.consumeVerification({
          tokenHash: hash(input.token),
          statusTokenHash: hash(statusToken),
          now: now(),
        });
      } catch (cause) {
        // The CAS also re-establishes the reservation, so a unique violation here means another live claim holds
        // this email or slug. The truthful answer to the mailbox owner is "this link no longer applies" (or which
        // fact collided) — and critically, no org was created. The row is looked up by the token the caller
        // presented, because that is the only claim we can name in the message.
        const mapped = reservationConflict(
          cause,
          await deps.store.findByVerificationTokenHash(hash(input.token)),
        );
        if (!mapped) throw cause;
        log("signup.verify_reservation_conflict", {});
        throw mapped;
      }
      if (!row) throw invalidToken();

      const ready = row.orgId ? row : await materialize(row, statusToken);
      const { status } = await progressOf(ready);
      return {
        status,
        slug: ready.slug,
        statusToken,
        loginUrl: deps.urls.loginUrl(ready.slug),
      };
    },

    /**
     * Poll the provisioning progress. Safe fields only; the tenant's data is not part of it.
     *
     * Authorised by the status token and rate limited **per token**, not per address: a progress screen is not an
     * attack surface, and an address-keyed (or shared) bucket here would throttle every customer's poll at once.
     */
    async status(input: {
      statusToken: string;
      /** Requested step vocabulary; omitted means the legacy six-step answer. */
      steps?: SignupStatusSteps;
    }): Promise<SignupStatusResult> {
      await count(`signup:status:${hash(input.statusToken)}`, limits.statusPerToken, now());
      const row = await deps.store.findByStatusTokenHash(hash(input.statusToken));
      if (!row) throw invalidToken(404);

      const { status, progress, failure } = await progressOf(row);
      // Reconcile lazily: the poll is where the queue's completion becomes a customer-visible fact, so the row is
      // updated here instead of needing a callback out of the worker.
      if (status !== row.status || (status === "ready" && row.failureCode)) {
        await deps.store.update(row.id, {
          status,
          ...(failure ? { failureCode: failure } : {}),
          // A tenant that reached ready is not a failed one: the code is reconciled away with the status, so a
          // support query cannot find a ready row that still claims `provisioning_stalled`.
          ...(status === "ready" ? { failureCode: null, lastError: null } : {}),
        });
      }

      return {
        status,
        slug: row.slug,
        steps: stepsOf(progress, input.steps),
        loginUrl: deps.urls.loginUrl(row.slug),
        failure,
      };
    },

    /**
     * Resume a failed setup. Idempotent for running and ready signups.
     *
     * Four things this does that a "call start again" would not, and all four are the reason it exists:
     *
     *  1. a `failed` row with no tenant goes back through `materialize` (same idempotency key) — and the
     *     reservation re-establishment that write performs is mapped, so a claim superseded by a newer signup is a
     *     coded refusal instead of a raw `23505` → 500;
     *  2. a **failed provisioning record** is resumed — `start` is an idempotent create and deliberately does
     *     nothing for a record that is not `pending`, so without `resume` the retry endpoint would report an attempt
     *     while no run happened;
     *  3. a **stalled** run (worker died mid-run, nobody reclaimed it) is resumed too, past the staleness threshold;
     *  4. the owner invite is retried when its step never completed (the swallowed failure).
     */
    async retry(input: {
      statusToken: string;
      address: string | null;
    }): Promise<SignupProgressResult> {
      await countByAddress(
        "signup:verify",
        input.address,
        limits.verifyPerAddress,
        limits.verifyShared,
        now(),
      );
      const row = await deps.store.findByStatusTokenHash(hash(input.statusToken));
      if (!row) throw invalidToken(404);
      if (!row.verifiedAt) throw notVerified();

      if (!row.orgId) {
        if (row.status !== "failed" && row.status !== "verified") throw notRetryable(row.status);
        let resumed = row;
        if (row.status === "failed") {
          try {
            resumed = await deps.store.update(row.id, { status: "verified" });
          } catch (cause) {
            const mapped = reservationConflict(cause, row);
            if (!mapped) throw cause;
            throw mapped;
          }
        }
        const materialized = await materialize(resumed, input.statusToken);
        const { status } = await progressOf(materialized);
        return {
          status,
          slug: materialized.slug,
          statusToken: input.statusToken,
          loginUrl: deps.urls.loginUrl(materialized.slug),
        };
      }

      if (row.status !== "provisioning" && row.status !== "ready" && row.status !== "failed") {
        throw notRetryable(row.status);
      }

      const before = await deps.provisioning.get(row.orgId);
      const stalled = isStalled(before, now());
      let resumed = false;
      if (!before || before.state === "failed" || before.state === "pending" || stalled) {
        await deps.provisioning.resume(row.orgId);
        resumed = true;
      }
      // Re-invite when the step never completed. `invite` merges its own step, so a concurrent run cannot lose it.
      if (before?.steps.invite?.status !== "done") {
        await inviteOwner(row, row.orgId);
      }

      const refreshed = (await deps.store.get(row.id)) ?? row;
      const progressed = await progressOf(refreshed);
      return {
        // A run that was just requested has not written its first step yet, so the record still reads `failed`.
        // Answering `failed` to a caller who just asked for a retry is a lie the UI acts on (it offers the button
        // again); `provisioning` is what the queue will make true a moment later.
        status: resumed && progressed.status === "failed" ? "provisioning" : progressed.status,
        slug: row.slug,
        statusToken: input.statusToken,
        loginUrl: deps.urls.loginUrl(row.slug),
      };
    },
  };

  /** A repeat inside the cooldown is the same request: no second mail, and no token rotation. */
  function coolingDown(row: SignupRow, at: Date): boolean {
    return (
      row.verificationSentAt !== null &&
      at.getTime() - row.verificationSentAt.getTime() < limits.resendCooldownMs
    );
  }
}

/**
 * The provisioning record's steps, in a fixed order and reduced to `{name, status}`.
 *
 * The record also carries per-step error text and layout detail; none of it is sent. A step's `unknown` stays
 * `unknown` — it means "did not apply to this run", and reporting it as done would be a claim we did not check.
 *
 * `mode` negotiates the wire vocabulary: the default `v1` is the frozen legacy six; `v2` is the contract's
 * `SIGNUP_PROVISIONING_STEP_NAMES`. A record written before the v2 step existed (or backfilled before it) has no
 * entry for `notification_templates`; v2 projects that as `pending`, the honest "not done yet" for an old record.
 */
export function stepsOf(
  progress: ProvisioningProgress | null,
  mode: SignupStatusSteps = "v1",
): SignupStatusResult["steps"] {
  if (!progress) return [];
  const names = mode === "v2" ? SIGNUP_PROVISIONING_STEP_NAMES : LEGACY_STEP_ORDER;
  return names.map((name) => ({
    name,
    status: progress.steps[name]?.status ?? ("pending" as const),
  }));
}

export type SignupService = ReturnType<typeof createSignupService>;
