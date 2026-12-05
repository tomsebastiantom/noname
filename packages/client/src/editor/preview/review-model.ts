import type {
  PreviewCommentDto,
  PreviewDecisionTrace,
  PreviewTraceStep,
} from "@noname/contracts/edge";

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
export function commentAnchorLabel(comment: PreviewCommentDto): string {
  if (comment.elementPath) return comment.elementPath;
  if (comment.elementId) return comment.elementId;
  return "Whole version";
}

/** Who wrote it. The reviewer's identity is the link; a member is shown by role, not by raw user id. */
export function commentAuthorLabel(comment: PreviewCommentDto): string {
  return comment.authorKind === "reviewer" ? "Client reviewer" : "Agency member";
}

export function formatTraceTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const STEP_LABEL: Record<PreviewTraceStep["kind"], string> = {
  changeset_created: "Changeset created",
  share_issued: "Review link issued",
  share_viewed: "Link opened",
  approved: "Approved",
  changes_requested: "Changes requested",
  share_revoked: "Link revoked",
  comment_added: "Comment added",
  comment_resolved: "Comment resolved",
  changeset_promoted: "Promoted to live",
};

export function traceStepLabel(step: PreviewTraceStep): string {
  return STEP_LABEL[step.kind];
}

/**
 * The one-sentence answer to "why is this version where it is".
 *
 * Order matters: a closed changeset, then "no decision", then the reviewer's verdict, then staleness. A
 * stale approval is reported as stale rather than as approved, because the approval no longer describes
 * what is published — that is the whole reason the trace exists.
 */
export function traceHeadline(trace: PreviewDecisionTrace): string {
  if (trace.changeset.state === "promoted") {
    return trace.changeset.promotedAt
      ? `Promoted to live on ${formatTraceTime(trace.changeset.promotedAt)}.`
      : "Promoted to live.";
  }
  if (trace.changeset.state === "discarded") return "This changeset was discarded.";
  if (!trace.verdict) return "No reviewer has decided on this changeset yet.";
  if (trace.verdict.decision === "changes_requested") {
    return "The reviewer asked for changes; promoting now would ignore that decision.";
  }
  if (trace.verdict.stale) {
    return "Approved, but the changeset was republished since — the approval is stale.";
  }
  return `Approved at revision ${shortRevision(trace.revision.approvedFingerprint)} — ready to promote.`;
}

/** The first 8 characters of a content hash; enough to name a revision in a sentence. */
export function shortRevision(fingerprint: string | null): string {
  return fingerprint ? fingerprint.slice(0, 8) : "unknown";
}

export function traceRevisionLabel(trace: PreviewDecisionTrace): string {
  const approved = trace.revision.approvedFingerprint
    ? shortRevision(trace.revision.approvedFingerprint)
    : "none";
  const current = shortRevision(trace.revision.currentFingerprint);
  return `Approved revision ${approved} · current ${current}${trace.revision.matches ? " (match)" : ""}`;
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
export function traceCommentSummary(trace: PreviewDecisionTrace): string {
  const { open, resolved, carried } = trace.comments;
  const base = `${open} open · ${resolved} resolved`;
  return carried > 0 ? `${base} · ${carried} carried from earlier changesets` : base;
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
export function groupComments(comments: readonly PreviewCommentDto[]): CommentGroup[] {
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
        ? `Orphaned — ${commentAnchorLabel(comment)}`
        : key === "version"
          ? "Whole version"
          : commentAnchorLabel(comment);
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
