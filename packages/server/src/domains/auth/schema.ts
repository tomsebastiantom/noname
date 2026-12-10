import { index, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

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
    // One pointer per person per tenant: an upsert replaces the previous version's address atomically.
    pk: primaryKey({ columns: [t.orgId, t.userId] }),
    // `deleteByUser` spans tenants and filters on the user alone; the composite primary key cannot serve it.
    userIdx: index("auth_avatar_pointers_user_id_idx").on(t.userId),
  }),
);
