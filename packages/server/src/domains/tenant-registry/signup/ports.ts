import type { SignupStatus } from "./schema";

/** One signup row as the service sees it. The token *hashes* are here; the tokens themselves never are. */
export type SignupRow = {
  id: string;
  email: string;
  slug: string;
  status: SignupStatus;
  verificationTokenHash: string | null;
  verificationExpiresAt: Date | null;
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
  verificationTokenHash: string;
  verificationExpiresAt: Date;
  now: Date;
};

export type SignupPatch = {
  /** Moving the claim to a different hostname (a request repeated with a corrected slug). */
  slug?: string;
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
   * This is the single-use guarantee: one `UPDATE … WHERE token_hash = $1 AND verification_consumed_at IS NULL`,
   * so two concurrent clicks on the same link cannot both succeed, and a replay answers `null` rather than
   * creating a second tenant. It also stamps the status token in the same statement, because a row that is
   * verified must never exist without a way to poll it.
   */
  consumeVerification(input: {
    tokenHash: string;
    statusTokenHash: string;
    now: Date;
  }): Promise<SignupRow | null>;
  /** Release the reservations of signups whose verification window closed. Returns rows released. */
  expireStale(now: Date): Promise<number>;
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

/**
 * The two emails this flow sends.
 *
 * A port, not a call into the comms domain: signup owns *when* a message must go and what it must contain, while
 * the mail transport (Resend/SES/SMTP through `notifications`) is composition's business. `delivered: false` is
 * accepted rather than fatal — an unreachable mail transport must not turn a recorded signup into a 500, and the
 * response is the same either way (it must not reveal anything).
 */
export type SignupMailPort = {
  sendVerification(input: {
    to: string;
    slug: string;
    url: string;
  }): Promise<{ delivered: boolean }>;
  sendAlreadyRegistered(input: { to: string; loginUrl: string }): Promise<{ delivered: boolean }>;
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
    idempotencyKey: string;
    requestedBy: string;
  }): Promise<{ orgId: string; created: boolean }>;
  /** Makes the signup's address the tenant's first human admin (`ORG_OWNER`). Idempotent by email. */
  invite(orgId: string, email: string): Promise<void>;
  /** Provisioning progress, for the poll endpoint. Null when no record exists (yet). */
  get(orgId: string): Promise<ProvisioningProgress | null>;
};

export type ProvisioningProgress = {
  state: "pending" | "in_progress" | "ready" | "failed";
  steps: Record<string, { status: "pending" | "done" | "failed" | "unknown" } | undefined>;
};

/** Absolute URLs the flow needs; composition knows the deployment's hosts, the domain does not. */
export type SignupUrls = {
  /** The link in the verification email: the client's signup page with `?token=`. */
  verifyUrl(token: string): string;
  /** The tenant's own sign-in URL, once the slug is its hostname. */
  loginUrl(slug: string): string;
};
