import { and, desc, eq, getTableColumns, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { StorageError } from "../../../kernel/errors/domain-error";
import type { CommsContactStorage } from "../contacts";
import type { NotificationListPageQuery } from "../pagination";
import type {
  CommsDeliveryDTO,
  CommsDeliveryEventDTO,
  ListDeliveriesQuery,
  ListInboxQuery,
} from "../ports";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  mergeNotificationPreferences,
  type NotificationPreferences,
  type NotificationPreferencesUpdate,
  normalizeNotificationPreferences,
} from "../preferences";
import {
  commsDeliveries,
  commsDeliveryEvents,
  commsInboxItems,
  notificationPreferences,
} from "../schema";
import { createCommsContactStorage } from "./postgres-contacts";

export interface CommsDeliveryRow {
  id: string;
  orgId: string;
  userId: string | null;
  channel: string;
  provider: string;
  toAddress: string;
  subject: string | null;
  status: string;
  providerMessageId: string | null;
  error: string | null;
  trigger: string | null;
  templateId: string | null;
  idempotencyKey: string | null;
  attemptCount: number;
  bodyHtml: string | null;
  bodyText: string | null;
  headers: Record<string, string> | null;
  contactId: string | null;
  purpose: string | null;
  sandbox: boolean;
  sandboxTo: string | null;
  createdAt: Date;
  sentAt: Date | null;
}

/** A delivery store row plus the exact microsecond `createdAt` literal used as the cursor key. */
export interface CommsDeliveryListRow extends CommsDeliveryRow {
  cursorCreatedAt: string;
}

export interface NotificationPreferencesRow {
  orgId: string;
  userId: string;
  preferences: NotificationPreferences;
  updatedAt: Date;
}

export interface CommsInboxItemRow {
  id: string;
  orgId: string;
  userId: string;
  title: string;
  body: string;
  trigger: string | null;
  idempotencyKey: string | null;
  metadata: Record<string, unknown>;
  readAt: Date | null;
  createdAt: Date;
}

/** An inbox store row plus the exact microsecond `createdAt` literal used as the cursor key. */
export interface CommsInboxItemListRow extends CommsInboxItemRow {
  cursorCreatedAt: string;
}

export interface CommsDeliveryEventRow {
  id: string;
  orgId: string;
  deliveryId: string;
  eventType: string;
  occurredAt: Date;
  providerEventId: string | null;
  rawPayload: Record<string, unknown>;
  createdAt: Date;
}

/** A delivery the relay must reconcile: the row exists, the queue add is unconfirmed. */
export type UnqueuedDelivery = { id: string; orgId: string; purpose: string | null };

export interface NotificationsStorage extends CommsContactStorage {
  /**
   * Records that the BullMQ add for a delivery succeeded. The row and the job were two unreconciled steps (SRV-CM-03); this is the marker that makes a lost
   * add visible, and it is what the relay uses to decide what to re-enqueue.
   */
  /** Sets the marker if it is not set yet; returns whether **this** call set it (false on a replay). */
  markDeliveryQueued(deliveryId: string): Promise<boolean>;

  /**
   * Deliveries whose queue add was never confirmed, oldest first, older than `olderThan`. This is the relay's input: a row here may have a job (the add
   * succeeded but the marker write was lost) or may not (the process died between the two), and re-enqueueing is safe either way because jobs are keyed by
   * delivery id.
   */
  listUnqueuedDeliveries(olderThan: Date, limit: number): Promise<UnqueuedDelivery[]>;

  insertDelivery(
    input: Omit<
      CommsDeliveryRow,
      | "createdAt"
      | "sentAt"
      | "providerMessageId"
      | "error"
      | "attemptCount"
      | "contactId"
      | "purpose"
      | "sandbox"
      | "sandboxTo"
      | "headers"
    > & {
      providerMessageId?: string | null;
      error?: string | null;
      sentAt?: Date | null;
      attemptCount?: number;
      bodyHtml?: string | null;
      bodyText?: string | null;
      contactId?: string | null;
      purpose?: string | null;
      sandbox?: boolean;
      sandboxTo?: string | null;
      headers?: Record<string, string> | null;
    },
  ): Promise<CommsDeliveryRow>;
  /**
   * Move a delivery to a new status only if it is still in the expected one.
   *
   * Returns `false` when nothing matched — a stale or illegal transition, which the caller reports rather than
   * overwriting a newer state (SRV-CM-02).
   */
  transitionDeliveryStatus(input: {
    orgId: string;
    id: string;
    /** One or more states the delivery may currently be in for this transition to be legal. */
    expected: CommsDeliveryRow["status"] | CommsDeliveryRow["status"][];
    next: CommsDeliveryRow["status"];
    /** Fields recorded with the transition (provider, message id, sentAt, error). */
    patch?: Partial<
      Pick<CommsDeliveryRow, "provider" | "providerMessageId" | "error" | "sentAt" | "attemptCount">
    >;
  }): Promise<boolean>;
  /** Non-status fields only: a status change goes through `transitionDeliveryStatus` (SRV-CM-02). */
  updateDelivery(
    id: string,
    patch: Partial<
      Pick<CommsDeliveryRow, "provider" | "providerMessageId" | "error" | "sentAt" | "attemptCount">
    >,
  ): Promise<void>;
  findDelivery(orgId: string, id: string): Promise<CommsDeliveryRow | null>;
  findDeliveryByIdempotency(
    orgId: string,
    idempotencyKey: string,
  ): Promise<CommsDeliveryRow | null>;
  listDeliveries(
    orgId: string,
    query: ListDeliveriesQuery,
    page: NotificationListPageQuery,
  ): Promise<CommsDeliveryListRow[]>;
  /**
   * Exact delivery count for one org, optionally restricted to a status set.
   *
   * The admin overview used to count a page of 100 rows and mark `+`; this is the aggregate the page actually asks
   * for. An empty status list means "none", never "all".
   */
  countDeliveries(orgId: string, statuses?: readonly string[]): Promise<number>;
  findDeliveryByProviderMessageId(
    provider: string,
    providerMessageId: string,
  ): Promise<CommsDeliveryRow | null>;
  insertDeliveryEvent(
    input: Omit<CommsDeliveryEventRow, "createdAt">,
  ): Promise<{ row: CommsDeliveryEventRow; duplicate: boolean }>;
  listDeliveryEventsForDeliveries(deliveryIds: string[]): Promise<CommsDeliveryEventRow[]>;
  getPreferences(orgId: string, userId: string): Promise<NotificationPreferencesRow>;
  upsertPreferences(
    orgId: string,
    userId: string,
    patch: NotificationPreferencesUpdate,
  ): Promise<NotificationPreferencesRow>;
  insertInboxItem(
    input: Omit<CommsInboxItemRow, "createdAt" | "readAt" | "idempotencyKey"> & {
      readAt?: Date | null;
      idempotencyKey?: string | null;
    },
  ): Promise<{ row: CommsInboxItemRow; duplicate: boolean }>;
  listInboxItems(
    orgId: string,
    userId: string,
    query: ListInboxQuery,
    page: NotificationListPageQuery,
  ): Promise<CommsInboxItemListRow[]>;
  markInboxRead(orgId: string, userId: string, itemId: string): Promise<CommsInboxItemRow | null>;
  countUnreadInboxItems(orgId: string, userId: string): Promise<number>;
  markAllInboxRead(orgId: string, userId: string): Promise<number>;
}

function mapRow(row: typeof commsDeliveries.$inferSelect): CommsDeliveryRow {
  return {
    id: row.id,
    orgId: row.orgId,
    userId: row.userId,
    channel: row.channel,
    provider: row.provider,
    toAddress: row.toAddress,
    subject: row.subject,
    status: row.status,
    providerMessageId: row.providerMessageId,
    error: row.error,
    trigger: row.trigger,
    templateId: row.templateId,
    idempotencyKey: row.idempotencyKey,
    attemptCount: row.attemptCount,
    bodyHtml: row.bodyHtml,
    bodyText: row.bodyText,
    headers: row.headers ?? null,
    contactId: row.contactId,
    purpose: row.purpose,
    sandbox: row.sandbox,
    sandboxTo: row.sandboxTo,
    createdAt: row.createdAt,
    sentAt: row.sentAt,
  };
}

function mapInboxItem(row: typeof commsInboxItems.$inferSelect): CommsInboxItemRow {
  return {
    id: row.id,
    orgId: row.orgId,
    userId: row.userId,
    title: row.title,
    body: row.body,
    trigger: row.trigger,
    idempotencyKey: row.idempotencyKey,
    metadata: row.metadata ?? {},
    readAt: row.readAt,
    createdAt: row.createdAt,
  };
}

export function createNotificationsStorage(db: Database): NotificationsStorage {
  const store: Omit<NotificationsStorage, keyof CommsContactStorage> = {
    async listUnqueuedDeliveries(olderThan, limit) {
      return db
        .select({
          id: commsDeliveries.id,
          orgId: commsDeliveries.orgId,
          purpose: commsDeliveries.purpose,
        })
        .from(commsDeliveries)
        .where(and(isNull(commsDeliveries.queuedAt), lt(commsDeliveries.createdAt, olderThan)))
        .orderBy(commsDeliveries.createdAt)
        .limit(limit);
    },

    async markDeliveryQueued(deliveryId) {
      // Set-once by construction: the WHERE clause is the lock, so exactly one caller can report that it confirmed the add. That answer is what decides whether
      // ENQUEUED is published, which is why a replay announces nothing (SRV-C-03).
      const rows = await db
        .update(commsDeliveries)
        .set({ queuedAt: new Date() })
        .where(and(eq(commsDeliveries.id, deliveryId), isNull(commsDeliveries.queuedAt)))
        .returning({ id: commsDeliveries.id });
      return rows.length === 1;
    },

    async insertDelivery(input) {
      const [row] = await db
        .insert(commsDeliveries)
        .values({
          id: input.id,
          orgId: input.orgId,
          userId: input.userId,
          channel: input.channel,
          provider: input.provider,
          toAddress: input.toAddress,
          subject: input.subject,
          status: input.status,
          providerMessageId: input.providerMessageId ?? null,
          error: input.error ?? null,
          trigger: input.trigger ?? null,
          templateId: input.templateId ?? null,
          idempotencyKey: input.idempotencyKey ?? null,
          attemptCount: input.attemptCount ?? 0,
          bodyHtml: input.bodyHtml ?? null,
          bodyText: input.bodyText ?? null,
          headers: input.headers ?? null,
          contactId: input.contactId ?? null,
          purpose: input.purpose ?? null,
          sandbox: input.sandbox ?? false,
          sandboxTo: input.sandboxTo ?? null,
          sentAt: input.sentAt ?? null,
        })
        .returning();
      if (!row) throw new StorageError("Failed to insert comms delivery");
      return mapRow(row);
    },

    async transitionDeliveryStatus({ orgId, id, expected, next, patch }) {
      const from = Array.isArray(expected) ? expected : [expected];
      const updated = await db
        .update(commsDeliveries)
        .set({ ...(patch ?? {}), status: next })
        .where(
          and(
            eq(commsDeliveries.id, id),
            eq(commsDeliveries.orgId, orgId),
            inArray(commsDeliveries.status, from),
          ),
        )
        .returning({ id: commsDeliveries.id });
      return updated.length > 0;
    },

    async updateDelivery(id, patch) {
      const set: Record<string, unknown> = {};
      if (patch.provider !== undefined) set.provider = patch.provider;
      if (patch.providerMessageId !== undefined) set.providerMessageId = patch.providerMessageId;
      if (patch.error !== undefined) set.error = patch.error;
      if (patch.sentAt !== undefined) set.sentAt = patch.sentAt;
      if (patch.attemptCount !== undefined) set.attemptCount = patch.attemptCount;
      if (Object.keys(set).length === 0) return;
      await db.update(commsDeliveries).set(set).where(eq(commsDeliveries.id, id));
    },

    async findDelivery(orgId, id) {
      const [row] = await db
        .select()
        .from(commsDeliveries)
        .where(and(eq(commsDeliveries.orgId, orgId), eq(commsDeliveries.id, id)))
        .limit(1);
      return row ? mapRow(row) : null;
    },

    async findDeliveryByIdempotency(orgId, idempotencyKey) {
      const [row] = await db
        .select()
        .from(commsDeliveries)
        .where(
          and(eq(commsDeliveries.orgId, orgId), eq(commsDeliveries.idempotencyKey, idempotencyKey)),
        )
        .limit(1);
      return row ? mapRow(row) : null;
    },

    async listDeliveries(orgId, query = {}, page) {
      const conditions = [eq(commsDeliveries.orgId, orgId)];
      if (query.status) {
        conditions.push(eq(commsDeliveries.status, query.status));
      }
      if (page.position) {
        conditions.push(
          sql`(${commsDeliveries.createdAt}, ${commsDeliveries.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
        );
      }

      const rows = await db
        .select({
          ...getTableColumns(commsDeliveries),
          cursorCreatedAt: sql<string>`to_char(${commsDeliveries.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
        })
        .from(commsDeliveries)
        .where(and(...conditions))
        .orderBy(desc(commsDeliveries.createdAt), desc(commsDeliveries.id))
        // One extra row makes the continuation factual; the service slices to `limit`.
        .limit(page.limit + 1);

      return rows.map(({ cursorCreatedAt, ...row }) => ({
        ...mapRow(row),
        cursorCreatedAt,
      }));
    },

    async countDeliveries(orgId, statuses) {
      if (statuses && statuses.length === 0) return 0;
      const conditions = [eq(commsDeliveries.orgId, orgId)];
      if (statuses) conditions.push(inArray(commsDeliveries.status, [...statuses]));
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(commsDeliveries)
        .where(and(...conditions));
      return row?.count ?? 0;
    },

    async findDeliveryByProviderMessageId(provider, providerMessageId) {
      const [row] = await db
        .select()
        .from(commsDeliveries)
        .where(
          and(
            eq(commsDeliveries.provider, provider),
            eq(commsDeliveries.providerMessageId, providerMessageId),
          ),
        )
        .orderBy(desc(commsDeliveries.createdAt))
        .limit(1);
      return row ? mapRow(row) : null;
    },

    async insertDeliveryEvent(input) {
      // One statement decides it: the unique index on `provider_event_id` is the arbiter, so a concurrent retry of the
      // same event loses the insert instead of failing the request (SRV-CM-04).
      const [row] = await db
        .insert(commsDeliveryEvents)
        .values({
          id: input.id,
          orgId: input.orgId,
          deliveryId: input.deliveryId,
          eventType: input.eventType,
          occurredAt: input.occurredAt,
          providerEventId: input.providerEventId ?? null,
          rawPayload: input.rawPayload ?? {},
        })
        .onConflictDoNothing({ target: commsDeliveryEvents.providerEventId })
        .returning();

      if (!row) {
        // The conflict means a row already exists for this provider event; it is the duplicate, not an error.
        const [existing] = input.providerEventId
          ? await db
              .select()
              .from(commsDeliveryEvents)
              .where(eq(commsDeliveryEvents.providerEventId, input.providerEventId))
              .limit(1)
          : [];
        if (!existing) throw new StorageError("Failed to insert comms delivery event");
        return {
          row: {
            id: existing.id,
            orgId: existing.orgId,
            deliveryId: existing.deliveryId,
            eventType: existing.eventType,
            occurredAt: existing.occurredAt,
            providerEventId: existing.providerEventId,
            rawPayload: existing.rawPayload ?? {},
            createdAt: existing.createdAt,
          },
          duplicate: true,
        };
      }
      return {
        row: {
          id: row.id,
          orgId: row.orgId,
          deliveryId: row.deliveryId,
          eventType: row.eventType,
          occurredAt: row.occurredAt,
          providerEventId: row.providerEventId,
          rawPayload: row.rawPayload ?? {},
          createdAt: row.createdAt,
        },
        duplicate: false,
      };
    },

    async listDeliveryEventsForDeliveries(deliveryIds) {
      if (deliveryIds.length === 0) return [];
      const rows = await db
        .select()
        .from(commsDeliveryEvents)
        .where(inArray(commsDeliveryEvents.deliveryId, deliveryIds))
        .orderBy(commsDeliveryEvents.occurredAt);
      return rows.map((row) => ({
        id: row.id,
        orgId: row.orgId,
        deliveryId: row.deliveryId,
        eventType: row.eventType,
        occurredAt: row.occurredAt,
        providerEventId: row.providerEventId,
        rawPayload: row.rawPayload ?? {},
        createdAt: row.createdAt,
      }));
    },

    async getPreferences(orgId, userId) {
      const [row] = await db
        .select()
        .from(notificationPreferences)
        .where(
          and(eq(notificationPreferences.orgId, orgId), eq(notificationPreferences.userId, userId)),
        )
        .limit(1);

      if (row) {
        return {
          orgId: row.orgId,
          userId: row.userId,
          preferences: normalizeNotificationPreferences(row.preferences),
          updatedAt: row.updatedAt,
        };
      }

      return {
        orgId,
        userId,
        preferences: structuredClone(DEFAULT_NOTIFICATION_PREFERENCES),
        updatedAt: new Date(),
      };
    },

    async upsertPreferences(orgId, userId, patch) {
      const existing = await this.getPreferences(orgId, userId);
      const nextPreferences = mergeNotificationPreferences(existing.preferences, patch);
      const updatedAt = new Date();

      await db
        .insert(notificationPreferences)
        .values({
          orgId,
          userId,
          preferences: nextPreferences,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: [notificationPreferences.orgId, notificationPreferences.userId],
          set: {
            preferences: nextPreferences,
            updatedAt,
          },
        });

      return {
        orgId,
        userId,
        preferences: nextPreferences,
        updatedAt,
      };
    },

    async insertInboxItem(input) {
      const idempotencyKey = input.idempotencyKey ?? null;
      const [inserted] = await db
        .insert(commsInboxItems)
        .values({
          id: input.id,
          orgId: input.orgId,
          userId: input.userId,
          title: input.title,
          body: input.body,
          trigger: input.trigger ?? null,
          idempotencyKey,
          metadata: input.metadata ?? {},
          readAt: input.readAt ?? null,
        })
        // Mirror email's `(org_id, idempotency_key)` dedupe. Nullable keys stay distinct in Postgres
        // (NULLs do not conflict), so unkeyed notifications still insert every time.
        .onConflictDoNothing({
          target: [commsInboxItems.orgId, commsInboxItems.idempotencyKey],
        })
        .returning();
      if (inserted) return { row: mapInboxItem(inserted), duplicate: false };
      if (idempotencyKey) {
        const [existing] = await db
          .select()
          .from(commsInboxItems)
          .where(
            and(
              eq(commsInboxItems.orgId, input.orgId),
              eq(commsInboxItems.idempotencyKey, idempotencyKey),
            ),
          );
        if (existing) return { row: mapInboxItem(existing), duplicate: true };
      }
      throw new StorageError("Failed to insert inbox item");
    },

    async listInboxItems(orgId, userId, query = {}, page) {
      const conditions = [eq(commsInboxItems.orgId, orgId), eq(commsInboxItems.userId, userId)];
      if (query.unreadOnly) {
        conditions.push(isNull(commsInboxItems.readAt));
      }
      if (page.position) {
        conditions.push(
          sql`(${commsInboxItems.createdAt}, ${commsInboxItems.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
        );
      }

      const rows = await db
        .select({
          ...getTableColumns(commsInboxItems),
          cursorCreatedAt: sql<string>`to_char(${commsInboxItems.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
        })
        .from(commsInboxItems)
        .where(and(...conditions))
        .orderBy(desc(commsInboxItems.createdAt), desc(commsInboxItems.id))
        // One extra row makes the continuation factual; the service slices to `limit`.
        .limit(page.limit + 1);

      return rows.map((row) => ({
        id: row.id,
        orgId: row.orgId,
        userId: row.userId,
        title: row.title,
        body: row.body,
        trigger: row.trigger,
        idempotencyKey: row.idempotencyKey,
        metadata: row.metadata ?? {},
        readAt: row.readAt,
        createdAt: row.createdAt,
        cursorCreatedAt: row.cursorCreatedAt,
      }));
    },

    async countUnreadInboxItems(orgId, userId) {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(commsInboxItems)
        .where(
          and(
            eq(commsInboxItems.orgId, orgId),
            eq(commsInboxItems.userId, userId),
            isNull(commsInboxItems.readAt),
          ),
        );
      return row?.count ?? 0;
    },

    async markAllInboxRead(orgId, userId) {
      const rows = await db
        .update(commsInboxItems)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(commsInboxItems.orgId, orgId),
            eq(commsInboxItems.userId, userId),
            isNull(commsInboxItems.readAt),
          ),
        )
        .returning({ id: commsInboxItems.id });
      return rows.length;
    },

    async markInboxRead(orgId, userId, itemId) {
      const [row] = await db
        .update(commsInboxItems)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(commsInboxItems.orgId, orgId),
            eq(commsInboxItems.userId, userId),
            eq(commsInboxItems.id, itemId),
          ),
        )
        .returning();
      if (!row) return null;
      return {
        id: row.id,
        orgId: row.orgId,
        userId: row.userId,
        title: row.title,
        body: row.body,
        trigger: row.trigger,
        idempotencyKey: row.idempotencyKey,
        metadata: row.metadata ?? {},
        readAt: row.readAt,
        createdAt: row.createdAt,
      };
    },
  };

  return { ...createCommsContactStorage(db), ...store };
}

export function toInboxItemDTO(row: CommsInboxItemRow) {
  const { idempotencyKey: _idempotencyKey, ...item } = row;
  return item;
}

export function toDeliveryEventDTO(row: CommsDeliveryEventRow): CommsDeliveryEventDTO {
  return {
    id: row.id,
    deliveryId: row.deliveryId,
    eventType: row.eventType,
    occurredAt: row.occurredAt,
  };
}

export function toDeliveryDTO(
  row: CommsDeliveryRow,
  events?: CommsDeliveryEventDTO[],
): CommsDeliveryDTO {
  return events ? { ...row, events } : { ...row };
}
