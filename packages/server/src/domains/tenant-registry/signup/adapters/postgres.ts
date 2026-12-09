import { and, eq, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import type { Database } from "../../../../drizzle";
import { NotFoundError, StorageError } from "../../../../kernel/errors/domain-error";
import type {
  CreateSignupInput,
  SignupPatch,
  SignupRateLimiter,
  SignupRow,
  SignupStore,
} from "../ports";
import { SIGNUP_STATUSES, type SignupStatus, signupRateLimits, tenantSignups } from "../schema";

type Row = typeof tenantSignups.$inferSelect;

function mapRow(row: Row): SignupRow {
  return {
    id: row.id,
    email: row.email,
    slug: row.slug,
    status: row.status as SignupStatus,
    verificationTokenHash: row.verificationTokenHash,
    verificationExpiresAt: row.verificationExpiresAt,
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

export function createSignupPostgresStore(db: Database): SignupStore {
  return {
    async create(input: CreateSignupInput) {
      const [row] = await db
        .insert(tenantSignups)
        .values({
          id: input.id,
          email: input.email,
          slug: input.slug,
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
     * The single-use CAS.
     *
     * `verification_consumed_at is null` is the whole guarantee: two concurrent clicks on one link, or a mail
     * scanner following it and the person following it again, cannot both pass. `verified_at` is set in the same
     * statement so "the address is proven" and "the token is gone" are one fact, never two that disagree.
     */
    async consumeVerification({ tokenHash, statusTokenHash, now }) {
      const [row] = await db
        .update(tenantSignups)
        .set({
          verificationConsumedAt: now,
          // Raw SQL over a column needs the timestamp as an ISO string: drizzle binds a `Date` in an sql fragment
          // without its type, and postgres-js then refuses it in the text encoder.
          verifiedAt: sql`coalesce(${tenantSignups.verifiedAt}, ${now.toISOString()}::timestamptz)`,
          status: sql`case when ${tenantSignups.status} = 'pending_email' then 'verified' else ${tenantSignups.status} end`,
          statusTokenHash,
          updatedAt: now,
        })
        .where(
          and(
            eq(tenantSignups.verificationTokenHash, tokenHash),
            sql`${tenantSignups.verificationConsumedAt} is null`,
          ),
        )
        .returning();
      return row ? mapRow(row) : null;
    },

    /**
     * Release the reservations of signups nobody verified.
     *
     * Only `pending_email` rows: a verified or provisioning one already holds a tenant (or the right to create
     * one), and expiring it would revoke a claim the customer still intends to complete.
     */
    async expireStale(now) {
      const rows = await db
        .update(tenantSignups)
        .set({
          status: "failed",
          failureCode: "verification_expired",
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
      return rows.length;
    },
  };
}

/**
 * The fixed-window limiter.
 *
 * The window index is part of the **key**, so a new window is a new row and the increment is an unconditional
 * `count = count + 1` — an atomic upsert with no read-modify-write, no clock arithmetic in SQL that a
 * timezone or a test fake could get wrong, and no "the TTL was lost so the key is permanent" failure mode the
 * Redis counter had to patch around.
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

/** The statuses the API accepts, re-exported so a store test can assert the closed set rather than type it. */
export { SIGNUP_STATUSES };
