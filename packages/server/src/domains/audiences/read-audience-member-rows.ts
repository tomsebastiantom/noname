import { and, desc, eq, gte, isNull, lt, or } from "drizzle-orm";
import type { Database } from "../../drizzle";
import { audienceAssignments, audienceDefinitions } from "./schema";

/**
 * The `audiences.members` read port (RFC-REPORTS-001 §5: "audiences membership, one row per contact").
 *
 * **Why not `AudienceMembershipService`.** It answers two request-time questions — "is this user in an audience?" and "who
 * is in this audience right now?" — and the second returns bare user ids with a `limit`, no window, no timestamps, and no
 * way to page past the page. An export needs the assignment itself (`assignedAt`, `expiresAt`, `revokedAt`,
 * `definitionVersion`, `sourceActivityId`) and a bound the caller controls, so it gets a read port instead of a widened
 * service signature. The service and its adapters are untouched.
 *
 * **Why the audience is required and validated.** An export filtered by an audience key that does not exist would produce
 * an empty file, and an empty file reads as "this audience has no members" — a data question answered wrongly. So the
 * dataset refuses an unknown key before it queries.
 */

export type AudienceMemberState = "active" | "all";

export interface AudienceMemberRow {
  userId: string;
  audienceKey: string;
  assignedAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  definitionVersion: number;
  sourceActivityId: string;
}

export interface AudienceMemberQuery {
  orgId: string;
  audienceKey: string;
  /** `active` = not revoked and not expired **as of `asOf`**; `all` = every assignment, for the audit trail. */
  state: AudienceMemberState;
  asOf: Date;
  /** Inclusive lower bound on `assignedAt`. */
  from: Date | null;
  /** Exclusive upper bound. */
  to: Date | null;
  limit: number;
}

/** What the dataset may know about an audience beyond its members: the key exists and its lifecycle status. */
export interface AudienceSummary {
  key: string;
  status: string;
  activeVersion: number | null;
}

export interface AudienceMemberRowSource {
  audience(orgId: string, audienceKey: string): Promise<AudienceSummary | null>;
  rows(query: AudienceMemberQuery): Promise<AudienceMemberRow[]>;
}

export function createPostgresAudienceMemberRowSource(db: Database): AudienceMemberRowSource {
  return {
    async audience(orgId, audienceKey) {
      const [definition] = await db
        .select({
          key: audienceDefinitions.key,
          status: audienceDefinitions.status,
          activeVersion: audienceDefinitions.activeVersion,
        })
        .from(audienceDefinitions)
        .where(and(eq(audienceDefinitions.orgId, orgId), eq(audienceDefinitions.key, audienceKey)))
        .limit(1);
      return definition
        ? {
            key: definition.key,
            status: definition.status,
            activeVersion: definition.activeVersion ?? null,
          }
        : null;
    },

    async rows({ orgId, audienceKey, state, asOf, from, to, limit }) {
      // Bounded by the dataset cap (the caller asks for cap + 1), never by a page size.
      const bounded = Math.min(Math.max(limit, 1), 25_001);
      const where = [
        eq(audienceAssignments.orgId, orgId),
        eq(audienceAssignments.audienceKey, audienceKey),
      ];
      if (state === "active") {
        // "Active" is both conditions: a revoked assignment is gone, and an expired one is gone from `asOf` onward.
        const notRevoked = isNull(audienceAssignments.revokedAt);
        const notExpired = or(
          isNull(audienceAssignments.expiresAt),
          gte(audienceAssignments.expiresAt, asOf),
        );
        if (notExpired) where.push(notRevoked, notExpired);
      }
      if (from) where.push(gte(audienceAssignments.assignedAt, from));
      if (to) where.push(lt(audienceAssignments.assignedAt, to));

      const rows = await db
        .select({
          userId: audienceAssignments.userId,
          audienceKey: audienceAssignments.audienceKey,
          assignedAt: audienceAssignments.assignedAt,
          expiresAt: audienceAssignments.expiresAt,
          revokedAt: audienceAssignments.revokedAt,
          definitionVersion: audienceAssignments.definitionVersion,
          sourceActivityId: audienceAssignments.sourceActivityId,
        })
        .from(audienceAssignments)
        .where(and(...where))
        .orderBy(desc(audienceAssignments.assignedAt), desc(audienceAssignments.id))
        .limit(bounded);

      return rows.map((row) => ({
        ...row,
        expiresAt: row.expiresAt ?? null,
        revokedAt: row.revokedAt ?? null,
      }));
    },
  };
}
