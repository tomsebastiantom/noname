import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { ConsentPurpose, ConsentState, SuppressionReason } from "./contacts";
import { DEFAULT_NOTIFICATION_PREFERENCES, type NotificationPreferences } from "./preferences";

export const commsDeliveries = pgTable(
  "comms_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    userId: text("user_id"),
    channel: text("channel").notNull(),
    provider: text("provider").notNull(),
    toAddress: text("to_address").notNull(),
    subject: text("subject"),
    status: text("status").notNull(),
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    trigger: text("trigger"),
    templateId: text("template_id"),
    idempotencyKey: text("idempotency_key"),
    attemptCount: integer("attempt_count").notNull().default(0),
    bodyHtml: text("body_html"),
    bodyText: text("body_text"),
    /** Provider headers that are part of the message (e.g. List-Unsubscribe), not part of the job. */
    headers: jsonb("headers").$type<Record<string, string>>(),
    /** Who the message was for (RFC-COMMS-001). Null for legacy rows written before contacts existed. */
    contactId: uuid("contact_id"),
    /** transactional | service | marketing — the purpose the gate evaluated. */
    purpose: text("purpose"),
    /** Test-mode redirect: the real recipient is in `to_address`, the allowlist copy is here. */
    sandbox: boolean("sandbox").notNull().default(false),
    sandboxTo: text("sandbox_to"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    sentAt: timestamp("sent_at"),
    /** When the queue add was confirmed. Null means "the add may never have happened" — what the relay reconciles (SRV-CM-03). */
    queuedAt: timestamp("queued_at"),
  },
  (table) => [
    index("comms_deliveries_org_id_idx").on(table.orgId),
    index("comms_deliveries_user_id_idx").on(table.userId),
    index("comms_deliveries_status_idx").on(table.status),
    index("comms_deliveries_created_at_idx").on(table.createdAt),
    index("comms_deliveries_contact_id_idx").on(table.contactId),
    // Keyset indexes for `createdAt DESC, id DESC` with the optional status filter (migration 0008).
    index("comms_deliveries_org_keyset_idx").on(
      table.orgId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index("comms_deliveries_org_status_keyset_idx").on(
      table.orgId,
      table.status,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    uniqueIndex("comms_deliveries_org_idempotency_idx").on(table.orgId, table.idempotencyKey),
    // Partial index: the relay only ever looks at rows whose add was not confirmed.
    index("comms_deliveries_unqueued_idx")
      .on(table.createdAt)
      .where(sql`${table.queuedAt} is null`),
  ],
);

export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    userId: text("user_id").notNull(),
    preferences: jsonb("preferences")
      .$type<NotificationPreferences>()
      .notNull()
      .default(DEFAULT_NOTIFICATION_PREFERENCES),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("notification_preferences_org_user_idx").on(table.orgId, table.userId)],
);

export const commsInboxItems = pgTable(
  "comms_inbox_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    userId: text("user_id").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    trigger: text("trigger"),
    idempotencyKey: text("idempotency_key"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    readAt: timestamp("read_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("comms_inbox_org_user_idx").on(table.orgId, table.userId),
    index("comms_inbox_read_at_idx").on(table.readAt),
    index("comms_inbox_created_at_idx").on(table.createdAt),
    uniqueIndex("comms_inbox_org_idempotency_idx").on(table.orgId, table.idempotencyKey),
    // Keyset indexes for the inbox `createdAt DESC, id DESC` order, including the unread-only partial.
    index("comms_inbox_org_user_keyset_idx").on(
      table.orgId,
      table.userId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index("comms_inbox_org_user_unread_keyset_idx")
      .on(table.orgId, table.userId, table.createdAt.desc(), table.id.desc())
      .where(sql`${table.readAt} is null`),
  ],
);

/** Provider-sourced telemetry (opens/clicks/bounces) — distinct from product analytics. */
export const commsDeliveryEvents = pgTable(
  "comms_delivery_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    deliveryId: uuid("delivery_id").notNull(),
    eventType: text("event_type").notNull(),
    occurredAt: timestamp("occurred_at").notNull(),
    providerEventId: text("provider_event_id"),
    rawPayload: jsonb("raw_payload").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("comms_delivery_events_delivery_id_idx").on(table.deliveryId),
    index("comms_delivery_events_org_id_idx").on(table.orgId),
    uniqueIndex("comms_delivery_events_provider_event_id_idx").on(table.providerEventId),
  ],
);

/**
 * One row per person per tenant (RFC-COMMS-001 §4.1). ZITADEL stays the identity source; this is the
 * delivery projection. Soft delete nulls `email`/`phone` so the unique keys are freed — the address
 * must not outlive the deletion, but the id and its history do.
 */
export const commsContacts = pgTable(
  "comms_contacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    userId: text("user_id"),
    email: text("email"),
    phone: text("phone"),
    displayName: text("display_name"),
    locale: text("locale").notNull().default("en-US"),
    timezone: text("timezone"),
    source: text("source").notNull(),
    externalRef: text("external_ref"),
    verifiedAt: timestamp("verified_at"),
    deletedAt: timestamp("deleted_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("comms_contacts_org_user_idx").on(table.orgId, table.userId),
    uniqueIndex("comms_contacts_org_email_idx").on(table.orgId, table.email),
    uniqueIndex("comms_contacts_org_phone_idx").on(table.orgId, table.phone),
    index("comms_contacts_org_created_idx").on(table.orgId, table.createdAt),
    // Keyset index for the People list `createdAt DESC, id DESC` over live contacts.
    index("comms_contacts_org_keyset_idx")
      .on(table.orgId, table.createdAt.desc(), table.id.desc())
      .where(sql`${table.deletedAt} is null`),
  ],
);

/** Append-only consent history (§4.2). Never UPDATE — the history is the compliance answer. */
export const commsConsents = pgTable(
  "comms_consents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    purpose: text("purpose").$type<ConsentPurpose>().notNull(),
    state: text("state").$type<ConsentState>().notNull(),
    textVersion: text("text_version").notNull(),
    source: text("source").notNull(),
    evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
    recordedAt: timestamp("recorded_at").notNull().defaultNow(),
  },
  (table) => [
    index("comms_consents_contact_purpose_idx").on(
      table.contactId,
      table.purpose,
      table.recordedAt,
    ),
    index("comms_consents_org_purpose_state_idx").on(table.orgId, table.purpose, table.state),
  ],
);

/** The read projection the gate uses: latest state per contact per purpose. */
export const commsConsentState = pgTable(
  "comms_consent_state",
  {
    contactId: uuid("contact_id").notNull(),
    purpose: text("purpose").$type<ConsentPurpose>().notNull(),
    state: text("state").$type<ConsentState>().notNull(),
    textVersion: text("text_version").notNull(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.contactId, table.purpose] })],
);

/** "Never again, any purpose" (§4.3). Distinct from a consent withdrawal, which is re-grantable. */
export const commsSuppressions = pgTable(
  "comms_suppressions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    channel: text("channel").notNull(),
    address: text("address").notNull(),
    reason: text("reason").$type<SuppressionReason>().notNull(),
    provider: text("provider"),
    providerEventId: text("provider_event_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("comms_suppressions_org_channel_address_idx").on(
      table.orgId,
      table.channel,
      table.address,
    ),
    index("comms_suppressions_org_channel_created_idx").on(
      table.orgId,
      table.channel,
      table.createdAt,
    ),
  ],
);

/** The answer to "why didn't Jane get it?" (§6). */
export const commsContactEvents = pgTable(
  "comms_contact_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    type: text("type").notNull(),
    reason: text("reason"),
    actorId: text("actor_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("comms_contact_events_contact_created_idx").on(table.contactId, table.createdAt),
    index("comms_contact_events_org_created_idx").on(table.orgId, table.createdAt),
  ],
);

/** Test-mode allowlist (§4.5): staging and the E2E suite never reach a real inbox. */ export const commsTestAllowlist =
  pgTable(
    "comms_test_allowlist",
    {
      id: uuid("id").defaultRandom().primaryKey(),
      orgId: text("org_id").notNull(),
      channel: text("channel").notNull(),
      address: text("address").notNull(),
      createdBy: text("created_by"),
      createdAt: timestamp("created_at").notNull().defaultNow(),
    },
    (table) => [
      uniqueIndex("comms_test_allowlist_org_channel_address_idx").on(
        table.orgId,
        table.channel,
        table.address,
      ),
    ],
  );

/**
 * A send that must happen later (RFC-COMMS-003 §4). A row, not a delayed BullMQ job: the row is
 * queryable ("what is queued for this tenant?"), cancellable by key, and survives a Redis flush.
 */
export const commsScheduled = pgTable(
  "comms_scheduled",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    deliverAt: timestamp("deliver_at").notNull(),
    /** Set by the caller's key; a cancelled row is never processed. */
    cancelledAt: timestamp("cancelled_at"),
    /** At-least-once: the scanner marks a row after it has enqueued it. */
    processedAt: timestamp("processed_at"),
    cancellationKey: text("cancellation_key"),
    /** The NotifyInput to replay, without scheduling fields. */
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("comms_scheduled_due_idx").on(table.deliverAt),
    index("comms_scheduled_org_cancel_idx").on(table.orgId, table.cancellationKey),
    index("comms_scheduled_org_created_idx").on(table.orgId, table.createdAt),
    // Keyset index for the scheduled list `deliverAt ASC, id ASC` over still-queued rows.
    index("comms_scheduled_org_due_keyset_idx")
      .on(table.orgId, table.deliverAt, table.id)
      .where(sql`${table.cancelledAt} is null and ${table.processedAt} is null`),
  ],
);

/**
 * Items waiting to become one message (RFC-COMMS-003b). A row per event, not per digest: the flush
 * groups them, so the window can change without rewriting anything already buffered.
 */
export const commsDigestBuffer = pgTable(
  "comms_digest_buffer",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    userId: text("user_id").notNull(),
    /** A caller-chosen bucket, e.g. "orders" or "mentions". */
    digestKey: text("digest_key").notNull(),
    /** When this item's window closes; the flush takes rows whose dueAt has passed. */
    dueAt: timestamp("due_at").notNull(),
    item: jsonb("item").$type<Record<string, unknown>>().notNull(),
    flushedAt: timestamp("flushed_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("comms_digest_buffer_due_idx").on(table.flushedAt, table.dueAt),
    index("comms_digest_buffer_org_user_idx").on(table.orgId, table.userId),
  ],
);

/**
 * A broadcast bigger than one request (RFC-COMMS-004 §3). The member list is snapshotted at
 * creation — a broadcast is a point-in-time action — and `cursor` makes it resumable: a crash
 * re-processes the current batch, and the per-recipient idempotency key absorbs the repeat.
 */
export const commsBroadcasts = pgTable(
  "comms_broadcasts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    audienceKey: text("audience_key").notNull(),
    trigger: text("trigger").notNull(),
    variables: jsonb("variables").$type<Record<string, string>>().notNull().default({}),
    /** Snapshot of the audience members at creation. */
    recipients: jsonb("recipients").$type<string[]>().notNull().default([]),
    /** How many of `recipients` have been processed. */
    cursor: integer("cursor").notNull().default(0),
    /** queued | running | done | failed */
    status: text("status").notNull().default("queued"),
    total: integer("total").notNull().default(0),
    sent: integer("sent").notNull().default(0),
    skipped: integer("skipped").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    error: text("error"),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    startedAt: timestamp("started_at"),
    finishedAt: timestamp("finished_at"),
  },
  (table) => [
    index("comms_broadcasts_org_created_idx").on(table.orgId, table.createdAt),
    index("comms_broadcasts_status_idx").on(table.status),
  ],
);

/**
 * One row per device (RFC-COMMS-002 §4). A token is an address, not an identity: it can move
 * between users when a device changes hands, so the unique key is (org, token) and registration
 * rebinds it.
 */
export const commsDeviceTokens = pgTable(
  "comms_device_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    userId: text("user_id").notNull(),
    /** ios | android | web */
    platform: text("platform").notNull(),
    token: text("token").notNull(),
    lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("comms_device_tokens_org_token_idx").on(table.orgId, table.token),
    index("comms_device_tokens_org_user_idx").on(table.orgId, table.userId),
  ],
);
