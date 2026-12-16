import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";

/**
 * Cursor bindings and decoded-position validation for the webhook management lists.
 *
 * Subscriptions and outbound deliveries are ordered `createdAt DESC, id DESC`; positions are
 * `[exact microsecond timestamp literal, uuid]` from the store's `to_char`, so equal timestamps
 * page by id instead of being skipped. Neither list has user filters, so the fingerprint is the
 * sort alone.
 */
export type WebhookListCursorPosition = readonly [at: string, id: string];

export interface WebhookListPageRequest {
  limit: number;
  position: WebhookListCursorPosition | null;
}

export const WEBHOOK_SUBSCRIPTIONS_CURSOR_KIND = "webhooks.subscriptions";
export const WEBHOOK_DELIVERIES_CURSOR_KIND = "webhooks.outbound_deliveries";
export const WEBHOOK_LIST_SORT = "createdAt:desc,id:desc";

export function webhookListFingerprint(): string {
  return pageCursorFingerprint({ filters: {}, sort: WEBHOOK_LIST_SORT });
}

const TIMESTAMP_CURSOR_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validate the decoded `[timestampLiteral, uuid]` position tuple owned by the webhook lists. */
export function assertWebhookCursorPosition(
  raw: readonly unknown[],
): WebhookListCursorPosition {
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

let processWebhookCursorCodec: CursorCodec | null = null;

/**
 * The deployment codec for webhook cursors; memoised so encode and decode use the same key set.
 * Missing/invalid `PAGINATION_CURSOR_KEYS` throws (no hardcoded key); tests inject a fixed-key codec.
 */
export function webhookCursorCodec(): CursorCodec {
  if (!processWebhookCursorCodec) processWebhookCursorCodec = cursorCodecFromEnv();
  return processWebhookCursorCodec;
}
