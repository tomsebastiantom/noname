import { and, desc, eq, gte, lt } from "drizzle-orm";
import type { Database } from "../../drizzle";
import { commsDeliveries } from "./schema";

/**
 * The `comms.deliveries` read port (RFC-REPORTS-001 §5: "delivery + status timeline").
 *
 * **The recipient address is deliberately not a column.** RFC §5 gives this dataset `analytics:view`, which is the
 * analyst role's key; `tenant:manage` is what guards the contact list, and `audiences.members` is the dataset that
 * requires it. Putting `to_address` in a file an analyst may create would turn `analytics:view` into a contact-export
 * permission — the reason the permission table was made readable in one file in the first place. The delivery row is the
 * operational record: what channel, which provider, which trigger, what status, when. The subject stays an opaque
 * `user_id`, and the address is available through the contact surface that already guards it.
 *
 * New file only: the notifications service and its adapters are untouched.
 */

export interface DeliveryRow {
  id: string;
  createdAt: Date;
  channel: string;
  provider: string;
  purpose: string;
  status: string;
  trigger: string;
  templateId: string;
  attemptCount: number;
  sentAt: Date | null;
  queuedAt: Date | null;
}

export interface DeliveryRowsQuery {
  orgId: string;
  /** Inclusive lower bound on `createdAt`. */
  from: Date | null;
  /** Exclusive upper bound. */
  to: Date | null;
  /** Closed set supplied by the dataset; already validated, so the query only has to apply it. */
  channel: string | null;
  status: string | null;
  limit: number;
}

export interface DeliveryRowSource {
  rows(query: DeliveryRowsQuery): Promise<DeliveryRow[]>;
}

export function createPostgresDeliveryRowSource(db: Database): DeliveryRowSource {
  return {
    async rows({ orgId, from, to, channel, status, limit }) {
      // The bound is the caller's (the export service asks for the dataset cap + 1). A clamp here would duplicate the
      // cap and silently truncate once the cap were raised past it.
      const bounded = Math.max(Math.floor(limit), 0);
      const where = [eq(commsDeliveries.orgId, orgId)];
      if (from) where.push(gte(commsDeliveries.createdAt, from));
      if (to) where.push(lt(commsDeliveries.createdAt, to));
      if (channel) where.push(eq(commsDeliveries.channel, channel));
      if (status) where.push(eq(commsDeliveries.status, status));

      const rows = await db
        .select({
          id: commsDeliveries.id,
          createdAt: commsDeliveries.createdAt,
          channel: commsDeliveries.channel,
          provider: commsDeliveries.provider,
          purpose: commsDeliveries.purpose,
          status: commsDeliveries.status,
          trigger: commsDeliveries.trigger,
          templateId: commsDeliveries.templateId,
          attemptCount: commsDeliveries.attemptCount,
          sentAt: commsDeliveries.sentAt,
          queuedAt: commsDeliveries.queuedAt,
        })
        .from(commsDeliveries)
        .where(and(...where))
        .orderBy(desc(commsDeliveries.createdAt), desc(commsDeliveries.id))
        .limit(bounded);

      return rows.map((row) => ({
        id: row.id,
        createdAt: row.createdAt,
        channel: row.channel,
        provider: row.provider,
        purpose: row.purpose ?? "",
        status: row.status,
        trigger: row.trigger ?? "",
        templateId: row.templateId ?? "",
        attemptCount: row.attemptCount,
        sentAt: row.sentAt ?? null,
        queuedAt: row.queuedAt ?? null,
      }));
    },
  };
}
