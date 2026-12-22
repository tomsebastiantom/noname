import { describe, expect, it } from "vitest";
import {
  evidenceAuditListQuerySchema,
  evidenceRecordListQuerySchema,
  platformAuditQuerySchema,
} from "./evidence";
import {
  webhookOutboundDeliveriesPageSchema,
  webhookOutboundDeliveryListQuerySchema,
  webhookSubscriptionListQuerySchema,
  webhookSubscriptionsPageSchema,
  webhooksRouteTable,
} from "./webhooks";

describe("webhook and evidence pagination contracts", () => {
  it("declares strict limit/cursor queries and cursor-page responses", () => {
    expect(webhooksRouteTable.subscriptions.response).toBe(webhookSubscriptionsPageSchema);
    expect(webhooksRouteTable.outboundDeliveries.response).toBe(
      webhookOutboundDeliveriesPageSchema,
    );
    expect(webhookSubscriptionListQuerySchema.safeParse({ offset: "5" }).success).toBe(false);
    expect(webhookSubscriptionListQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(webhookSubscriptionListQuerySchema.safeParse({ limit: "9999" }).data).toEqual({
      limit: 200,
    });
    expect(webhookOutboundDeliveryListQuerySchema.safeParse({}).data).toEqual({ limit: 50 });
    expect(
      webhookOutboundDeliveriesPageSchema.safeParse({ items: [], nextCursor: null, total: 0 })
        .success,
    ).toBe(false);
  });

  it("refuses offset and out-of-range limits on the evidence queries", () => {
    expect(evidenceRecordListQuerySchema.safeParse({ offset: "1" }).success).toBe(false);
    expect(evidenceRecordListQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(evidenceRecordListQuerySchema.safeParse({ limit: "1000" }).data).toEqual({
      limit: 100,
    });
    expect(evidenceAuditListQuerySchema.safeParse({}).data).toEqual({ limit: 50 });
    expect(platformAuditQuerySchema.safeParse({ offset: "1" }).success).toBe(false);
    expect(platformAuditQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(platformAuditQuerySchema.safeParse({ limit: "1000" }).data).toMatchObject({
      limit: 100,
    });
    expect(platformAuditQuerySchema.safeParse({ actorType: "robot" }).success).toBe(false);
  });
});
