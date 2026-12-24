import { and, eq, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import type { Database } from "../../../../drizzle";
import { NotFoundError, StorageError } from "../../../../kernel/errors/domain-error";
import type {
  CreateSignupInput,
  SignupPatch,
  SignupRateLimiter,
  SignupRow,
  SignupStore,
  SignupSweepResult,
} from "../ports";
import { type SignupStatus, signupRateLimits, tenantSignups } from "../schema";

type Row = typeof tenantSignups.$inferSelect;

function mapRow(row: Row): SignupRow {
  return {
    id: row.id,
    email: row.email,
    slug: row.slug,
    defaultLocale: row.defaultLocale,
    status: row.status as SignupStatus,
    verificationTokenHash: row.verificationTokenHash,
    verificationExpiresAt: row.verificationExpiresAt,
    verificationSentAt: row.verificationSentAt,
    verifiedAt: row.verifiedAt,
    verificationConsumedAt: row.verificationConsumedAt,
    statusTokenHash: row.statusTokenHash,
    orgId: row.orgId,
    failureCode: row.failureCode,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * The reservation predicate, spelled once.
 *
 * It must match `tenant_signups_email_live_uq` / `_slug_live_uq` exactly: a lookup that considers a row live
 * while the index does not (or the reverse) is how a duplicate claim slips past the check and fails at INSERT.
 * `failed` rows stay in the set while they own a tenant org (`org_id is not null`).
 */
const RESERVING = or(
  inArray(tenantSignups.status, ["pending_email", "verified", "provisioning", "ready"]),
  isNotNull(tenantSignups.orgId),
);

/** Retention windows, as SQL intervals — the numbers live in the service's limits so there is one source. */
function daysAgo(at: Date, days: number): Date {
  return new Date(at.getTime() - days * 24 * 60 * 60_000);
}

export type SignupRetention = {
  /** Abandoned (never verified, no tenant) rows older than this are deleted. */
  abandonedRetentionDays: number;
  /** A terminal row's polling token stops working after this. */
  statusTokenTtlDays: number;
};

export const DEFAULT_SIGNUP_RETENTION: SignupRetention = {
  abandonedRetentionDays: 30,
  statusTokenTtlDays: 7,
};

export function createSignupPostgresStore(
  db: Database,
  retention: SignupRetention = DEFAULT_SIGNUP_RETENTION,
): SignupStore {
  return {
    async create(input: CreateSignupInput) {
      const [row] = await db
        .insert(tenantSignups)
        .values({
          id: input.id,
          email: input.email,
          slug: input.slug,
          defaultLocale: input.defaultLocale,
          status: "pending_email",
          verificationTokenHash: input.verificationTokenHash,
          verificationSentAt: input.now,
          verificationExpiresAt: input.verificationExpiresAt,
          createdAt: input.now,
          updatedAt: input.now,
        })
        .returning();
      if (!row)
        throw new StorageError("signup insert returned no row", { table: "tenant_signups" });
      return mapRow(row);
    },

    async get(id) {
      const [row] = await db.select().from(tenantSignups).where(eq(tenantSignups.id, id));
      return row ? mapRow(row) : null;
    },

    async findLiveByEmail(email) {
      const [row] = await db
        .select()
        .from(tenantSignups)
        .where(and(eq(tenantSignups.email, email), RESERVING))
        .limit(1);
      return row ? mapRow(row) : null;
    },

    async findLiveBySlug(slug) {
      const [row] = await db
        .select()
        .from(tenantSignups)
        .where(and(eq(tenantSignups.slug, slug), RESERVING))
        .limit(1);
      return row ? mapRow(row) : null;
    },

    async findByVerificationTokenHash(hash) {
      const [row] = await db
        .select()
        .from(tenantSignups)
        .where(eq(tenantSignups.verificationTokenHash, hash))
        .limit(1);
      return row ? mapRow(row) : null;
    },

    async findByStatusTokenHash(hash) {
      const [row] = await db
        .select()
        .from(tenantSignups)
        .where(eq(tenantSignups.statusTokenHash, hash))
        .limit(1);
      return row ? mapRow(row) : null;
    },

    async update(id, patch: SignupPatch) {
      const [row] = await db
        .update(tenantSignups)
        .set({
          ...(patch.slug ? { slug: patch.slug } : {}),
          ...(patch.defaultLocale !== undefined ? { defaultLocale: patch.defaultLocale } : {}),
          ...(patch.status ? { status: patch.status } : {}),
          ...(patch.verificationTokenHash !== undefined
            ? { verificationTokenHash: patch.verificationTokenHash }
            : {}),
          ...(patch.verificationSentAt !== undefined
            ? { verificationSentAt: patch.verificationSentAt }
            : {}),
          ...(patch.verificationExpiresAt !== undefined
            ? { verificationExpiresAt: patch.verificationExpiresAt }
            : {}),
          ...(patch.verifiedAt !== undefined ? { verifiedAt: patch.verifiedAt } : {}),
          ...(patch.statusTokenHash !== undefined
            ? { statusTokenHash: patch.statusTokenHash }
            : {}),
          ...(patch.orgId !== undefined ? { orgId: patch.orgId } : {}),
          ...(patch.failureCode !== undefined ? { failureCode: patch.failureCode } : {}),
          ...(patch.lastError !== undefined ? { lastError: patch.lastError } : {}),
          updatedAt: new Date(),
        })
        .where(eq(tenantSignups.id, id))
        .returning();
      if (!row) throw new NotFoundError("Signup", id);
      return mapRow(row);
    },

    /**
     * The single-use, unexpired CAS.
     *
     * `verification_consumed_at is null` is the single-use guarantee: two concurrent clicks on one link, or a mail
     * scanner following it and the person following it again, cannot both pass. `verification_expires_at > now()`
     * is the lifetime the email promises — without it a three-day-old link provisions a tenant while the message
     * says 24 hours.
     *
     * The status update is not cosmetic: `status = 'verified'` for a row with no org re-establishes the
     * email/slug reservation in the same statement, so the unique indexes catch "another live claim took it"
     * *here*, before any ZITADEL org exists, instead of on a later update that would leave an orphan org.
     * `verified_at` is set in the same statement so "the address is proven" and "the token is gone" are one fact.
     */
    async consumeVerification({ tokenHash, statusTokenHash, now }) {
      const [row] = await db
        .update(tenantSignups)
        .set({
          verificationConsumedAt: now,
          // Raw SQL over a column needs the timestamp as an ISO string: drizzle binds a `Date` in an sql fragment
          // without its type, and postgres-js then refuses it in the text encoder.
          verifiedAt: sql`coalesce(${tenantSignups.verifiedAt}, ${now.toISOString()}::timestamptz)`,
          status: sql`case when ${tenantSignups.orgId} is null then 'verified' else ${tenantSignups.status} end`,
          statusTokenHash,
          updatedAt: now,
        })
        .where(
          and(
            eq(tenantSignups.verificationTokenHash, tokenHash),
            sql`${tenantSignups.verificationConsumedAt} is null`,
            sql`${tenantSignups.verificationExpiresAt} > ${now.toISOString()}::timestamptz`,
          ),
        )
        .returning();
      return row ? mapRow(row) : null;
    },

    /**
     * Housekeeping, in one pass and three statements.
     *
     * 1. **Expire** unverified claims whose window closed. The token hash is nulled, not left in place: an expired
     *    link must not remain matchable, and the row must stop reserving its email and slug.
     * 2. **Purge** abandoned rows — never verified, no tenant — past the retention window. That is the unverified
     *    PII this table would otherwise keep forever.
     * 3. **Retire** polling tokens of terminal rows: a finished signup does not need a readable bearer for a week.
     *
     * A row that owns a tenant is never touched by 1 or 2: it is a customer record, and its lifecycle is the
     * tenant's (offboard/delete/purge), not this sweep's.
     */
    async sweep(now): Promise<SignupSweepResult> {
      const expired = await db
        .update(tenantSignups)
        .set({
          status: "failed",
          failureCode: "verification_expired",
          verificationTokenHash: null,
          lastError: "the verification window closed before the address was verified",
          updatedAt: now,
        })
        .where(
          and(
            eq(tenantSignups.status, "pending_email"),
            lt(tenantSignups.verificationExpiresAt, now),
          ),
        )
        .returning({ id: tenantSignups.id });

      const purged = await db
        .delete(tenantSignups)
        .where(
          and(
            sql`${tenantSignups.orgId} is null`,
            sql`${tenantSignups.verifiedAt} is null`,
            inArray(tenantSignups.status, ["failed"]),
            lt(tenantSignups.updatedAt, daysAgo(now, retention.abandonedRetentionDays)),
          ),
        )
        .returning({ id: tenantSignups.id });

      const cleared = await db
        .update(tenantSignups)
        .set({ statusTokenHash: null, updatedAt: now })
        .where(
          and(
            isNotNull(tenantSignups.statusTokenHash),
            inArray(tenantSignups.status, ["ready"]),
            lt(tenantSignups.updatedAt, daysAgo(now, retention.statusTokenTtlDays)),
          ),
        )
        .returning({ id: tenantSignups.id });

      return {
        expired: expired.length,
        purged: purged.length,
        statusTokensCleared: cleared.length,
      };
    },
  };
}

/**
 * The fixed-window limiter.
 *
 * The window index is part of the **key**, so a new window is a new row and the increment is an unconditional
 * `count = count + 1` — an atomic upsert with no read-modify-write, no clock arithmetic in SQL that a timezone or
 * a test fake could get wrong, and no "the TTL was lost so the key is permanent" failure mode the Redis counter
 * had to patch around.
 *
 * Expired rows are swept when a subject starts a fresh window, which is once per subject per window: cheap, and
 * self-limiting even when a caller is not.
 */
export function createSignupRateLimiter(db: Database): SignupRateLimiter {
  return {
    async hit({ key, limit, windowMs, now }) {
      const windowIndex = Math.floor(now.getTime() / windowMs);
      const windowStart = new Date(windowIndex * windowMs);
      const expiresAt = new Date(windowStart.getTime() + windowMs);
      const scopedKey = `${key}:${windowIndex}`;

      const [row] = await db
        .insert(signupRateLimits)
        .values({ key: scopedKey, windowStart, count: 1, expiresAt })
        .onConflictDoUpdate({
          target: signupRateLimits.key,
          set: { count: sql`${signupRateLimits.count} + 1` },
        })
        .returning({ count: signupRateLimits.count, expiresAt: signupRateLimits.expiresAt });
      if (!row)
        throw new StorageError("rate-limit upsert returned no row", {
          table: "signup_rate_limits",
        });

      if (row.count === 1) {
        // A fresh window for this subject: the same moment is a good time to drop windows nobody will read again.
        await db.delete(signupRateLimits).where(lt(signupRateLimits.expiresAt, now));
      }

      const retryAfterMs = (row.expiresAt as Date).getTime() - now.getTime();
      return {
        allowed: row.count <= limit,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      };
    },
  };
}
