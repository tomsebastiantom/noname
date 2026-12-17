import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  lazyCursorCodecFromEnv,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";

/** Stable cursor collection kind for the annotated preview comment thread. */
export const PREVIEW_COMMENTS_CURSOR_KIND = "preview.comments";
const PREVIEW_COMMENTS_SORT = "createdAt:asc,id:asc";

/** Self-contained keyset position: exact `(createdAt, id)` of the last returned comment. */
export type PreviewCommentCursorPosition = readonly [createdAt: string, id: string];

export function previewCommentsFingerprint(
  orgId: string,
  snapshotId: string,
  pageKey: string,
): string {
  return pageCursorFingerprint({
    filters: { orgId, snapshotId, pageKey },
    sort: PREVIEW_COMMENTS_SORT,
  });
}

export function assertPreviewCommentCursorPosition(
  raw: readonly unknown[],
): PreviewCommentCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    raw[0].length === 0 ||
    raw[0].length > 64 ||
    typeof raw[1] !== "string" ||
    raw[1].length === 0 ||
    raw[1].length > 128
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function previewCursorCodec(): CursorCodec {
  return cursorCodecFromEnv();
}

export function lazyPreviewCursorCodec(): CursorCodec {
  return lazyCursorCodecFromEnv();
}
