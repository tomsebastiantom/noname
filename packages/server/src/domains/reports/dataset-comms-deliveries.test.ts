import { describe, expect, it } from "vitest";
import type {
  DeliveryRow,
  DeliveryRowSource,
  DeliveryRowsQuery,
} from "../notifications/read-delivery-rows";
import { COMMS_DELIVERIES_DATASET, createCommsDeliveriesDataset } from "./dataset-comms-deliveries";

/**
 * `comms.deliveries` — the delivery + status timeline (RFC-REPORTS-001 §5) behind `analytics:view`.
 *
 * The recipient address is deliberately not a column: `analytics:view` is the analyst key, and putting the address in a
 * file an analyst may create would make it a contact-export permission (`audiences.members`, behind `tenant:manage`, is
 * where people are exported). See `domains/notifications/read-delivery-rows.ts`.
 */
const ROW: DeliveryRow = {
  id: "3f0f0f0f-0000-4000-8000-000000000001",
  createdAt: new Date("2026-11-24T12:00:00.000Z"),
  channel: "email",
  provider: "ses",
  purpose: "transactional",
  status: "delivered",
  trigger: "order.shipped",
  templateId: "shipping",
  attemptCount: 1,
  sentAt: new Date("2026-11-24T12:00:05.000Z"),
  queuedAt: null,
};

function source(rows: DeliveryRow[] = [ROW]): DeliveryRowSource & { calls: DeliveryRowsQuery[] } {
  const calls: DeliveryRowsQuery[] = [];
  return {
    calls,
    async rows(query) {
      calls.push(query);
      return rows.slice(0, query.limit);
    },
  };
}

describe("comms.deliveries dataset", () => {
  it("declares analytics:view, the medium PII class, its cap and its closed filters", async () => {
    const dataset = createCommsDeliveriesDataset(source());
    expect(dataset.key).toBe(COMMS_DELIVERIES_DATASET);
    expect(dataset.permission).toBe("analytics:view");
    expect(dataset.pii).toBe("medium");
    expect(dataset.maxRows).toBe(10_000);

    const spec = await dataset.resolve("org-1", {
      from: "2026-11-24",
      to: "2026-11-25",
      channel: "email",
      status: "delivered",
    });
    expect(spec.filters).toEqual({ channel: "email", status: "delivered" });
    expect(spec.range).toEqual({
      from: "2026-11-24T00:00:00.000Z",
      to: "2026-11-25T00:00:00.000Z",
    });
    expect(spec.columns).toHaveLength(11);
  });

  it("refuses a channel or a status the comms vocabulary does not have", async () => {
    const dataset = createCommsDeliveriesDataset(source());
    // The closed sets are imported from the comms domain, not copied, so a lifecycle value that cannot be produced is
    // refused here by construction.
    await expect(dataset.resolve("org-1", { channel: "fax" })).rejects.toThrow(
      /must be one of email, sms, push, in_app/,
    );
    await expect(dataset.resolve("org-1", { status: "almost_delivered" })).rejects.toThrow(
      /must be one of queued, sending, sent, delivered, bounced, complained, failed, cancelled/,
    );
  });

  it("writes the delivery row with offsets, empty cells for absent times, and no recipient address", async () => {
    const rows = source([ROW, { ...ROW, id: "d-2", sentAt: null, queuedAt: null, purpose: "" }]);
    const dataset = createCommsDeliveriesDataset(rows);
    const spec = await dataset.resolve("org-1", { channel: "email" });

    const file = await dataset.rows("org-1", spec, 3);

    expect(file.headers).toEqual([
      "Delivery",
      "Created at",
      "Channel",
      "Provider",
      "Purpose",
      "Status",
      "Trigger",
      "Template",
      "Attempts",
      "Sent at",
      "Queued at",
    ]);
    expect(file.rows[0]).toEqual([
      "3f0f0f0f-0000-4000-8000-000000000001",
      "2026-11-24T12:00:00+00:00",
      "email",
      "ses",
      "transactional",
      "delivered",
      "order.shipped",
      "shipping",
      "1",
      "2026-11-24T12:00:05+00:00",
      "",
    ]);
    expect(file.rows[1]?.slice(4)).toEqual([
      "",
      "delivered",
      "order.shipped",
      "shipping",
      "1",
      "",
      "",
    ]);
    // The stored filters are pushed to the query, so the cap bounds matching rows rather than the newest N.
    expect(rows.calls[0]).toMatchObject({ channel: "email", status: null });
  });

  it("refuses with 503 when composition did not wire its read port", async () => {
    const dataset = createCommsDeliveriesDataset(null);
    await expect(dataset.resolve("org-1", {})).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      httpStatus: 503,
    });
  });
});
