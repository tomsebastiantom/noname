import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

/**
 * A self-serve signup request, from "I typed an email" to "my store exists".
 *
 * Why a table and not a job: the row is the only place that can hold the three facts the flow needs across
 * three different requests — the email (proven by the token), the claimed slug (reserved before the tenant
 * exists), and the tenant it became. A queue job cannot be the record of an unverified claim, because the
 * verification arrives minutes later, from a mail client, in another session.
 *
 * **The token is stored hashed.** A database read (a backup, a log-scraping replica, a support query) must not
 * be enough to verify somebody else's address. Same reason for `status_token_hash`: it is a bearer credential
 * for the anonymous status endpoint.
 *
 * `last_error` is diagnosis for operators and is never served: the anonymous status endpoint answers an aggregate
 * code (`provisioning_failed`), because provider text can name keys, endpoints or another tenant.
 */
export const tenantSignups = pgTable(
  "tenant_signups",
  {
    id: text("id").primaryKey(),
    /** Normalized (trimmed, lowercased) before the insert; the unique index is on this form. */
    email: text("email").notNull(),
    slug: text("slug").notNull(),
    /**
     * The explicit public-site default chosen on the public signup form (canonical supported tag).
     *
     * Nullable in the database for rows created before explicit defaults existed; a new request always
     * writes it, and `materialize` fails closed when a legacy row has none instead of inventing `en-US`.
     */
    defaultLocale: text("default_locale"),
    status: text("status").notNull().default("pending_email"),
    /** SHA-256 of the token that was mailed. Null until a request produced one. */
    verificationTokenHash: text("verification_token_hash"),
    verificationSentAt: timestamp("verification_sent_at", { withTimezone: true }),
    verificationExpiresAt: timestamp("verification_expires_at", { withTimezone: true }),
    /**
     * When the address was proven, and when the proving token was spent.
     *
     * Both, because they answer different questions: `verified_at` gates tenant creation, `verification_consumed_at`
     * is the single-use CAS. A token is spent by the first successful verification and never again, even if its
     * signup then fails to provision.
     */
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    verificationConsumedAt: timestamp("verification_consumed_at", { withTimezone: true }),
    /** SHA-256 of the bearer the status/retry endpoints accept. Null until the email is verified. */
    statusTokenHash: text("status_token_hash"),
    /** The tenant this signup became; null until the org exists. */
    orgId: text("org_id"),
    /** Aggregate code for a failed setup, safe to serve. Null unless `status = failed`. */
    failureCode: text("failure_code"),
    /** Operator diagnosis only — never returned by an endpoint. */
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    /**
     * One live claim per email and per slug.
     *
     * `failed` and expired rows are deliberately **outside** the status predicate: a failed row is retried in
     * place (so it keeps its slug), and an expired verification must release both, or an abandoned signup would
     * reserve a hostname forever. `org_id is not null` is inside it, because a signup that failed *after* its
     * tenant org existed still owns both the address and the slug — releasing either would let the same person
     * (or an attacker) claim a second site with them. Postgres partial unique indexes are the only place this
     * can be enforced atomically; a service-level "does it exist?" check is a race with itself.
     */
    uniqueIndex("tenant_signups_email_live_uq")
      .on(table.email)
      .where(
        sql`(status in ('pending_email', 'verified', 'provisioning', 'ready') or org_id is not null)`,
      ),
    uniqueIndex("tenant_signups_slug_live_uq")
      .on(table.slug)
      .where(
        sql`(status in ('pending_email', 'verified', 'provisioning', 'ready') or org_id is not null)`,
      ),
    // Verification tokens are unique so a lookup by hash cannot be ambiguous; nulls are allowed and repeat.
    uniqueIndex("tenant_signups_verification_token_uq").on(table.verificationTokenHash),
    uniqueIndex("tenant_signups_status_token_uq").on(table.statusTokenHash),
    index("tenant_signups_status_idx").on(table.status),
    index("tenant_signups_org_idx").on(table.orgId),
  ],
);

/** Closed set, validated by the API against this rather than a Postgres enum. */
export const SIGNUP_STATUSES = [
  "pending_email",
  "verified",
  "provisioning",
  "ready",
  "failed",
] as const;
export type SignupStatus = (typeof SIGNUP_STATUSES)[number];

/**
 * Statuses that hold their reservation. Shared with the migration's partial indexes and with the service, so a
 * row that stops reserving is one edit.
 */
export const RESERVING_SIGNUP_STATUSES: readonly SignupStatus[] = [
  "pending_email",
  "verified",
  "provisioning",
  "ready",
];

/**
 * Fixed-window abuse counters, in Postgres rather than Redis.
 *
 * A rate limit is a security control, and Redis here is a cache the product already boots without
 * (`startClickHouseEnsure`, `getRedisCacheConnection` with `maxRetriesPerRequest: 1`): a limiter that fails open
 * when the cache is down is not a limiter. One row per `<scope>:<digest>:<window>` and an atomic upsert keeps the
 * count correct across replicas without a second service.
 *
 * The digest is SHA-256 of `<deployment secret>:<subject>` — the subject is an address, an email or a token and is
 * never stored, and the secret (`SIGNUP_HASH_PEPPER`, supplied by composition) is what stops the IPv4 space being
 * reversed out of the key. Same for the signup table's token hashes.
 */
export const signupRateLimits = pgTable(
  "signup_rate_limits",
  {
    /** `<scope>:<sha256(subject + pepper)>`, so a counter cannot be enumerated back to an address. */
    key: text("key").primaryKey(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
    /** `windowStart + windowMs`; a row past it is a new window, and the sweep can drop it. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("signup_rate_limits_expires_idx").on(table.expiresAt)],
);
