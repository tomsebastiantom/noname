import type { CursorPage } from "@noname/contracts";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import type { CommsInboxItemListRow, NotificationsStorage } from "./adapters/postgres";
import { toInboxItemDTO } from "./adapters/postgres";
import {
  assertNotificationCursorPosition,
  NOTIFICATION_INBOX_CURSOR_KIND,
  type NotificationListPageRequest,
  notificationCursorCodec,
  notificationInboxFingerprint,
} from "./pagination";
import type { CommsInboxItemDTO, ListInboxQuery } from "./ports";

/**
 * The inbox is a **projection**, not an aggregate (SRV-CM-05).
 *
 * `comms_inbox_items` is a read model over deliveries; the finding is explicit that moving it to its own aggregate would
 * not change any invariant. What it should not be is four more methods on the 27-method send service, where a change to
 * *reading* a notification shares a file with a change to *sending* one.
 *
 * The row→DTO mapping comes from the storage adapter, which owns the wire shape of every row it returns.
 */
export type InboxProjectionDeps = {
  storage: Pick<
    NotificationsStorage,
    "listInboxItems" | "markInboxRead" | "countUnreadInboxItems" | "markAllInboxRead"
  >;
  cursorCodec?: CursorCodec;
};

export function createInboxProjection(deps: InboxProjectionDeps) {
  return {
    async list(
      orgId: string,
      userId: string,
      query: ListInboxQuery = {},
      pageRequest: NotificationListPageRequest,
    ): Promise<CursorPage<CommsInboxItemDTO>> {
      const position =
        pageRequest.position === null
          ? null
          : assertNotificationCursorPosition(pageRequest.position);
      const rows: CommsInboxItemListRow[] = await deps.storage.listInboxItems(
        orgId,
        userId,
        query,
        { limit: pageRequest.limit, position },
      );
      const strip = (row: CommsInboxItemListRow): CommsInboxItemDTO => {
        const { cursorCreatedAt: _cursor, ...item } = row;
        return toInboxItemDTO(item);
      };
      if (rows.length <= pageRequest.limit) {
        return { items: rows.map(strip), nextCursor: null };
      }
      const page = pageFromRows(
        rows,
        pageRequest.limit,
        (row) => [row.cursorCreatedAt, row.id] as const,
        {
          codec: deps.cursorCodec ?? notificationCursorCodec(),
          kind: NOTIFICATION_INBOX_CURSOR_KIND,
          fingerprint: notificationInboxFingerprint(query),
        },
      );
      return { items: page.items.map(strip), nextCursor: page.nextCursor };
    },

    async markRead(
      orgId: string,
      userId: string,
      itemId: string,
    ): Promise<CommsInboxItemDTO | null> {
      const row = await deps.storage.markInboxRead(orgId, userId, itemId);
      return row ? toInboxItemDTO(row) : null;
    },

    countUnread(orgId: string, userId: string): Promise<number> {
      return deps.storage.countUnreadInboxItems(orgId, userId);
    },

    markAllRead(orgId: string, userId: string): Promise<number> {
      return deps.storage.markAllInboxRead(orgId, userId);
    },
  };
}
