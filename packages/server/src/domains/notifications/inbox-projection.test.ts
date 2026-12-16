import { describe, expect, it, vi } from "vitest";
import { createInboxProjection } from "./inbox-projection";

/**
 * SRV-CM-05: the inbox is a read model over deliveries and was four of the 27 methods on the send service. It is its own
 * projection now — the finding is explicit that it should not become an aggregate, so these tests pin delegation and the
 * tenancy arguments rather than behaviour the storage already owns.
 */
describe("inbox projection", () => {
  it("lists with the caller's org and user, and maps rows", async () => {
    const rows = [
      {
        id: "item-1",
        orgId: "org-1",
        userId: "user-1",
        title: "Order shipped",
        body: "…",
        readAt: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        deliveryId: "delivery-1",
        cursorCreatedAt: "2026-01-01T00:00:00.000000",
      },
    ];
    const listInboxItems = vi.fn(async () => rows);
    const inbox = createInboxProjection({
      storage: {
        listInboxItems,
        markInboxRead: vi.fn(),
        countUnreadInboxItems: vi.fn(),
        markAllInboxRead: vi.fn(),
      } as never,
    });

    const page = await inbox.list(
      "org-1",
      "user-1",
      { unreadOnly: false },
      { limit: 20, position: null },
    );

    expect(listInboxItems).toHaveBeenCalledWith(
      "org-1",
      "user-1",
      { unreadOnly: false },
      { limit: 20, position: null },
    );
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.id).toBe("item-1");
    expect(page.nextCursor).toBeNull();
  });

  it("returns null when marking an item the user does not have", async () => {
    const inbox = createInboxProjection({
      storage: {
        listInboxItems: vi.fn(),
        markInboxRead: vi.fn(async () => null),
        countUnreadInboxItems: vi.fn(),
        markAllInboxRead: vi.fn(),
      } as never,
    });

    // A cross-tenant or cross-user id reports "not found" rather than another user's item.
    expect(await inbox.markRead("org-1", "user-1", "someone-elses")).toBeNull();
  });

  it("passes the counts straight through", async () => {
    const countUnreadInboxItems = vi.fn(async () => 3);
    const markAllInboxRead = vi.fn(async () => 3);
    const inbox = createInboxProjection({
      storage: {
        listInboxItems: vi.fn(),
        markInboxRead: vi.fn(),
        countUnreadInboxItems,
        markAllInboxRead,
      } as never,
    });

    expect(await inbox.countUnread("org-1", "user-1")).toBe(3);
    expect(await inbox.markAllRead("org-1", "user-1")).toBe(3);
    expect(countUnreadInboxItems).toHaveBeenCalledWith("org-1", "user-1");
  });
});
