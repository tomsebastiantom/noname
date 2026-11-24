/**
 * Backfill against a real Postgres — the only place the SQL can be proved.
 *
 * Skipped unless `DATABASE_URL` points at a migrated database, like the contacts integration test.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import { createNotificationsStorage } from "./adapters/postgres";
import { backfillCommsContacts } from "./backfill";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "./preferences";
import { notificationPreferences } from "./schema";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-backfill-${randomUUID()}`;

describe.skipIf(!databaseUrl)("comms backfill", () => {
  let db: Database;
  let storage: ReturnType<typeof createNotificationsStorage>;
  let userDeliveryId: string;
  let bouncedDeliveryId: string;

  beforeAll(async () => {
    db = createDatabase(databaseUrl as string);
    storage = createNotificationsStorage(db);

    userDeliveryId = randomUUID();
    await storage.insertDelivery({
      id: userDeliveryId,
      orgId: ORG,
      userId: "user-backfill-1",
      channel: "email",
      provider: "resend",
      toAddress: "User@Example.com",
      subject: "historic",
      status: "sent",
      trigger: "historic",
      templateId: "historic",
      bodyHtml: "<p>historic</p>",
    });

    // An address that already hard-bounced: backfill must turn this into a suppression.
    bouncedDeliveryId = randomUUID();
    await storage.insertDelivery({
      id: bouncedDeliveryId,
      orgId: ORG,
      userId: "user-backfill-2",
      channel: "email",
      provider: "resend",
      toAddress: "bounced@example.com",
      subject: "historic",
      status: "failed",
      trigger: "historic",
      templateId: "historic",
      bodyHtml: "<p>historic</p>",
    });
    await storage.insertDeliveryEvent({
      id: randomUUID(),
      orgId: ORG,
      deliveryId: bouncedDeliveryId,
      eventType: "bounced",
      occurredAt: new Date(),
      providerEventId: randomUUID(),
      rawPayload: {},
    });

    // Anonymous recipient (a form-only contact in the future).
    await storage.insertDelivery({
      id: randomUUID(),
      orgId: ORG,
      userId: null,
      channel: "email",
      provider: "resend",
      toAddress: "  Jane@Example.COM ",
      subject: "historic",
      status: "sent",
      trigger: "historic",
      templateId: "historic",
      bodyHtml: "<p>historic</p>",
    });

    await db.insert(notificationPreferences).values({
      orgId: ORG,
      userId: "user-backfill-1",
      preferences: {
        ...DEFAULT_NOTIFICATION_PREFERENCES,
        categories: { marketing: true, operational: true },
      },
    });
  });

  afterAll(async () => {
    await db.execute(
      `delete from comms_consent_state where contact_id in (select id from comms_contacts where org_id = '${ORG}')`,
    );
    await db.execute(`delete from comms_consents where org_id = '${ORG}'`);
    await db.execute(`delete from comms_contact_events where org_id = '${ORG}'`);
    await db.execute(`delete from comms_suppressions where org_id = '${ORG}'`);
    await db.execute(`delete from comms_delivery_events where org_id = '${ORG}'`);
    await db.execute(`delete from comms_deliveries where org_id = '${ORG}'`);
    await db.execute(`delete from comms_contacts where org_id = '${ORG}'`);
    await db.execute(`delete from notification_preferences where org_id = '${ORG}'`);
  });

  it("creates contacts, suppressions and consent, and is idempotent", async () => {
    const first = await backfillCommsContacts(db, ORG);
    // Three known people (two with a user id, one anonymous) — every distinct recipient gets a row.
    expect(first.contacts).toBe(3);
    expect(first.suppressions).toBe(1);
    expect(first.consents).toBe(1);

    const userContact = await storage.findContactByUserId(ORG, "user-backfill-1");
    expect(userContact).not.toBeNull();
    expect(userContact?.email).toBe("user@example.com"); // lowercased by the backfill
    await expect(storage.getConsentState(ORG, userContact!.id, "marketing")).resolves.toBe(
      "granted",
    );

    const anonymous = await storage.findContactByAddress(ORG, "email", "jane@example.com");
    expect(anonymous).not.toBeNull();

    await expect(storage.isSuppressed(ORG, "email", "bounced@example.com")).resolves.toBe(true);

    // Re-running must change nothing: the whole point of `on conflict do nothing`.
    const second = await backfillCommsContacts(db, ORG);
    expect(second).toEqual({ contacts: 0, suppressions: 0, consents: 0 });
  });

  it("records a withdrawal when the old preference was off", async () => {
    await db.insert(notificationPreferences).values({
      orgId: ORG,
      userId: "user-backfill-3",
      preferences: {
        ...DEFAULT_NOTIFICATION_PREFERENCES,
        categories: { marketing: false, operational: true },
      },
    });
    const deliveryId = randomUUID();
    await storage.insertDelivery({
      id: deliveryId,
      orgId: ORG,
      userId: "user-backfill-3",
      channel: "email",
      provider: "resend",
      toAddress: "opted-out@example.com",
      subject: "historic",
      status: "sent",
      trigger: "historic",
      templateId: "historic",
      bodyHtml: "<p>historic</p>",
    });

    await backfillCommsContacts(db, ORG);
    const contact = await storage.findContactByUserId(ORG, "user-backfill-3");
    await expect(storage.getConsentState(ORG, contact!.id, "marketing")).resolves.toBe("withdrawn");
  });
});
