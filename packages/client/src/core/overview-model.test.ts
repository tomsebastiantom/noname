import { describe, expect, it } from "vitest";
import {
  overviewAttentionItems,
  overviewDeliveryCount,
  overviewFailedCount,
  overviewProbeItem,
  overviewScheduledSends,
} from "./overview-model";

describe("admin overview model", () => {
  it("sorts upcoming sends soonest first and reads destination/trigger from the payload", () => {
    const rows = [
      {
        id: "later",
        deliverAt: "2026-12-20T10:00:00.000Z",
        payload: { trigger: "form_submitted", email: "later@example.com" },
      },
      {
        id: "sooner",
        deliverAt: "2026-12-18T09:00:00.000Z",
        payload: { trigger: "order_paid", to: "sooner@example.com" },
      },
      {
        id: "unknown",
        deliverAt: "2026-12-19T09:00:00.000Z",
        payload: "not-an-object",
      },
    ];

    expect(overviewScheduledSends(rows)).toEqual([
      {
        id: "sooner",
        deliverAt: "2026-12-18T09:00:00.000Z",
        to: "sooner@example.com",
        trigger: "order_paid",
      },
      {
        id: "unknown",
        deliverAt: "2026-12-19T09:00:00.000Z",
        to: null,
        trigger: null,
      },
      {
        id: "later",
        deliverAt: "2026-12-20T10:00:00.000Z",
        to: "later@example.com",
        trigger: "form_submitted",
      },
    ]);
  });

  it("keeps only non-zero attention items and merges duplicate ids", () => {
    expect(
      overviewAttentionItems([
        { id: "orders_paid", count: 2, href: "/admin/orders", hasMore: false },
        { id: "orders_paid", count: 3, href: "/admin/orders", hasMore: true },
        { id: "workflow_failed", count: 0, href: "/admin/workflows", hasMore: false },
      ]),
    ).toEqual([{ id: "orders_paid", count: 5, href: "/admin/orders", hasMore: true }]);
  });

  it("reports unavailable only when every delivery read was refused", () => {
    expect(
      overviewDeliveryCount([
        { state: "unavailable", rows: [] },
        { state: "unavailable", rows: [] },
      ]),
    ).toEqual({ count: 0, state: "unavailable" });

    expect(
      overviewDeliveryCount([
        { state: "unavailable", rows: [] },
        { state: "ok", rows: [{ id: "a" }] },
      ]),
    ).toEqual({ count: 1, state: "ok" });

    expect(
      overviewDeliveryCount([
        { state: "error", rows: [] },
        { state: "ok", rows: [{ id: "a" }, { id: "b" }] },
      ]),
    ).toEqual({ count: 2, state: "error" });
  });

  it("counts failed webhook rows and marks capped capability pages", () => {
    expect(
      overviewFailedCount([{ status: "failed" }, { status: "delivered" }, { status: "failed" }]),
    ).toEqual({ count: 2, hasMore: false });
    expect(
      overviewProbeItem(
        { id: "orders_paid", href: "/admin/orders" },
        { items: [1, 2], nextCursor: "next" },
      ),
    ).toEqual({ id: "orders_paid", count: 2, href: "/admin/orders", hasMore: true });
  });
});
