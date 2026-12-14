import type {
  PreviewCommentDto,
  PreviewDecisionTrace,
  PreviewTraceStep,
} from "@noname/contracts/edge";
import type { EditorShellLabels } from "../schemas/components";

/**
 * The review panel's pure half: what a comment's state is, how a thread is grouped, and how the decision
 * trace reads in one sentence. No fetch, no React — so the judgements are testable without a DOM, the
 * same split `preview-context.ts` uses for the toolbar.
 */

export type CommentState = "open" | "resolved" | "orphaned";

/**
 * Resolved outranks orphaned: a thread that was closed stays closed even after its element disappeared —
 * re-opening it because the page changed would undo a decision nobody reversed. Unresolved + missing
 * anchor is an orphan, which is a call to action ("the section this was about is gone"), not a state.
 */
export function commentState(comment: PreviewCommentDto): CommentState {
  if (comment.resolvedAt) return "resolved";
  if (comment.orphaned) return "orphaned";
  return "open";
}

/** What the comment points at, in the reader's terms. Every thread names something. */
export function commentAnchorLabel(comment: PreviewCommentDto, labels: EditorShellLabels): string {
  if (comment.elementPath) return comment.elementPath;
  if (comment.elementId) return comment.elementId;
  return labels.reviewWholeVersionLabel;
}

/** Who wrote it. The reviewer's identity is the link; a member is shown by role, not by raw user id. */
export function commentAuthorLabel(comment: PreviewCommentDto, labels: EditorShellLabels): string {
  return comment.authorKind === "reviewer"
    ? labels.reviewAuthorClientLabel
    : labels.reviewAuthorMemberLabel;
}

export function formatTraceTime(iso: string, labels: EditorShellLabels): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 16).replace("T", " ")}${labels.reviewTraceTimeUtcSuffix}`;
}

const STEP_LABEL_KEYS: Record<PreviewTraceStep["kind"], keyof EditorShellLabels> = {
  changeset_created: "reviewTraceStepChangesetCreatedLabel",
  share_issued: "reviewTraceStepShareIssuedLabel",
  share_viewed: "reviewTraceStepShareViewedLabel",
  approved: "reviewTraceStepApprovedLabel",
  changes_requested: "reviewTraceStepChangesRequestedLabel",
  share_revoked: "reviewTraceStepShareRevokedLabel",
  comment_added: "reviewTraceStepCommentAddedLabel",
  comment_resolved: "reviewTraceStepCommentResolvedLabel",
  changeset_promoted: "reviewTraceStepChangesetPromotedLabel",
};

export function traceStepLabel(step: PreviewTraceStep, labels: EditorShellLabels): string {
  return labels[STEP_LABEL_KEYS[step.kind]];
}

/**
 * The one-sentence answer to "why is this version where it is".
 *
 * Order matters: a closed changeset, then "no decision", then the reviewer's verdict, then staleness. A
 * stale approval is reported as stale rather than as approved, because the approval no longer describes
 * what is published — that is the whole reason the trace exists.
 */
export function traceHeadline(trace: PreviewDecisionTrace, labels: EditorShellLabels): string {
  if (trace.changeset.state === "promoted") {
    return trace.changeset.promotedAt
      ? labels.reviewTracePromotedAtTemplate.replace(
          "{time}",
          formatTraceTime(trace.changeset.promotedAt, labels),
        )
      : labels.reviewTracePromotedLabel;
  }
  if (trace.changeset.state === "discarded") return labels.reviewTraceDiscardedLabel;
  if (!trace.verdict) return labels.reviewTraceNoVerdictLabel;
  if (trace.verdict.decision === "changes_requested") {
    return labels.reviewTraceChangesRequestedLabel;
  }
  if (trace.verdict.stale) {
    return labels.reviewTraceStaleApprovalLabel;
  }
  return labels.reviewTraceApprovedReadyTemplate.replace(
    "{revision}",
    shortRevision(trace.revision.approvedFingerprint, labels),
  );
}

/** The first 8 characters of a content hash; enough to name a revision in a sentence. */
export function shortRevision(fingerprint: string | null, labels: EditorShellLabels): string {
  return fingerprint ? fingerprint.slice(0, 8) : labels.reviewTraceUnknownRevisionLabel;
}

export function traceRevisionLabel(trace: PreviewDecisionTrace, labels: EditorShellLabels): string {
  const approved = trace.revision.approvedFingerprint
    ? shortRevision(trace.revision.approvedFingerprint, labels)
    : labels.reviewTraceNoRevisionLabel;
  const current = shortRevision(trace.revision.currentFingerprint, labels);
  return labels.reviewTraceRevisionTemplate
    .replace("{approved}", approved)
    .replace("{current}", current)
    .replace("{match}", trace.revision.matches ? labels.reviewTraceRevisionMatchSuffix : "");
}

/** The refusal reasons, as sentences. Empty means a promote guard may proceed. */
export function traceBlockers(trace: PreviewDecisionTrace): string[] {
  return trace.promotion.blockers.map((blocker) => blocker.message);
}

/**
 * The changeset-wide comment totals, labelled with "on this version" by the caller.
 *
 * `carried` is the number of threads written on an earlier changeset and still anchored here — the count
 * that tells an operator an old objection may still be open.
 */
export function traceCommentSummary(
  trace: PreviewDecisionTrace,
  labels: EditorShellLabels,
): string {
  const { open, resolved, carried } = trace.comments;
  const base = labels.reviewCountsTemplate
    .replace("{open}", String(open))
    .replace("{resolved}", String(resolved));
  return carried > 0
    ? `${base}${labels.reviewTraceCarriedSuffixTemplate.replace("{carried}", String(carried))}`
    : base;
}

export type CommentGroup = {
  /** `element:<id>` for an anchored thread, `version` for the whole-version notes. */
  key: string;
  label: string;
  comments: PreviewCommentDto[];
};

/**
 * Group a flat thread by anchor, oldest group first — the order the reader walks the page in.
 *
 * Orphans get their own group at the end and keep their last known path in the label, which is the P4
 * requirement: a comment on a section that no longer exists must still say where it was written.
 */
export function groupComments(
  comments: readonly PreviewCommentDto[],
  labels: EditorShellLabels,
): CommentGroup[] {
  const groups = new Map<string, CommentGroup>();
  for (const comment of comments) {
    const key =
      commentState(comment) === "orphaned"
        ? "orphaned"
        : comment.elementId
          ? `element:${comment.elementId}`
          : "version";
    const existing = groups.get(key);
    if (existing) {
      existing.comments.push(comment);
      continue;
    }
    const label =
      key === "orphaned"
        ? labels.reviewOrphanedGroupTemplate.replace(
            "{anchor}",
            commentAnchorLabel(comment, labels),
          )
        : key === "version"
          ? labels.reviewWholeVersionLabel
          : commentAnchorLabel(comment, labels);
    groups.set(key, { key, label, comments: [comment] });
  }
  const ordered = [...groups.values()].filter((group) => group.key !== "orphaned");
  const orphaned = groups.get("orphaned");
  return orphaned ? [...ordered, orphaned] : ordered;
}

/** Counts for the collapsed toggle: open threads are the actionable number. */
export function commentCounts(comments: readonly PreviewCommentDto[]): {
  open: number;
  resolved: number;
  orphaned: number;
} {
  let open = 0;
  let resolved = 0;
  let orphaned = 0;
  for (const comment of comments) {
    if (comment.resolvedAt) resolved += 1;
    else open += 1;
    if (comment.orphaned) orphaned += 1;
  }
  return { open, resolved, orphaned };
}
