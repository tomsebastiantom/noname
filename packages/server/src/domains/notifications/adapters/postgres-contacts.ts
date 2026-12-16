import { and, desc, eq, getTableColumns, gte, isNull, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { StorageError } from "../../../kernel/errors/domain-error";
import type {
  AddSuppressionInput,
  AppendConsentInput,
  CommsChannel,
  CommsContact,
  CommsContactListRow,
  CommsContactStorage,
  ConsentState,
  DeviceTokenRow,
  PushPlatform,
  RecordContactEventInput,
  TestAllowlistEntry,
  UpsertContactInput,
} from "../contacts";
import {
  commsConsentState,
  commsConsents,
  commsContactEvents,
  commsContacts,
  commsDeviceTokens,
  commsSuppressions,
  commsTestAllowlist,
} from "../schema";

type ContactRow = typeof commsContacts.$inferSelect;

function mapContact(row: ContactRow): CommsContact {
  return {
    id: row.id,
    orgId: row.orgId,
    userId: row.userId,
    email: row.email,
    phone: row.phone,
    displayName: row.displayName,
    locale: row.locale,
    timezone: row.timezone,
    source: row.source,
    externalRef: row.externalRef,
    verifiedAt: row.verifiedAt,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function createCommsContactStorage(db: Database): CommsContactStorage {
  async function byUserId(orgId: string, userId: string): Promise<CommsContact | null> {
    const [row] = await db
      .select()
      .from(commsContacts)
      .where(
        and(
          eq(commsContacts.orgId, orgId),
          eq(commsContacts.userId, userId),
          isNull(commsContacts.deletedAt),
        ),
      )
      .limit(1);
    return row ? mapContact(row) : null;
  }

  async function byAddress(
    orgId: string,
    channel: CommsChannel,
    address: string,
  ): Promise<CommsContact | null> {
    if (channel === "push" || channel === "in_app") {
      // Those channels are addressed by user id until device tokens land (RFC-002).
      return byUserId(orgId, address);
    }
    const column = channel === "sms" ? commsContacts.phone : commsContacts.email;
    const [row] = await db
      .select()
      .from(commsContacts)
      .where(
        and(eq(commsContacts.orgId, orgId), eq(column, address), isNull(commsContacts.deletedAt)),
      )
      .limit(1);
    return row ? mapContact(row) : null;
  }

  return {
    async findContactById(orgId, id) {
      const [row] = await db
        .select()
        .from(commsContacts)
        .where(
          and(
            eq(commsContacts.orgId, orgId),
            eq(commsContacts.id, id),
            isNull(commsContacts.deletedAt),
          ),
        )
        .limit(1);
      return row ? mapContact(row) : null;
    },

    findContactByUserId: byUserId,

    findContactByAddress: byAddress,

    async upsertContact(input: UpsertContactInput) {
      const existing =
        (input.userId ? await byUserId(input.orgId, input.userId) : null) ??
        (input.email ? await byAddress(input.orgId, "email", input.email) : null) ??
        (input.phone ? await byAddress(input.orgId, "sms", input.phone) : null);

      if (existing) {
        const displayName = input.displayName ?? existing.displayName;
        const locale = input.locale ?? existing.locale;
        const timezone = input.timezone ?? existing.timezone;
        if (
          displayName === existing.displayName &&
          locale === existing.locale &&
          timezone === existing.timezone
        ) {
          return existing;
        }
        const [row] = await db
          .update(commsContacts)
          .set({ displayName, locale, timezone, updatedAt: new Date() })
          .where(and(eq(commsContacts.orgId, input.orgId), eq(commsContacts.id, existing.id)))
          .returning();
        if (!row) throw new StorageError("Failed to update comms contact");
        return mapContact(row);
      }

      const [row] = await db
        .insert(commsContacts)
        .values({
          orgId: input.orgId,
          userId: input.userId ?? null,
          email: input.email ?? null,
          phone: input.phone ?? null,
          displayName: input.displayName ?? null,
          locale: input.locale ?? "en-US",
          timezone: input.timezone ?? null,
          source: input.source,
          externalRef: input.externalRef ?? null,
        })
        // A concurrent sender may have created the same address between our read and this insert.
        // Doing nothing and re-reading is correct: the other row is as good as ours.
        .onConflictDoNothing()
        .returning();

      if (row) return mapContact(row);

      const raced =
        (input.userId ? await byUserId(input.orgId, input.userId) : null) ??
        (input.email ? await byAddress(input.orgId, "email", input.email) : null) ??
        (input.phone ? await byAddress(input.orgId, "sms", input.phone) : null);
      if (!raced) throw new StorageError("Failed to create comms contact");
      return raced;
    },

    async softDeleteContact(orgId, id) {
      // Null the addresses: the unique keys are freed and the address does not outlive the deletion.
      await db
        .update(commsContacts)
        .set({ deletedAt: new Date(), email: null, phone: null, updatedAt: new Date() })
        .where(and(eq(commsContacts.orgId, orgId), eq(commsContacts.id, id)));
    },

    async appendConsent(input: AppendConsentInput) {
      await db.transaction(async (tx) => {
        await tx.insert(commsConsents).values({
          orgId: input.orgId,
          contactId: input.contactId,
          purpose: input.purpose,
          state: input.state,
          textVersion: input.textVersion,
          source: input.source,
          evidence: input.evidence ?? {},
        });
        await tx
          .insert(commsConsentState)
          .values({
            contactId: input.contactId,
            purpose: input.purpose,
            state: input.state,
            textVersion: input.textVersion,
          })
          .onConflictDoUpdate({
            target: [commsConsentState.contactId, commsConsentState.purpose],
            set: {
              state: input.state,
              textVersion: input.textVersion,
              updatedAt: new Date(),
            },
          });
      });
    },

    async getConsentState(orgId, contactId, purpose): Promise<ConsentState> {
      // The projection has no org column by design; the join is what enforces the tenant boundary.
      const [row] = await db
        .select({ state: commsConsentState.state })
        .from(commsConsentState)
        .innerJoin(commsContacts, eq(commsContacts.id, commsConsentState.contactId))
        .where(
          and(
            eq(commsContacts.orgId, orgId),
            eq(commsConsentState.contactId, contactId),
            eq(commsConsentState.purpose, purpose),
          ),
        )
        .limit(1);
      return row?.state ?? "unknown";
    },

    async addSuppression(input: AddSuppressionInput) {
      const [row] = await db
        .insert(commsSuppressions)
        .values({
          orgId: input.orgId,
          channel: input.channel,
          address: input.address,
          reason: input.reason,
          provider: input.provider ?? null,
          providerEventId: input.providerEventId ?? null,
        })
        .onConflictDoNothing()
        .returning({ id: commsSuppressions.id });
      return Boolean(row);
    },

    async isSuppressed(orgId, channel: CommsChannel, address: string) {
      const [row] = await db
        .select({ id: commsSuppressions.id })
        .from(commsSuppressions)
        .where(
          and(
            eq(commsSuppressions.orgId, orgId),
            eq(commsSuppressions.channel, channel),
            eq(commsSuppressions.address, address),
          ),
        )
        .limit(1);
      return Boolean(row);
    },

    async recordContactEvent(input: RecordContactEventInput) {
      await db.insert(commsContactEvents).values({
        orgId: input.orgId,
        contactId: input.contactId,
        type: input.type,
        reason: input.reason ?? null,
        actorId: input.actorId ?? null,
      });
    },

    async countContactEvents(orgId, type, since) {
      const rows = await db
        .select({
          reason: commsContactEvents.reason,
          count: sql<number>`count(*)::int`,
        })
        .from(commsContactEvents)
        .where(
          and(
            eq(commsContactEvents.orgId, orgId),
            eq(commsContactEvents.type, type),
            gte(commsContactEvents.createdAt, since),
          ),
        )
        .groupBy(commsContactEvents.reason);
      return rows.map((row) => ({ reason: row.reason ?? "unknown", count: row.count }));
    },

    async listTestAllowlist(orgId, channel): Promise<TestAllowlistEntry[]> {
      const rows = await db
        .select({
          orgId: commsTestAllowlist.orgId,
          channel: commsTestAllowlist.channel,
          address: commsTestAllowlist.address,
        })
        .from(commsTestAllowlist)
        .where(and(eq(commsTestAllowlist.orgId, orgId), eq(commsTestAllowlist.channel, channel)))
        .orderBy(desc(commsTestAllowlist.createdAt));
      return rows.map((row) => ({
        orgId: row.orgId,
        channel: row.channel as CommsChannel,
        address: row.address,
      }));
    },

    async listContacts(orgId, page): Promise<CommsContactListRow[]> {
      const rows = await db
        .select({
          ...getTableColumns(commsContacts),
          cursorCreatedAt: sql<string>`to_char(${commsContacts.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
        })
        .from(commsContacts)
        .where(
          and(
            eq(commsContacts.orgId, orgId),
            isNull(commsContacts.deletedAt),
            page.position
              ? sql`(${commsContacts.createdAt}, ${commsContacts.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`
              : undefined,
          ),
        )
        .orderBy(desc(commsContacts.createdAt), desc(commsContacts.id))
        // One extra row makes the continuation factual; the service slices to `limit`.
        .limit(page.limit + 1);
      return rows.map(({ cursorCreatedAt, ...row }) => ({
        ...mapContact(row),
        cursorCreatedAt,
      }));
    },

    async listDeviceTokens(orgId, userId): Promise<DeviceTokenRow[]> {
      const rows = await db
        .select()
        .from(commsDeviceTokens)
        .where(and(eq(commsDeviceTokens.orgId, orgId), eq(commsDeviceTokens.userId, userId)))
        .orderBy(desc(commsDeviceTokens.lastSeenAt));
      return rows.map(mapDeviceToken);
    },

    async upsertDeviceToken(input) {
      // The token is the key, not the user: a device can change hands, and the newest registration
      // is the one that should receive. Rebinding is intentional.
      const [row] = await db
        .insert(commsDeviceTokens)
        .values({
          orgId: input.orgId,
          userId: input.userId,
          platform: input.platform,
          token: input.token,
        })
        .onConflictDoUpdate({
          target: [commsDeviceTokens.orgId, commsDeviceTokens.token],
          set: { userId: input.userId, platform: input.platform, lastSeenAt: new Date() },
        })
        .returning();
      if (!row) throw new StorageError("Failed to register comms device token");
      return mapDeviceToken(row);
    },

    async deleteDeviceToken(orgId, userId, id) {
      const rows = await db
        .delete(commsDeviceTokens)
        .where(
          and(
            eq(commsDeviceTokens.orgId, orgId),
            eq(commsDeviceTokens.userId, userId),
            eq(commsDeviceTokens.id, id),
          ),
        )
        .returning({ id: commsDeviceTokens.id });
      return rows.length > 0;
    },

    async deleteDeviceTokenByToken(orgId, token) {
      await db
        .delete(commsDeviceTokens)
        .where(and(eq(commsDeviceTokens.orgId, orgId), eq(commsDeviceTokens.token, token)));
    },

    async updateContactTimeZone(orgId, contactId, timezone) {
      await db
        .update(commsContacts)
        .set({ timezone, updatedAt: new Date() })
        .where(and(eq(commsContacts.orgId, orgId), eq(commsContacts.id, contactId)));
    },
  };
}

function mapDeviceToken(row: typeof commsDeviceTokens.$inferSelect): DeviceTokenRow {
  return {
    id: row.id,
    orgId: row.orgId,
    userId: row.userId,
    platform: row.platform as PushPlatform,
    token: row.token,
    lastSeenAt: row.lastSeenAt,
    createdAt: row.createdAt,
  };
}
