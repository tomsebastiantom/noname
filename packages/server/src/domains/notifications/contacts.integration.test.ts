/**
 * End-to-end check of RFC-COMMS-001 against a real Postgres.
 *
 * Skipped unless `DATABASE_URL` points at a live database that has had `db:migrate` applied — the
 * repo's unit tests never touch a database, so this is the only test that proves the schema, the
 * drizzle adapter and the gate agree with each other.
 *
 * Run:
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:5432/app \
 *     pnpm vitest run packages/server/src/domains/notifications/contacts.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import { createNotificationsStorage } from "./adapters/postgres";
import { createCommsGate } from "./gate";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-comms-${randomUUID()}`;

describe.skipIf(!databaseUrl)("comms contacts against a real database", () => {
  let db: Database;
  let storage: ReturnType<typeof createNotificationsStorage>;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    storage = createNotificationsStorage(db);
  });

  afterAll(async () => {
    // Best-effort cleanup; the org id is unique per run so a failure here cannot poison another run.
    await db.execute(
      `delete from comms_consent_state where contact_id in (select id from comms_contacts where org_id = '${ORG}')`,
    );
    await db.execute(`delete from comms_consents where org_id = '${ORG}'`);
    await db.execute(`delete from comms_contact_events where org_id = '${ORG}'`);
    await db.execute(`delete from comms_suppressions where org_id = '${ORG}'`);
    await db.execute(`delete from comms_deliveries where org_id = '${ORG}'`);
    await db.execute(`delete from comms_contacts where org_id = '${ORG}'`);
  });

  it("creates, resolves and deletes a contact", async () => {
    const created = await storage.upsertContact({
      orgId: ORG,
      userId: "user-e2e",
      email: "jane.e2e@example.com",
      phone: "+14165550123",
      source: "e2e",
    });
    expect(created.id).toBeTruthy();
    expect(created.email).toBe("jane.e2e@example.com");

    await expect(storage.findContactByUserId(ORG, "user-e2e")).resolves.toMatchObject({
      id: created.id,
    });
    await expect(
      storage.findContactByAddress(ORG, "email", "jane.e2e@example.com"),
    ).resolves.toMatchObject({ id: created.id });

    await storage.softDeleteContact(ORG, created.id);
    await expect(storage.findContactByUserId(ORG, "user-e2e")).resolves.toBeNull();
  });

  it("keeps an append-only consent ledger with a readable projection", async () => {
    const contact = await storage.upsertContact({
      orgId: ORG,
      userId: "user-consent",
      email: "consent.e2e@example.com",
      source: "e2e",
    });

    await storage.appendConsent({
      orgId: ORG,
      contactId: contact.id,
      purpose: "marketing",
      state: "granted",
      textVersion: "marketing-v1",
      source: "e2e",
    });
    await expect(storage.getConsentState(ORG, contact.id, "marketing")).resolves.toBe("granted");

    await storage.appendConsent({
      orgId: ORG,
      contactId: contact.id,
      purpose: "marketing",
      state: "withdrawn",
      textVersion: "marketing-v1",
      source: "e2e",
    });
    await expect(storage.getConsentState(ORG, contact.id, "marketing")).resolves.toBe("withdrawn");
    // Unknown purposes are never granted.
    await expect(storage.getConsentState(ORG, contact.id, "service")).resolves.toBe("unknown");
  });

  it("blocks a suppressed address and allows the others", async () => {
    const contact = await storage.upsertContact({
      orgId: ORG,
      userId: "user-suppress",
      email: "suppress.e2e@example.com",
      source: "e2e",
    });
    const gate = createCommsGate({ storage });

    await expect(
      gate(ORG, { channel: "email", purpose: "transactional", contactId: contact.id }),
    ).resolves.toMatchObject({ ok: true });

    await storage.addSuppression({
      orgId: ORG,
      channel: "email",
      address: "suppress.e2e@example.com",
      reason: "hard_bounce",
    });

    await expect(
      gate(ORG, { channel: "email", purpose: "transactional", contactId: contact.id }),
    ).resolves.toMatchObject({ ok: false, reason: "suppressed" });
  });

  it("records the contact on a delivery row", async () => {
    const contact = await storage.upsertContact({
      orgId: ORG,
      userId: "user-delivery",
      email: "delivery.e2e@example.com",
      source: "e2e",
    });
    const deliveryId = randomUUID();
    await storage.insertDelivery({
      id: deliveryId,
      orgId: ORG,
      userId: "user-delivery",
      channel: "email",
      provider: "resend",
      toAddress: "delivery.e2e@example.com",
      subject: "e2e",
      status: "queued",
      trigger: "e2e",
      templateId: "e2e",
      idempotencyKey: `e2e-${deliveryId}`,
      contactId: contact.id,
      purpose: "transactional",
      bodyHtml: "<p>e2e</p>",
    });

    await expect(storage.findDelivery(ORG, deliveryId)).resolves.toMatchObject({
      contactId: contact.id,
      purpose: "transactional",
      sandbox: false,
    });
  });

  it("groups would-skip observations by reason for the observe report", async () => {
    const contact = await storage.upsertContact({
      orgId: ORG,
      userId: "user-observe",
      email: "observe.e2e@example.com",
      source: "e2e",
    });

    for (const reason of ["email:suppressed", "email:suppressed", "email:no_consent"]) {
      await storage.recordContactEvent({
        orgId: ORG,
        contactId: contact.id,
        type: "would_skip",
        reason,
      });
    }

    const counts = await storage.countContactEvents(
      ORG,
      "would_skip",
      new Date(Date.now() - 60_000),
    );

    expect(counts).toEqual(
      expect.arrayContaining([
        { reason: "email:suppressed", count: 2 },
        { reason: "email:no_consent", count: 1 },
      ]),
    );
  });

  it("withdrawing marketing consent blocks marketing, and deleting removes the contact", async () => {
    const contact = await storage.upsertContact({
      orgId: ORG,
      userId: "user-withdraw",
      email: "withdraw.e2e@example.com",
      source: "e2e",
    });
    await storage.appendConsent({
      orgId: ORG,
      contactId: contact.id,
      purpose: "marketing",
      state: "granted",
      textVersion: "marketing-v1",
      source: "e2e",
    });

    const gate = createCommsGate({ storage });
    await expect(
      gate(ORG, { channel: "email", purpose: "marketing", contactId: contact.id }),
    ).resolves.toMatchObject({ ok: true });

    // What the panel's "Unsubscribe" action writes.
    await storage.appendConsent({
      orgId: ORG,
      contactId: contact.id,
      purpose: "marketing",
      state: "withdrawn",
      textVersion: "operator",
      source: "operator",
    });
    await expect(
      gate(ORG, { channel: "email", purpose: "marketing", contactId: contact.id }),
    ).resolves.toMatchObject({ ok: false, reason: "no_consent" });

    await storage.softDeleteContact(ORG, contact.id);
    await expect(storage.findContactById(ORG, contact.id)).resolves.toBeNull();
  });
});
