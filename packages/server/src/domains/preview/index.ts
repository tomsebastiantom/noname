import { createPreviewCommentService, type PreviewCommentStore } from "./comments";
import { createReviewShareService, type PreviewShareStore } from "./shares";
import {
  createPreviewTraceService,
  type PreviewAuditReader,
  type PreviewTraceService,
} from "./trace";

export {
  CHANGESET_NOTE_PAGE,
  commentAuthorLabel,
  createPreviewCommentService,
  elementPathOf,
  type LayoutSpec,
  layoutSpecOf,
  type NewPreviewComment,
  type PreviewCommentAuthor,
  type PreviewCommentDocuments,
  type PreviewCommentRow,
  type PreviewCommentService,
  type PreviewCommentStore,
} from "./comments";
export {
  createPreviewRoutes,
  type PreviewRouteDeps,
  readPreviewSession,
} from "./http/routes";
export {
  createReviewShareService,
  FINGERPRINT_ROW_CAP,
  governingEntry,
  type PreviewShareStore,
  parseReviewShareRecord,
  REVIEW_SHARE_DOCUMENT_TYPE,
  type ReviewApprovalVerdict,
  type ReviewShareRecord,
  type ReviewShareService,
  type ReviewShareSnapshot,
  type ReviewShareStatus,
  type ReviewShareTraceEntry,
  reviewShareRecordSchema,
  reviewShareStateOf,
  type SnapshotRevision,
  snapshotFingerprint,
  snapshotRevision,
} from "./shares";
export {
  openReviewShare,
  PREVIEW_COOKIE,
  PREVIEW_SESSION_TTL_MS,
  type PreviewSessionPayload,
  REVIEW_SHARE_SESSION_TTL_MS,
  REVIEW_SHARE_TTL_MS,
  type ReviewShareToken,
  signPreviewSession,
  signReviewShare,
  verifyPreviewSession,
  verifyReviewShare,
} from "./token";
export {
  createPreviewTraceService,
  type PreviewAuditReader,
  type PreviewTraceService,
} from "./trace";

/**
 * The promotion guard, built once by the composition root.
 *
 * The promote route needs the decision trace and the audit sink; both are composed from the documents
 * storage and the comment store, so this factory exists to keep `bootstrap.ts` at one import and one line.
 * `audit` is the *read* side (attributing a promotion in the trace) — pass the evidence service's
 * `listAudit`; without it a promotion is reported `unattributed`.
 */
export function createPreviewTrace(deps: {
  documents: PreviewShareStore;
  commentStore: PreviewCommentStore;
  audit?: PreviewAuditReader;
  now?: () => number;
}): PreviewTraceService {
  const options = deps.now ? { now: deps.now } : {};
  const shares = createReviewShareService(deps.documents, options);
  const comments = createPreviewCommentService(
    { comments: deps.commentStore, documents: deps.documents },
    options,
  );
  return createPreviewTraceService(
    { documents: deps.documents, shares, comments, audit: deps.audit },
    options,
  );
}
export {
  canonicalAudienceKey,
  canonicalLocale,
  canonicalSnapshotId,
  type PreviewRequestView,
  previewSchemaOptions,
  resolvePreviewRequest,
  viewContextFromSession,
} from "./view-context";
