import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";

/**
 * Cursor bindings and decoded-position validation for the notification collection pages.
 *
 * The shared kernel owns the opaque codec and the page builder; this domain owns the meaning of a
 * position for each collection: newest first for deliveries/inbox/contacts (`createdAt DESC, id DESC`)
 * and soonest first for scheduled sends (`deliverAt ASC, id ASC`). Every position carries the exact
 * microsecond timestamp literal (produced by the store's `to_char`) plus the row id, never just a
 * timestamp: equal timestamps page by id instead of being skipped.
 */
export type NotificationListCursorPosition = readonly [at: string, id: string];
export type NotificationListPageRequest = {
  /** Effective limit after endpoint capping. */
  limit: number;
  position: NotificationListCursorPosition | null;
};

export const NOTIFICATION_DELIVERIES_CURSOR_KIND = "notifications.deliveries";
export const NOTIFICATION_INBOX_CURSOR_KIND = "notifications.inbox";
export const NOTIFICATION_CONTACTS_CURSOR_KIND = "notifications.contacts";
export const NOTIFICATION_SCHEDULED_CURSOR_KIND = "notifications.scheduled";

const DESC_SORT = "createdAt:desc,id:desc";
const SCHEDULED_SORT = "deliverAt:asc,id:asc";

export function notificationDeliveriesFingerprint(filter: {
  status?: string;
  includeEvents?: boolean;
}): string {
  return pageCursorFingerprint({
    filters: { status: filter.status ?? null, includeEvents: filter.includeEvents === true },
    sort: DESC_SORT,
  });
}

export function notificationInboxFingerprint(filter: { unreadOnly?: boolean }): string {
  return pageCursorFingerprint({
    filters: { unreadOnly: filter.unreadOnly === true },
    sort: DESC_SORT,
  });
}

export function notificationContactsFingerprint(): string {
  return pageCursorFingerprint({ filters: {}, sort: DESC_SORT });
}

export function notificationScheduledFingerprint(): string {
  return pageCursorFingerprint({ filters: {}, sort: SCHEDULED_SORT });
}

const TIMESTAMP_CURSOR_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validate the decoded position tuple. The codec authenticates but treats positions as opaque
 * primitives; each collection refuses anything that is not `[timestampLiteral, uuid]` as malformed.
 */
export function assertNotificationCursorPosition(
  raw: readonly unknown[],
): NotificationListCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    !TIMESTAMP_CURSOR_RE.test(raw[0]) ||
    typeof raw[1] !== "string" ||
    !UUID_SHAPE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

let processNotificationCursorCodec: CursorCodec | null = null;

/**
 * The deployment codec for notification cursors; memoised so encode and decode use the same key set.
 * Missing/invalid `PAGINATION_CURSOR_KEYS` throws (no hardcoded key); tests inject a fixed-key codec
 * at route/service construction.
 */
export function notificationCursorCodec(): CursorCodec {
  if (!processNotificationCursorCodec) processNotificationCursorCodec = cursorCodecFromEnv();
  return processNotificationCursorCodec;
}
