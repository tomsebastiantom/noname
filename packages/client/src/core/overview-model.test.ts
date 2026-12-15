import { describe, expect, it } from "vitest";
import {
  mergeOverviewAttention,
  overviewAttentionItems,
  overviewProbeItem,
} from "./overview-model";

describe("admin overview model", () => {
  it("keeps only non-zero attention items and merges duplicate ids", () => {
    expect(
      overviewAttentionItems([
        { id: "orders_paid", count: 2, href: "/admin/orders", hasMore: false },
        { id: "orders_paid", count: 3, href: "/admin/orders", hasMore: true },
        { id: "workflow_failed", count: 0, href: "/admin/workflows", hasMore: false },
      ]),
    ).toEqual([{ id: "orders_paid", count: 5, href: "/admin/orders", hasMore: true }]);
  });

  it("marks a capped capability page", () => {
    expect(
      overviewProbeItem(
        { id: "orders_paid", href: "/admin/orders" },
        { items: [1, 2], nextCursor: "next" },
      ),
    ).toEqual({ id: "orders_paid", count: 2, href: "/admin/orders", hasMore: true });
    expect(
      overviewProbeItem(
        { id: "orders_paid", href: "/admin/orders" },
        { items: [1], nextCursor: null },
      ),
    ).toEqual({ id: "orders_paid", count: 1, href: "/admin/orders", hasMore: false });
  });

  it("lets a working client probe rescue an unavailable server section", () => {
    expect(
      mergeOverviewAttention({
        baseItems: [],
        baseState: "unavailable",
        basePartialError: false,
        extras: [{ state: "ok", items: [{ id: "agents_awaiting", count: 1, href: "/x" }] }],
      }),
    ).toEqual({
      items: [{ id: "agents_awaiting", count: 1, href: "/x" }],
      state: "ok",
      partialError: false,
    });
  });

  it("raises partialError for a failed probe without hiding the server items", () => {
    const merged = mergeOverviewAttention({
      baseItems: [{ id: "workflow_failed", count: 2, href: "/admin/workflows" }],
      baseState: "ok",
      basePartialError: false,
      extras: [{ state: "error", items: [] }],
    });
    expect(merged.items).toEqual([{ id: "workflow_failed", count: 2, href: "/admin/workflows" }]);
    expect(merged.state).toBe("ok");
    expect(merged.partialError).toBe(true);
  });

  it("reports an error, not an all-clear, when the server had nothing and the probe failed", () => {
    expect(
      mergeOverviewAttention({
        baseItems: [],
        baseState: "unavailable",
        basePartialError: false,
        extras: [{ state: "error", items: [] }],
      }),
    ).toEqual({ items: [], state: "error", partialError: true });

    expect(
      mergeOverviewAttention({
        baseItems: [],
        baseState: "unavailable",
        basePartialError: false,
        extras: [{ state: "unavailable", items: [] }],
      }),
    ).toEqual({ items: [], state: "unavailable", partialError: false });
  });
});
