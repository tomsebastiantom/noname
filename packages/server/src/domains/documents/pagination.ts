import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  lazyCursorCodecFromEnv,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";

/**
 * Cursor bindings and position validation for the converted document/asset collections.
 *
 * Shared kernel owns the encrypted codec, kind/fingerprint binding and page builder. Positions are
 * self-contained sort-key tuples produced from the row's exact timestamp literal (microseconds for
 * Postgres timestamps), never an id that is re-read to reconstruct the position.
 */
export type TimestampIdCursorPosition = readonly [createdAt: string, id: string];
export type DocumentOpsCursorPosition = readonly [serverVersion: number];

export const DOCUMENT_ASSETS_CURSOR_KIND = "documents.assets";
export const DOCUMENT_SNAPSHOTS_CURSOR_KIND = "documents.snapshots";
export const DOCUMENT_OPS_CURSOR_KIND = "documents.ops";
export const DOCUMENT_OPS_HISTORY_CURSOR_KIND = "documents.history";
export const STOREFRONT_CONTENT_CURSOR_KIND = "documents.storefront-content";
export const LAYOUT_VERSIONS_CURSOR_KIND = "documents.layout-versions";
export const INBOUND_REFS_CURSOR_KIND = "documents.ref-backrefs";

const ASSETS_SORT = "createdAt:desc,id:asc";
const SNAPSHOTS_SORT = "createdAt:desc,id:desc";
const DOCUMENT_OPS_SORT = "serverVersion:asc";
const STOREFRONT_SORT = "createdAt:desc,id:asc";
const LAYOUT_VERSIONS_SORT = "publishedAt:desc,id:desc";
const INBOUND_REFS_SORT = "documentId:asc,fieldPath:asc";

export type InboundRefCursorPosition = readonly [documentId: string, fieldPath: string];

export function inboundRefsFingerprint(orgId: string, documentId: string): string {
  return pageCursorFingerprint({
    filters: { orgId, documentId },
    sort: INBOUND_REFS_SORT,
  });
}

export function assertInboundRefCursorPosition(raw: readonly unknown[]): InboundRefCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    raw[0].length === 0 ||
    raw[0].length > 128 ||
    typeof raw[1] !== "string" ||
    raw[1].length === 0 ||
    raw[1].length > 1024
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function layoutVersionsFingerprint(orgId: string, documentId: string): string {
  return pageCursorFingerprint({
    filters: { orgId, documentId },
    sort: LAYOUT_VERSIONS_SORT,
  });
}

export function documentAssetsFingerprint(orgId: string): string {
  return pageCursorFingerprint({ filters: { orgId }, sort: ASSETS_SORT });
}

export function documentSnapshotsFingerprint(orgId: string): string {
  return pageCursorFingerprint({ filters: { orgId }, sort: SNAPSHOTS_SORT });
}

export function documentOpsFingerprint(filter: {
  orgId: string;
  documentId: string;
  fromVersion?: number;
  from?: string;
  to?: string;
  actor?: string;
  action?: string;
  changedField?: string;
  order?: "asc" | "desc";
}): string {
  return pageCursorFingerprint({
    filters: {
      orgId: filter.orgId,
      documentId: filter.documentId,
      fromVersion: filter.fromVersion ?? null,
      from: filter.from ?? null,
      to: filter.to ?? null,
      actor: filter.actor ?? null,
      action: filter.action ?? null,
      changedField: filter.changedField ?? null,
      order: filter.order ?? "asc",
    },
    sort: DOCUMENT_OPS_SORT,
  });
}

export function storefrontContentFingerprint(filter: {
  orgId: string;
  type: string;
  collectionId?: string;
  locale: string;
  defaultLocale: string;
  query?: string;
  fields: Array<{ key: string; isLocalizable: boolean }>;
}): string {
  return pageCursorFingerprint({
    filters: {
      orgId: filter.orgId,
      type: filter.type,
      collectionId: filter.collectionId ?? null,
      locale: filter.locale,
      defaultLocale: filter.defaultLocale,
      query: filter.query ?? null,
      fields: filter.fields.map((field) => ({
        key: field.key,
        isLocalizable: field.isLocalizable,
      })),
    },
    sort: STOREFRONT_SORT,
  });
}

const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

function isTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" && TIMESTAMP_RE.test(value) && Number.isFinite(Date.parse(value))
  );
}

export function assertTimestampIdCursorPosition(
  raw: readonly unknown[],
): TimestampIdCursorPosition {
  if (
    raw.length !== 2 ||
    !isTimestamp(raw[0]) ||
    typeof raw[1] !== "string" ||
    raw[1].length === 0 ||
    raw[1].length > 128
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function assertDocumentOpsCursorPosition(
  raw: readonly unknown[],
): DocumentOpsCursorPosition {
  if (raw.length !== 1 || typeof raw[0] !== "number" || !Number.isInteger(raw[0]) || raw[0] < 0) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0]] as const;
}

/** Fresh env-configured deployment codec for document cursors. */
export function documentsCursorCodec(): CursorCodec {
  return cursorCodecFromEnv();
}

/** Per-consumer lazy deployment codec; first/final pages need no cursor key. */
export function lazyDocumentsCursorCodec(): CursorCodec {
  return lazyCursorCodecFromEnv();
}
