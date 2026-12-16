import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { webhookOutboundDeliveries, webhookSubscriptions } from "./schema";

const names = (table: Parameters<typeof getTableConfig>[0]) =>
  getTableConfig(table).indexes.map((entry) => entry.config.name);

describe("webhook keyset indexes", () => {
  it("declares the subscription and outbound-delivery list keysets", () => {
    expect(names(webhookSubscriptions)).toContain("webhook_subscriptions_org_created_id_idx");
    expect(names(webhookOutboundDeliveries)).toContain("webhook_outbound_org_created_id_idx");
  });
});
