import { and, desc, eq, getTableColumns, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { NotFoundError, StorageError } from "../../../kernel/errors/domain-error";
import type { WebhookListPageRequest } from "../pagination";
import type { WebhookOutboundDeliveryDTO, WebhookSubscriptionDTO } from "../ports";

import { webhookOutboundDeliveries, webhookSubscriptions } from "../schema";

export interface WebhookSubscriptionRow {
  id: string;
  orgId: string;
  url: string;
  eventTypes: string[];
  enabled: boolean;
  description: string | null;
  consecutiveFailures: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface WebhookOutboundDeliveryRow {
  id: string;
  orgId: string;
  subscriptionId: string;
  eventType: string;
  eventId: string;
  payload: Record<string, unknown>;
  status: string;
  attemptCount: number;
  lastStatusCode: number | null;
  error: string | null;
  createdAt: Date;
  deliveredAt: Date | null;
}

/** A subscription list row with its exact sort key for the cursor position. */
export interface WebhookSubscriptionListRow extends WebhookSubscriptionRow {
  cursorCreatedAt: string;
}

/** An outbound-delivery list row with its exact sort key for the cursor position. */
export interface WebhookOutboundDeliveryListRow extends WebhookOutboundDeliveryRow {
  cursorCreatedAt: string;
}

export interface WebhooksStorage {
  /** At most `limit + 1` rows in `createdAt DESC, id DESC` order, keyset after `position`. */
  listSubscriptions(
    orgId: string,
    page: WebhookListPageRequest,
  ): Promise<WebhookSubscriptionListRow[]>;
  findSubscription(orgId: string, id: string): Promise<WebhookSubscriptionRow | null>;
  insertSubscription(
    input: Omit<WebhookSubscriptionRow, "createdAt" | "updatedAt" | "consecutiveFailures">,
  ): Promise<WebhookSubscriptionRow>;
  updateSubscription(
    orgId: string,
    id: string,
    patch: Partial<
      Pick<
        WebhookSubscriptionRow,
        "url" | "eventTypes" | "enabled" | "description" | "consecutiveFailures"
      >
    >,
  ): Promise<WebhookSubscriptionRow>;
  deleteSubscription(orgId: string, id: string): Promise<void>;
  listEnabledSubscriptions(orgId: string, eventType: string): Promise<WebhookSubscriptionRow[]>;

  /**
   * Inserts a delivery, or returns `null` when `(subscriptionId, eventId)` already exists.
   *
   * `null` means "this event was already accepted for this subscription", which is how the caller
   * avoids enqueuing a second HTTP POST. Returning null rather than throwing keeps duplicate
   * suppression out of the error path — a duplicate is expected behaviour (every process handles
   * every event), not a failure.
   */
  insertOutboundDelivery(
    input: Omit<
      WebhookOutboundDeliveryRow,
      "createdAt" | "deliveredAt" | "attemptCount" | "lastStatusCode" | "error"
    > & {
      attemptCount?: number;
      lastStatusCode?: number | null;
      error?: string | null;
      deliveredAt?: Date | null;
    },
  ): Promise<WebhookOutboundDeliveryRow | null>;
  updateOutboundDelivery(
    id: string,
    patch: Partial<
      Pick<
        WebhookOutboundDeliveryRow,
        "status" | "attemptCount" | "lastStatusCode" | "error" | "deliveredAt"
      >
    >,
  ): Promise<void>;
  findOutboundDelivery(id: string): Promise<WebhookOutboundDeliveryRow | null>;
  findOutboundDeliveryForOrg(orgId: string, id: string): Promise<WebhookOutboundDeliveryRow | null>;
  /** At most `limit + 1` rows in `createdAt DESC, id DESC` order, keyset after `position`. */
  listOutboundDeliveries(
    orgId: string,
    page: WebhookListPageRequest,
  ): Promise<WebhookOutboundDeliveryListRow[]>;
  /** Exact failed outbound-delivery count for one org (admin overview attention). */
  countFailedOutboundDeliveries(orgId: string): Promise<number>;
  /** Exact count of subscriptions with at least one failure in a row. */
  countFailingSubscriptions(orgId: string): Promise<number>;
}

function mapSubscription(row: typeof webhookSubscriptions.$inferSelect): WebhookSubscriptionRow {
  return {
    id: row.id,
    orgId: row.orgId,
    url: row.url,
    eventTypes: row.eventTypes ?? [],
    enabled: row.enabled,
    description: row.description,
    consecutiveFailures: row.consecutiveFailures,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapOutbound(
  row: typeof webhookOutboundDeliveries.$inferSelect,
): WebhookOutboundDeliveryRow {
  return {
    id: row.id,
    orgId: row.orgId,
    subscriptionId: row.subscriptionId,
    eventType: row.eventType,
    eventId: row.eventId,
    payload: row.payload,
    status: row.status,
    attemptCount: row.attemptCount,
    lastStatusCode: row.lastStatusCode,
    error: row.error,
    createdAt: row.createdAt,
    deliveredAt: row.deliveredAt,
  };
}

export function createWebhooksStorage(db: Database): WebhooksStorage {
  return {
    async listSubscriptions(orgId, page) {
      const conditions = [eq(webhookSubscriptions.orgId, orgId)];
      if (page.position) {
        conditions.push(
          sql`(${webhookSubscriptions.createdAt}, ${webhookSubscriptions.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(webhookSubscriptions),
          cursorCreatedAt: sql<string>`to_char(${webhookSubscriptions.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
        })
        .from(webhookSubscriptions)
        .where(and(...conditions))
        .orderBy(desc(webhookSubscriptions.createdAt), desc(webhookSubscriptions.id))
        .limit(page.limit + 1);
      return rows.map((row) => ({ ...mapSubscription(row), cursorCreatedAt: row.cursorCreatedAt }));
    },

    async findSubscription(orgId, id) {
      const [row] = await db
        .select()
        .from(webhookSubscriptions)
        .where(and(eq(webhookSubscriptions.orgId, orgId), eq(webhookSubscriptions.id, id)))
        .limit(1);
      return row ? mapSubscription(row) : null;
    },

    async insertSubscription(input) {
      const [row] = await db
        .insert(webhookSubscriptions)
        .values({
          id: input.id,
          orgId: input.orgId,
          url: input.url,
          eventTypes: input.eventTypes,
          enabled: input.enabled,
          description: input.description,
        })
        .returning();
      if (!row) throw new StorageError("Failed to insert webhook subscription");
      return mapSubscription(row);
    },

    async updateSubscription(orgId, id, patch) {
      const set: Record<string, unknown> = { updatedAt: new Date() };
      if (patch.url !== undefined) set.url = patch.url;
      if (patch.eventTypes !== undefined) set.eventTypes = patch.eventTypes;
      if (patch.enabled !== undefined) set.enabled = patch.enabled;
      if (patch.description !== undefined) set.description = patch.description;
      if (patch.consecutiveFailures !== undefined)
        set.consecutiveFailures = patch.consecutiveFailures;

      const [row] = await db
        .update(webhookSubscriptions)
        .set(set)
        .where(and(eq(webhookSubscriptions.orgId, orgId), eq(webhookSubscriptions.id, id)))
        .returning();
      if (!row) throw new NotFoundError("Webhook subscription", id);
      return mapSubscription(row);
    },

    async deleteSubscription(orgId, id) {
      await db
        .delete(webhookSubscriptions)
        .where(and(eq(webhookSubscriptions.orgId, orgId), eq(webhookSubscriptions.id, id)));
    },

    async listEnabledSubscriptions(orgId, eventType) {
      const rows = await db
        .select()
        .from(webhookSubscriptions)
        .where(and(eq(webhookSubscriptions.orgId, orgId), eq(webhookSubscriptions.enabled, true)))
        .limit(200);
      return rows
        .map(mapSubscription)
        .filter((sub) => sub.eventTypes.includes("*") || sub.eventTypes.includes(eventType));
    },

    async insertOutboundDelivery(input) {
      const [row] = await db
        .insert(webhookOutboundDeliveries)
        .values({
          id: input.id,
          orgId: input.orgId,
          subscriptionId: input.subscriptionId,
          eventType: input.eventType,
          eventId: input.eventId,
          payload: input.payload,
          status: input.status,
          attemptCount: input.attemptCount ?? 0,
          lastStatusCode: input.lastStatusCode ?? null,
          error: input.error ?? null,
          deliveredAt: input.deliveredAt ?? null,
        })
        // Suppressed when another process already accepted this event for this subscription.
        .onConflictDoNothing({
          target: [webhookOutboundDeliveries.subscriptionId, webhookOutboundDeliveries.eventId],
        })
        .returning();
      // No row means the unique index rejected it, i.e. this event was already recorded.
      if (!row) return null;
      return mapOutbound(row);
    },

    async updateOutboundDelivery(id, patch) {
      const set: Record<string, unknown> = {};
      if (patch.status !== undefined) set.status = patch.status;
      if (patch.attemptCount !== undefined) set.attemptCount = patch.attemptCount;
      if (patch.lastStatusCode !== undefined) set.lastStatusCode = patch.lastStatusCode;
      if (patch.error !== undefined) set.error = patch.error;
      if (patch.deliveredAt !== undefined) set.deliveredAt = patch.deliveredAt;
      if (Object.keys(set).length === 0) return;
      await db
        .update(webhookOutboundDeliveries)
        .set(set)
        .where(eq(webhookOutboundDeliveries.id, id));
    },

    async findOutboundDelivery(id) {
      const [row] = await db
        .select()
        .from(webhookOutboundDeliveries)
        .where(eq(webhookOutboundDeliveries.id, id))
        .limit(1);
      return row ? mapOutbound(row) : null;
    },

    async findOutboundDeliveryForOrg(orgId, id) {
      const [row] = await db
        .select()
        .from(webhookOutboundDeliveries)
        .where(
          and(eq(webhookOutboundDeliveries.orgId, orgId), eq(webhookOutboundDeliveries.id, id)),
        )
        .limit(1);
      return row ? mapOutbound(row) : null;
    },

    async listOutboundDeliveries(orgId, page) {
      const conditions = [eq(webhookOutboundDeliveries.orgId, orgId)];
      if (page.position) {
        conditions.push(
          sql`(${webhookOutboundDeliveries.createdAt}, ${webhookOutboundDeliveries.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(webhookOutboundDeliveries),
          cursorCreatedAt: sql<string>`to_char(${webhookOutboundDeliveries.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
        })
        .from(webhookOutboundDeliveries)
        .where(and(...conditions))
        .orderBy(desc(webhookOutboundDeliveries.createdAt), desc(webhookOutboundDeliveries.id))
        .limit(page.limit + 1);
      return rows.map((row) => ({ ...mapOutbound(row), cursorCreatedAt: row.cursorCreatedAt }));
    },

    async countFailedOutboundDeliveries(orgId) {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(webhookOutboundDeliveries)
        .where(
          and(
            eq(webhookOutboundDeliveries.orgId, orgId),
            eq(webhookOutboundDeliveries.status, "failed"),
          ),
        );
      return row?.count ?? 0;
    },

    async countFailingSubscriptions(orgId) {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(webhookSubscriptions)
        .where(
          and(
            eq(webhookSubscriptions.orgId, orgId),
            sql`${webhookSubscriptions.consecutiveFailures} > 0`,
          ),
        );
      return row?.count ?? 0;
    },
  };
}

export async function toSubscriptionDTO(
  row: WebhookSubscriptionRow,
  hasSigningSecret: boolean,
): Promise<WebhookSubscriptionDTO> {
  return {
    id: row.id,
    orgId: row.orgId,
    url: row.url,
    eventTypes: row.eventTypes,
    enabled: row.enabled,
    description: row.description,
    consecutiveFailures: row.consecutiveFailures,
    hasSigningSecret,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toOutboundDeliveryDTO(row: WebhookOutboundDeliveryRow): WebhookOutboundDeliveryDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    subscriptionId: row.subscriptionId,
    eventType: row.eventType,
    eventId: row.eventId,
    status: row.status,
    attemptCount: row.attemptCount,
    lastStatusCode: row.lastStatusCode,
    error: row.error,
    createdAt: row.createdAt,
    deliveredAt: row.deliveredAt,
  };
}
