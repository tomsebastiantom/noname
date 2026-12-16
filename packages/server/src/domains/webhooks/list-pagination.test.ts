import { describe, expect, it, vi } from "vitest";
import { createCursorCodec, InvalidCursorError } from "../../kernel/http/pagination";
import {
  type WebhookListCursorPosition,
  type WebhookListPageRequest,
  WEBHOOK_DELIVERIES_CURSOR_KIND,
  WEBHOOK_SUBSCRIPTIONS_CURSOR_KIND,
  webhookListFingerprint,
} from "./pagination";
import { createWebhooksService } from "./service";

/**
 * The webhook lists are ordered `createdAt DESC, id DESC` with an exact `[timestamp, id]` keyset.
 * This in-memory store mirrors the Postgres predicate so the service walk proves equal timestamps
 * page by id, the cursor is self-contained, and limit+1 produces factual `nextCursor` metadata.
 */
const CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "pagination-test-secret-32-characters" }],
});
const D1 = "00000000-0000-4000-8000-000000000001";
const D2 = "00000000-0000-4000-8000-000000000002";
const D3 = "00000000-0000-4000-8000-000000000003";
const S1 = "00000000-0000-4000-8000-000000000011";
const S2 = "00000000-0000-4000-8000-000000000012";

function sliceRows<T extends { id: string; cursorCreatedAt: string }>(
  rows: T[],
  page: WebhookListPageRequest,
): T[] {
  const sorted = [...rows].sort((left, right) => {
    if (left.cursorCreatedAt !== right.cursorCreatedAt) {
      return left.cursorCreatedAt < right.cursorCreatedAt ? 1 : -1;
    }
    return left.id < right.id ? 1 : -1;
  });
  const after =
    page.position === null
      ? sorted
      : sorted.filter(
          (row) =>
            row.cursorCreatedAt < page.position![0] ||
            (row.cursorCreatedAt === page.position![0] && row.id < page.position![1]),
        );
  return after.slice(0, page.limit + 1);
}

function delivery(id: string, at: string) {
  return {
    id,
    orgId: "org-1",
    subscriptionId: "00000000-0000-4000-8000-000000000001",
    eventType: "order.paid",
    eventId: `event-${id}`,
    payload: {},
    status: "delivered",
    attemptCount: 1,
    lastStatusCode: 200,
    error: null,
    createdAt: new Date(at),
    deliveredAt: new Date(at),
    cursorCreatedAt: at,
  };
}

describe("webhook list cursor pages", () => {
  it("walks tied outbound delivery timestamps with page size 1 without gaps or duplicates", async () => {
    const rows = [
      delivery(D1, "2026-12-05T00:00:00.000001"),
      delivery(D2, "2026-12-05T00:00:00.000001"),
      delivery(D3, "2026-12-04T00:00:00.000000"),
    ];
    const service = createWebhooksService({
      storage: {
        listOutboundDeliveries: (
          _orgId: string,
          page: WebhookListPageRequest,
        ) => Promise.resolve(sliceRows(rows, page)),
      } as never,
      outboundQueue: {} as never,
      secrets: { putOrgSecret: vi.fn(), hasOrgSecret: vi.fn(async () => true) },
      cursorCodec: CODEC,
    });

    const seen: string[] = [];
    let position: WebhookListCursorPosition | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await service.listOutboundDeliveries("org-1", { limit: 1, position });
      seen.push(...page.items.map((row) => row.id));
      expect("cursorCreatedAt" in (page.items[0] ?? {})).toBe(false);
      if (page.nextCursor === null) break;
      position = CODEC.decode<WebhookListCursorPosition>(page.nextCursor, {
        kind: WEBHOOK_DELIVERIES_CURSOR_KIND,
        fingerprint: webhookListFingerprint(),
      });
    }
    expect(seen).toEqual([D2, D1, D3]);

    // Deleting the boundary row does not invalidate the self-contained position.
    const first = await service.listOutboundDeliveries("org-1", { limit: 1, position: null });
    const next = CODEC.decode<WebhookListCursorPosition>(first.nextCursor!, {
      kind: WEBHOOK_DELIVERIES_CURSOR_KIND,
      fingerprint: webhookListFingerprint(),
    });
    rows.splice(rows.findIndex((row) => row.id === D2), 1);
    const second = await service.listOutboundDeliveries("org-1", { limit: 1, position: next });
    expect(second.items.map((row) => row.id)).toEqual([D1]);
  });

  it("pages subscriptions with the same order and maps hasSigningSecret per row", async () => {
    const rows = [
      {
        id: S2,
        orgId: "org-1",
        url: "https://example.test/b",
        eventTypes: ["order.paid"],
        enabled: true,
        description: null,
        consecutiveFailures: 0,
        createdAt: new Date("2026-12-05T00:00:00.000001"),
        updatedAt: new Date("2026-12-05T00:00:00.000001"),
        cursorCreatedAt: "2026-12-05T00:00:00.000001",
      },
      {
        id: S1,
        orgId: "org-1",
        url: "https://example.test/a",
        eventTypes: ["order.paid"],
        enabled: true,
        description: null,
        consecutiveFailures: 0,
        createdAt: new Date("2026-12-04T00:00:00.000000"),
        updatedAt: new Date("2026-12-04T00:00:00.000000"),
        cursorCreatedAt: "2026-12-04T00:00:00.000000",
      },
    ];
    const service = createWebhooksService({
      storage: {
        listSubscriptions: (_orgId: string, page: WebhookListPageRequest) =>
          Promise.resolve(sliceRows(rows, page)),
      } as never,
      outboundQueue: {} as never,
      secrets: { putOrgSecret: vi.fn(), hasOrgSecret: vi.fn(async () => true) },
      cursorCodec: CODEC,
    });

    const first = await service.listSubscriptions("org-1", { limit: 1, position: null });
    expect(first.items.map((row) => row.id)).toEqual([S2]);
    expect(first.items[0]?.hasSigningSecret).toBe(true);
    expect(first.nextCursor).not.toBeNull();
    const next = CODEC.decode<WebhookListCursorPosition>(first.nextCursor!, {
      kind: WEBHOOK_SUBSCRIPTIONS_CURSOR_KIND,
      fingerprint: webhookListFingerprint(),
    });
    const last = await service.listSubscriptions("org-1", { limit: 1, position: next });
    expect(last.items.map((row) => row.id)).toEqual([S1]);
    expect(last.nextCursor).toBeNull();
  });

  it("rejects a decoded position that is not a timestamp/id tuple", async () => {
    const service = createWebhooksService({
      storage: {
        listOutboundDeliveries: async () => [],
      } as never,
      outboundQueue: {} as never,
      secrets: { putOrgSecret: vi.fn(), hasOrgSecret: vi.fn(async () => true) },
      cursorCodec: CODEC,
    });
    await expect(
      service.listOutboundDeliveries("org-1", { limit: 1, position: ["nope", "nope"] as never }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });
});
