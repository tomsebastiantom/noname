/**
 * Exact count queries the admin overview depends on, against a real Postgres.
 *
 * Skipped unless `DATABASE_URL` points at a live database with `db:migrate` applied:
 *
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:5432/app \
 *     pnpm vitest run packages/server/src/routes/admin-overview-sources.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createNotificationsStorage } from "../domains/notifications/adapters/postgres";
import { createWebhooksStorage } from "../domains/webhooks/adapters/postgres";
import { createDatabase, type Database } from "../drizzle";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-admin-overview-${randomUUID()}`;
const OTHER_ORG = `${ORG}-other`;

describe.skipIf(!databaseUrl)("admin overview count sources against a real database", () => {
  let db: Database;
  let notifications: ReturnType<typeof createNotificationsStorage>;
  let webhooks: ReturnType<typeof createWebhooksStorage>;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    notifications = createNotificationsStorage(db);
    webhooks = createWebhooksStorage(db);
  });

  afterAll(async () => {
    for (const orgId of [ORG, OTHER_ORG]) {
      await db.execute(`delete from comms_deliveries where org_id = '${orgId}'`);
      await db.execute(`delete from webhook_outbound_deliveries where org_id = '${orgId}'`);
      await db.execute(`delete from webhook_subscriptions where org_id = '${orgId}'`);
    }
  });

  async function insertDelivery(orgId: string, status: string, id = randomUUID()) {
    await notifications.insertDelivery({
      id,
      orgId,
      userId: "user-e2e",
      channel: "email",
      provider: "resend",
      toAddress: "delivery.e2e@example.com",
      subject: "e2e",
      status,
      trigger: "e2e",
      templateId: "e2e",
      idempotencyKey: `e2e-${id}`,
    });
  }

  it("counts deliveries by status for one org only, with an empty status list meaning none", async () => {
    await insertDelivery(ORG, "failed");
    await insertDelivery(ORG, "bounced");
    await insertDelivery(ORG, "delivered");
    await insertDelivery(OTHER_ORG, "failed");

    await expect(
      notifications.countDeliveries(ORG, ["failed", "bounced", "complained"]),
    ).resolves.toBe(2);
    await expect(notifications.countDeliveries(ORG)).resolves.toBe(3);
    await expect(notifications.countDeliveries(ORG, [])).resolves.toBe(0);
    await expect(notifications.countDeliveries(OTHER_ORG, ["failed"])).resolves.toBe(1);
  });

  it("counts failed outbound webhook deliveries for one org only", async () => {
    const subscriptionId = randomUUID();
    await webhooks.insertSubscription({
      id: subscriptionId,
      orgId: ORG,
      url: "https://example.com/hook",
      eventTypes: ["forms.submitted"],
      enabled: true,
      description: null,
    });
    const otherSubscriptionId = randomUUID();
    await webhooks.insertSubscription({
      id: otherSubscriptionId,
      orgId: OTHER_ORG,
      url: "https://example.com/other",
      eventTypes: ["forms.submitted"],
      enabled: true,
      description: null,
    });
    for (const [orgId, id, subscription, status] of [
      [ORG, randomUUID(), subscriptionId, "failed"],
      [ORG, randomUUID(), subscriptionId, "failed"],
      [ORG, randomUUID(), subscriptionId, "delivered"],
      [OTHER_ORG, randomUUID(), otherSubscriptionId, "failed"],
    ] as const) {
      await webhooks.insertOutboundDelivery({
        id,
        orgId,
        subscriptionId: subscription,
        eventType: "forms.submitted",
        eventId: randomUUID(),
        payload: {},
        status,
      });
    }

    await expect(webhooks.countFailedOutboundDeliveries(ORG)).resolves.toBe(2);
    await expect(webhooks.countFailedOutboundDeliveries(OTHER_ORG)).resolves.toBe(1);
  });

  it("counts failing webhook subscriptions for one org only", async () => {
    const subscriptionId = randomUUID();
    await webhooks.insertSubscription({
      id: subscriptionId,
      orgId: ORG,
      url: "https://example.com/hook",
      eventTypes: ["forms.submitted"],
      enabled: true,
      description: null,
    });
    const otherSubscriptionId = randomUUID();
    await webhooks.insertSubscription({
      id: otherSubscriptionId,
      orgId: OTHER_ORG,
      url: "https://example.com/other",
      eventTypes: ["forms.submitted"],
      enabled: true,
      description: null,
    });
    await webhooks.updateSubscription(ORG, subscriptionId, { consecutiveFailures: 2 });
    await webhooks.updateSubscription(OTHER_ORG, otherSubscriptionId, { consecutiveFailures: 1 });

    await expect(webhooks.countFailingSubscriptions(ORG)).resolves.toBe(1);
    await expect(webhooks.countFailingSubscriptions(OTHER_ORG)).resolves.toBe(1);
  });
});
