import { sql } from "drizzle-orm";
import {
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * The authoritative avatar pointer projection (H1).
 *
 * The pointer used to be read from ZITADEL user metadata on every `/session` and every image request, which made a
 * profile-photo read a dependency of every admin page and put two IdP round-trips in the hot path. This table is the
 * local, indexed read model: `(org_id, user_id)` is the natural key, the row exists only because a staff member
 * uploaded through the self-service route, and ZITADEL metadata is written through **best effort** for portability.
 *
 * The object key is stored, not derived, so a row can be verified against the key layout (`avatar-key.ts`) before it is
 * used to read bytes: a tampered row is a dangling pointer, never a cross-tenant read.
 */
export const authAvatarPointers = pgTable(
  "auth_avatar_pointers",
  {
    orgId: text("org_id").notNull(),
    userId: text("user_id").notNull(),
    version: text("version").notNull(),
    objectKey: text("object_key").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // One pointer per person per tenant: an upsert replaces the previous version's address atomically. A cross-tenant
    // `deleteByUser` index is deferred to the C2 hard-delete migration; there is no production caller today.
    pk: primaryKey({ columns: [t.orgId, t.userId] }),
  }),
);

/**
 * Durable intent for admin lifecycle writes (D-021 residual 1).
 *
 * A ZITADEL write and a local audit insert cannot share a transaction. This row is the durable side of that gap:
 * it is written **before** the IdP call with the exact audit payload and occurrence time, marked `provider_applied`
 * once the provider accepts the write, and only then audited. If the audit sink fails, the intent survives and the
 * next request for the same action finalizes it instead of meeting the state guard with a 409.
 *
 * It is an operation protocol, not a second audit log: `metadata` is cleared when `status` becomes `finalized`, so
 * the evidence chain remains the single record of what happened and to whom. The partial unique index allows one
 * open attempt per `(org, target, action)`; completed and failed attempts are history.
 */
export const authLifecycleAttempts = pgTable(
  "auth_lifecycle_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    action: text("action").notNull(),
    targetUserId: text("target_user_id").notNull(),
    /**
     * The target's staff role when the attempt began, for retry authority checks. Self-service profile attempts carry
     * null because the caller is the target and the admin cap does not apply.
     */
    targetRole: text("target_role"),
    actorId: text("actor_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    /** pending → provider_applied → finalized, or pending → failed when the IdP refused the write. */
    status: text("status").notNull(),
    /** Captured inside the org lock, immediately before the IdP write; threaded to the audit row unchanged. */
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    /** The audit payload while the attempt is open; cleared on finalization so evidence stays authoritative. */
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    failureReason: text("failure_reason"),
    providerAppliedAt: timestamp("provider_applied_at", { withTimezone: true }),
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("auth_lifecycle_attempts_org_idempotency_idx").on(
      table.orgId,
      table.idempotencyKey,
    ),
    uniqueIndex("auth_lifecycle_attempts_open_target_idx")
      .on(table.orgId, table.targetUserId, table.action)
      .where(sql`${table.status} IN ('pending', 'provider_applied')`),
    index("auth_lifecycle_attempts_org_target_idx").on(
      table.orgId,
      table.targetUserId,
      table.status,
    ),
    /**
     * Retention sweep: terminal attempts (`finalized`/`failed`) whose terminal transition is older than the window.
     * Declared here so `db:generate` keeps it; created concurrently in `drizzle/concurrent/0030_*` because the table is
     * written on every lifecycle request and a non-concurrent build would hold a write lock.
     */
    index("auth_lifecycle_attempts_status_updated_idx").on(table.status, table.updatedAt),
  ],
);
