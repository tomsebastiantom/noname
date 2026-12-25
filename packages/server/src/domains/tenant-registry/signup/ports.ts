import type { SignupStatus } from "./schema";

/** One signup row as the service sees it. The token *hashes* are here; the tokens themselves never are. */
export type SignupRow = {
  id: string;
  email: string;
  slug: string;
  /** The explicit public-site default chosen at request time; null on legacy rows (never invented). */
  defaultLocale: string | null;
  status: SignupStatus;
  verificationTokenHash: string | null;
  verificationExpiresAt: Date | null;
  verificationSentAt: Date | null;
  verifiedAt: Date | null;
  verificationConsumedAt: Date | null;
  statusTokenHash: string | null;
  orgId: string | null;
  failureCode: string | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type CreateSignupInput = {
  id: string;
  email: string;
  slug: string;
  /** Canonical supported site default; persisted so verification/retry carry the same choice. */
  defaultLocale: string;
  verificationTokenHash: string;
  verificationExpiresAt: Date;
  now: Date;
};

export type SignupPatch = {
  /** Moving the claim to a different hostname (a request repeated with a corrected slug). */
  slug?: string;
  /** A repeat request may change the chosen default; persisted with the rotated token. */
  defaultLocale?: string;
  status?: SignupStatus;
  verificationTokenHash?: string | null;
  verificationSentAt?: Date | null;
  verificationExpiresAt?: Date | null;
  verifiedAt?: Date | null;
  statusTokenHash?: string | null;
  orgId?: string | null;
  failureCode?: string | null;
  lastError?: string | null;
};

/** What one housekeeping pass did; every number is logged, so an operator can see retention working. */
export type SignupSweepResult = {
  /** Unverified claims whose window closed (their token hash and reservation are released). */
  expired: number;
  /** Abandoned rows past the retention window, deleted (the PII goes with them). */
  purged: number;
  /** Status tokens dropped from terminal rows past their usefulness. */
  statusTokensCleared: number;
};

export interface SignupStore {
  /** Throws the storage error when a live email or slug already holds the reservation. */
  create(input: CreateSignupInput): Promise<SignupRow>;
  get(id: string): Promise<SignupRow | null>;
  /** The row currently reserving this email, if any (state other than `expired`/`failed`). */
  findLiveByEmail(email: string): Promise<SignupRow | null>;
  findLiveBySlug(slug: string): Promise<SignupRow | null>;
  findByVerificationTokenHash(hash: string): Promise<SignupRow | null>;
  findByStatusTokenHash(hash: string): Promise<SignupRow | null>;
  update(id: string, patch: SignupPatch): Promise<SignupRow>;
  /**
   * Spend the verification token and prove the address, atomically.
   *
   * Three conditions in the one `WHERE`, because all three are the same fact — "this link is a valid, unspent,
   * unexpired claim":
   *
   *  - `token_hash = $1`: the link is this row's;
   *  - `verification_consumed_at is null`: single use, so two clicks cannot both pass;
   *  - `verification_expires_at > now()`: the 24 h the email promises is enforced here, not only in the mail copy.
   *
   * It also re-establishes the reservation (`status = 'verified'` when the row has no org yet), which means a
   * unique violation here *is* the "another live claim took this email or slug" case — caught by the caller before
   * any org is created, instead of failing later on an update with an orphan org already built.
   */
  consumeVerification(input: {
    tokenHash: string;
    statusTokenHash: string;
    now: Date;
  }): Promise<SignupRow | null>;
  /**
   * Housekeeping, called from the request path (bounded, cheap):
   *  - expire unverified claims past their window and **null their token hash** (an expired link must not stay
   *    matchable), releasing the email/slug reservation;
   *  - delete abandoned rows (never verified, no tenant) past the retention window, so unverified PII does not
   *    live forever;
   *  - drop the anonymous status token of terminal rows after the window in which a client could still want it.
   */
  sweep(now: Date): Promise<SignupSweepResult>;
}

/** Fixed-window counter. `hit` is atomic; a limiter that can be raced is not a limit. */
export interface SignupRateLimiter {
  hit(input: {
    key: string;
    limit: number;
    windowMs: number;
    now: Date;
  }): Promise<{ allowed: boolean; retryAfterSeconds: number }>;
}

/** One bucket: how many calls, over how long. Named so a call site cannot pass a bare number. */
export type SignupBucket = { limit: number; windowMs: number };

/**
 * Every limit the flow applies, in one place.
 *
 * The shape is the forms precedent (`domains/forms/submissions.service.ts`): a bucket **per address** when the
 * edge stamped one, and a **shared** bucket when it did not. The shared bucket is per *minute* rather than per ten
 * minutes — ten times looser over time — because an unaddressed caller is indistinguishable from every other
 * unaddressed caller, so a tight shared bucket would let one stranger close signup for everyone (the defect this
 * replaced). It is still a bound, not an open door.
 *
 * Status polling is deliberately **not** address-keyed: it is keyed by the status token. A progress screen is not
 * an attack surface, and a shared bucket there would throttle every customer's poll at once.
 *
 * The slug probe gets its own bucket: it is anonymous and costs two indexed reads, and the debounced input on the
 * form calls it once per pause — 60/min per address is far above a person typing and far below a scanner.
 */
export type SignupLimits = {
  requestPerAddress: SignupBucket;
  requestShared: SignupBucket;
  requestPerEmail: SignupBucket;
  verifyPerAddress: SignupBucket;
  verifyShared: SignupBucket;
  statusPerToken: SignupBucket;
  /** The availability probe: two indexed reads per call, so it gets its own bucket rather than riding on signup's. */
  slugPerAddress: SignupBucket;
  slugShared: SignupBucket;
  /** How long a verification link is good for. Enforced by the CAS, promised by the email. */
  verificationTtlMs: number;
  /** A re-send after this long rotates the token; a faster repeat sends nothing (it is the same request). */
  resendCooldownMs: number;
  /** Abandoned (never verified, no tenant) rows older than this are deleted. */
  abandonedRetentionMs: number;
  /** A terminal row's polling token stops working after this; the signup itself stays. */
  statusTokenTtlMs: number;
};

/**
 * The two emails this flow sends.
 *
 * A port, not a call into the comms domain: signup owns *when* a message must go and what it must contain, while
 * the mail transport (Resend/SES/SMTP through `notifications`) is composition's business. `queued: false` is
 * accepted rather than fatal — a mail transport that cannot enqueue must not turn a recorded signup into a 500,
 * and the response is the same either way (it must not reveal anything). `queued: true` means the transport
 * accepted the message for delivery; the relay can still fail afterwards (no comms credentials in dev).
 */
export type SignupMailPort = {
  sendVerification(input: { to: string; slug: string; url: string }): Promise<{ queued: boolean }>;
  sendAlreadyRegistered(input: { to: string; loginUrl: string }): Promise<{ queued: boolean }>;
};

/**
 * The set-password link for the signup owner (RFC §6.3): requests a fresh ZITADEL `returnCode` and builds the
 * `/login?userID=…&code=…&orgID=…&redirect=%2Fadmin` URL. Composition binds the shared auth issuer to this
 * narrow shape with the invite redirect, so the signup domain never learns the admin path or the URL format.
 */
export type SignupOwnerLinkPort = {
  issue(input: { orgId: string; userId: string; slug: string }): Promise<{ url: string }>;
};

/**
 * The branded set-password email for the signup owner. Composition binds the shared Noname mail (`platform` org
 * sender; the ready screen keeps its Forgot-password fallback). `queued` is transport enqueue acceptance only; an enqueue failure reports
 * `queued:false` and never fails the signup — the ready screen keeps its Forgot-password fallback.
 */
export type SignupOwnerMailPort = {
  send(input: {
    orgId: string;
    userId: string;
    to: string;
    slug: string;
    url: string;
  }): Promise<{ queued: boolean }>;
};

/**
 * The slice of the existing provisioning pipeline signup drives.
 *
 * Narrow on purpose: signup must **reuse** the operator path (org, project grant, eval account, layouts, owner
 * invite, queue, retries) rather than grow a second one, but it has no business calling `offboard` or
 * `backfill`. Composition adapts `ProvisioningService` to this shape, so the reuse is one adapter, not a copy.
 */
export type SignupProvisioningPort = {
  /** Creates the org and the provisioning record, then hands the run to the queue. Idempotent by `idempotencyKey`. */
  start(input: {
    slug: string;
    /** The explicit public-site default carried from the signup row into provisioning. */
    defaultLocale: string;
    idempotencyKey: string;
    requestedBy: string;
  }): Promise<{ orgId: string; created: boolean }>;
  /**
   * Re-run (or re-enqueue) an existing record whose run failed.
   *
   * `start` deliberately does nothing for a record that is not `pending` — it is an idempotent *create*. A failed
   * provisioning record therefore stays failed unless something resumes it, and the surprising version of that is
   * a retry endpoint that reports "we tried again" while nothing runs. This is that something.
   */
  resume(orgId: string): Promise<void>;
  /**
   * Makes the signup's address the tenant's first human admin (`ORG_OWNER` + first-admin roles). Idempotent by
   * email. Returns the invited user's IdP id (from `steps.invite.detail`), or `null` when the step carried none,
   * so the owner link/mail can be issued for the right user.
   */
  invite(orgId: string, email: string): Promise<{ userId: string | null }>;
  /** Provisioning progress, for the poll endpoint. Null when no record exists (yet). */
  get(orgId: string): Promise<ProvisioningProgress | null>;
};

export type ProvisioningProgress = {
  state: "pending" | "in_progress" | "ready" | "failed";
  steps: Record<string, { status: "pending" | "done" | "failed" | "unknown" } | undefined>;
  /**
   * When the record last moved, and how many runs it has had.
   *
   * `in_progress` alone cannot distinguish "the queue is working" from "the worker died and nobody reclaimed it";
   * with the timestamp a stalled run is an observable fact instead of a screen that spins forever, and `retry` is
   * allowed to resume it past a threshold.
   */
  updatedAt: string | null;
  attempts: number;
};

/** Absolute URLs the flow needs; composition knows the deployment's hosts, the domain does not. */
export type SignupUrls = {
  /** The link in the verification email: the client's signup page with `?token=`. */
  verifyUrl(token: string): string;
  /** The tenant's own admin sign-in URL (`{storeOrigin}/login?redirect=%2Fadmin`), once the slug is its hostname. */
  loginUrl(slug: string): string;
};
