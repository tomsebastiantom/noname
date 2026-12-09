import { describe, expect, it } from "vitest";
import type { OrderRow, OrderRowSource, OrderRowsQuery } from "../commerce/read-order-rows";
import { assembleOrderRows } from "../commerce/read-order-rows";
import { COMMERCE_ORDERS_DATASET, createCommerceOrdersDataset } from "./dataset-commerce-orders";

/**
 * `commerce.orders` — RFC-REPORTS-001 §5's worked example ("email me yesterday's orders").
 *
 * The row shape asserted here is the file's shape: 11 declared columns, money as a value object (minor units + currency +
 * exponent, never a derived float), timestamps rendered with an offset, and an absent value as an empty cell.
 */
const ROW: OrderRow = {
  orderRef: "order:cart-1",
  occurredAt: new Date("2026-11-24T23:30:00.000Z"),
  paymentRef: "payment:cart-1",
  paymentStatus: "paid",
  fulfillmentStatus: "fulfilled",
  amountMinor: 12_500,
  currency: "CAD",
  minorUnitExponent: 2,
  lineItemCount: 2,
  detailCompleteness: "complete",
  aggregateInstanceId: "cart-1",
  correlationId: "cart-1",
};

function source(rows: OrderRow[] = [ROW]): OrderRowSource & {
  calls: OrderRowsQuery[];
} {
  const calls: OrderRowsQuery[] = [];
  return {
    calls,
    async rows(query) {
      calls.push(query);
      return rows.slice(0, query.limit);
    },
  };
}

describe("commerce.orders dataset", () => {
  it("declares the commerce vertical's own permission, a PII class, a cap and closed filters", async () => {
    const dataset = createCommerceOrdersDataset(source());
    expect(dataset.key).toBe(COMMERCE_ORDERS_DATASET);
    // RFC §5 names `commerce:orders_view`, which is a vertical key, not a kernel one: the same gate the evidence API
    // applies to the same rows.
    expect(dataset.permission).toBe("commerce:orders_view");
    expect(dataset.pii).toBe("medium");
    expect(dataset.maxRows).toBe(10_000);

    const spec = await dataset.resolve("org-1", { from: "2026-11-24", to: "2026-11-25" });
    expect(spec.dataset).toBe(COMMERCE_ORDERS_DATASET);
    expect(spec.range).toEqual({
      from: "2026-11-24T00:00:00.000Z",
      to: "2026-11-25T00:00:00.000Z",
    });
    expect(spec.columns).toHaveLength(11);
    expect(spec.timezone).toBe("UTC");
  });

  it("refuses a filter it does not declare instead of inventing one", async () => {
    const dataset = createCommerceOrdersDataset(source());
    await expect(dataset.resolve("org-1", { status: "paid" })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      httpStatus: 400,
    });
  });

  it("writes one row per order in the declared column order, with the instant's offset", async () => {
    const rows = source([ROW]);
    const dataset = createCommerceOrdersDataset(rows);
    const spec = await dataset.resolve("org-1", { from: "2026-11-24", to: "2026-11-25" });

    const file = await dataset.rows("org-1", spec, 11);

    expect(file.headers).toEqual([
      "Order",
      "Occurred at",
      "Payment reference",
      "Payment status",
      "Fulfilment status",
      "Amount (minor units)",
      "Currency",
      "Minor unit exponent",
      "Line items",
      "Detail",
      "Correlation",
    ]);
    expect(file.rows).toEqual([
      [
        "order:cart-1",
        "2026-11-24T23:30:00+00:00",
        "payment:cart-1",
        "paid",
        "fulfilled",
        "12500",
        "CAD",
        "2",
        "2",
        "complete",
        "cart-1",
      ],
    ]);
    // The stored range is resolved back to instants for the query — the source sees the window, so the cap bounds real
    // matching rows rather than the newest N rows before a filter.
    expect(rows.calls[0]).toMatchObject({
      orgId: "org-1",
      from: new Date("2026-11-24T00:00:00.000Z"),
      to: new Date("2026-11-25T00:00:00.000Z"),
    });
  });

  it("leaves a hole as an empty cell rather than the word 'null'", async () => {
    const dataset = createCommerceOrdersDataset(
      source([{ ...ROW, amountMinor: null, minorUnitExponent: null, lineItemCount: null }]),
    );
    const spec = await dataset.resolve("org-1", undefined);
    const file = await dataset.rows("org-1", spec, 11);
    expect(file.rows[0]?.slice(5, 9)).toEqual(["", "CAD", "", ""]);
  });

  it("refuses with 503 when composition did not wire its read port", async () => {
    const dataset = createCommerceOrdersDataset(null);
    await expect(dataset.resolve("org-1", {})).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      httpStatus: 503,
    });
  });
});

describe("assembleOrderRows", () => {
  const record = (overrides: Record<string, unknown> = {}) => ({
    id: "rec-1",
    subjectId: "order:cart-1",
    type: "commerce.order.created",
    data: {
      orderRef: "order:cart-1",
      paymentRef: "payment:cart-1",
      paymentStatus: "paid",
      fulfillmentStatus: "unfulfilled",
      amountMinor: 100,
      currency: "cad",
      minorUnitExponent: 2,
      lineItems: [{ sku: "a" }],
      detailCompleteness: "complete",
      aggregateInstanceId: "cart-1",
    },
    occurredAt: new Date("2026-11-24T10:00:00.000Z"),
    recordedAt: new Date("2026-11-24T10:00:01.000Z"),
    correlationId: null,
    ...overrides,
  });

  it("derives fulfilment from the latest operation record", () => {
    const rows = assembleOrderRows(
      [record()],
      [
        {
          ...record(),
          id: "op-1",
          type: "commerce.order.fulfilled",
          occurredAt: new Date("2026-11-24T12:00:00.000Z"),
        },
      ],
    );
    expect(rows[0]?.fulfillmentStatus).toBe("fulfilled");
    expect(rows[0]?.amountMinor).toBe(100);
    expect(rows[0]?.lineItemCount).toBe(1);
  });

  it("lets the later operation win when a provider callback arrives out of order", () => {
    const rows = assembleOrderRows(
      [record()],
      [
        {
          ...record(),
          id: "op-cancel",
          type: "commerce.order.cancelled",
          occurredAt: new Date("2026-11-24T13:00:00.000Z"),
        },
        {
          ...record(),
          id: "op-fulfil",
          type: "commerce.order.fulfilled",
          occurredAt: new Date("2026-11-24T12:00:00.000Z"),
        },
      ],
    );
    expect(rows[0]?.fulfillmentStatus).toBe("cancelled");
  });

  it("keeps the created record's state when no operation exists yet", () => {
    const rows = assembleOrderRows([record()], []);
    expect(rows[0]?.fulfillmentStatus).toBe("unfulfilled");
    expect(rows[0]?.correlationId).toBe("");
  });
});

describe("commerce.orders source guards", () => {
  it("passes the cap plus one to the source, so 'exactly the cap' and 'over it' stay distinguishable", async () => {
    const rows = source([]);
    const dataset = createCommerceOrdersDataset(rows);
    const spec = await dataset.resolve("org-1", undefined);
    await dataset.rows("org-1", spec, dataset.maxRows + 1);
    expect(rows.calls).toHaveLength(1);
    expect(rows.calls[0]?.limit).toBe(10_001);
  });
});
