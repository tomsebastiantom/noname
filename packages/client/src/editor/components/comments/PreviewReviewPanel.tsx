import type { PreviewCommentDto, PreviewDecisionTrace } from "@noname/contracts/edge";
import { useState } from "react";
import {
  commentAuthorLabel,
  commentCounts,
  commentState,
  formatTraceTime,
  groupComments,
  shortRevision,
  traceBlockers,
  traceCommentSummary,
  traceHeadline,
  traceRevisionLabel,
  traceStepLabel,
} from "../../preview/review-model";
import type { EditorShellLabels } from "../../schemas/components";

/**
 * The editor's review panel: per-section comments and the decision trace, side by side.
 *
 * Presentational on purpose — every fact is a prop, and the fetch/mutation state lives in
 * `usePreviewReview`. That is what lets `renderToStaticMarkup` test the shipped markup in the node test
 * environment, and it keeps the two questions apart: "what does a thread look like" is a rendering
 * decision, "when do we refetch" is not.
 *
 * The two counts are labelled because they answer different questions: the toggle row counts **this page**
 * (including its changeset notes), while the trace counts **the whole changeset** (every page it published,
 * including threads carried from earlier versions). Two numbers with one label is how a reader concludes
 * the product is wrong.
 */

export type ReviewAnchor = { elementId: string | null };

export type PreviewReviewPanelProps = {
  snapshotId: string | null;
  /** The layout template the panel is showing; part of the comment's anchor. */
  pageKey: string;
  /** The locale the page is being edited in; recorded with a new comment (and shown on the thread). */
  locale: string | null;
  /** The element currently selected in the canvas; the anchor for a new comment. */
  selectedElementId: string | null;
  comments: readonly PreviewCommentDto[];
  trace: PreviewDecisionTrace | null;
  loading: boolean;
  busy: boolean;
  error: string | null;
  notice: string | null;
  onAdd: (body: string, anchor: ReviewAnchor) => void;
  onResolve: (comment: PreviewCommentDto, resolved: boolean) => void;
  onRefresh: () => void;
  /** Editor shell labels (flat props from the visual_editor layout). */
  labels: EditorShellLabels;
  /** Test/standalone convenience; the editor mounts it collapsed so it does not crowd the canvas. */
  defaultOpen?: boolean;
};

const STATE_TONE: Record<ReturnType<typeof commentState>, string> = {
  open: "text-amber-700 dark:text-amber-400",
  resolved: "text-emerald-700 dark:text-emerald-400",
  orphaned: "text-destructive",
};

export function PreviewReviewPanel(props: PreviewReviewPanelProps) {
  const {
    snapshotId,
    locale,
    selectedElementId,
    comments,
    trace,
    loading,
    busy,
    error,
    notice,
    onAdd,
    onResolve,
    onRefresh,
    labels,
    defaultOpen = false,
  } = props;
  const [open, setOpen] = useState(defaultOpen);
  const [draft, setDraft] = useState("");
  const counts = commentCounts(comments);
  const groups = groupComments(comments, labels);
  const anchorLabel = selectedElementId ? selectedElementId : labels.reviewWholeVersionAnchor;
  const countsLabel = `${labels.reviewCountsTemplate
    .replace("{open}", String(counts.open))
    .replace("{resolved}", String(counts.resolved))}${
    counts.orphaned > 0
      ? labels.reviewOrphanedCountTemplate.replace("{orphaned}", String(counts.orphaned))
      : ""
  }`;
  const commentLabel = `${labels.reviewCommentOnTemplate.replace("{anchor}", anchorLabel)}${
    locale ? labels.reviewCommentLocaleTemplate.replace("{locale}", locale) : ""
  }`;

  return (
    <section
      className="shrink-0 border-t border-border bg-background/60 px-3 py-1.5"
      aria-label={labels.reviewPanelAriaLabel}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          className="rounded-md border border-border bg-background px-2 py-0.5 font-medium hover:bg-muted"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        >
          {open ? labels.reviewHideLabel : labels.reviewShowLabel}
        </button>
        <span className="text-muted-foreground">
          {countsLabel} {labels.reviewPageScopeSuffix}
        </span>
        {trace ? (
          <span className="text-muted-foreground">{traceHeadline(trace, labels)}</span>
        ) : null}
        <button
          type="button"
          className="ml-auto rounded-md px-2 py-0.5 text-muted-foreground hover:text-foreground disabled:opacity-50"
          disabled={!snapshotId || loading}
          onClick={onRefresh}
        >
          {loading ? labels.reviewLoadingLabel : labels.reviewRefreshLabel}
        </button>
      </div>

      {open ? (
        <div className="mt-1.5 grid gap-3 text-xs">
          {!snapshotId ? (
            <p className="text-muted-foreground">{labels.reviewNoChangesetHint}</p>
          ) : (
            <>
              {error ? (
                <p className="text-destructive" role="alert">
                  {error}
                </p>
              ) : null}
              {notice && !error ? (
                <p className="text-emerald-700 dark:text-emerald-400" role="status">
                  {notice}
                </p>
              ) : null}

              <div className="grid gap-1">
                <label className="text-muted-foreground" htmlFor="preview-review-comment">
                  {commentLabel}
                </label>
                <textarea
                  id="preview-review-comment"
                  className="min-h-16 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
                  value={draft}
                  maxLength={4000}
                  placeholder={labels.reviewCommentPlaceholder}
                  onChange={(event) => setDraft(event.target.value)}
                />
                <button
                  type="button"
                  className="w-fit rounded-md border border-border bg-background px-2.5 py-1 font-medium hover:bg-muted disabled:opacity-50"
                  disabled={busy || draft.trim().length === 0}
                  onClick={() => {
                    onAdd(draft, { elementId: selectedElementId });
                    setDraft("");
                  }}
                >
                  {labels.reviewAddCommentLabel}
                </button>
              </div>

              {groups.length === 0 ? (
                <p className="text-muted-foreground">{labels.reviewNoCommentsLabel}</p>
              ) : (
                groups.map((group) => (
                  <div key={group.key} className="grid gap-1">
                    <h4 className="font-medium">{group.label}</h4>
                    <ul className="grid gap-1">
                      {group.comments.map((comment) => {
                        const state = commentState(comment);
                        return (
                          <li
                            key={comment.id}
                            className="rounded-md border border-border bg-background px-2 py-1"
                          >
                            <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                              <span>{commentAuthorLabel(comment, labels)}</span>
                              <span>{formatTraceTime(comment.createdAt, labels)}</span>
                              {comment.locale ? <span>{comment.locale}</span> : null}
                              <span className={STATE_TONE[state]}>
                                {state === "open"
                                  ? labels.reviewStateOpenLabel
                                  : state === "resolved"
                                    ? labels.reviewStateResolvedLabel
                                    : labels.reviewStateOrphanedLabel}
                              </span>
                              {comment.carriedFromSnapshotId ? (
                                <span title={labels.reviewCarriedTitle}>
                                  {labels.reviewCarriedFromTemplate.replace(
                                    "{revision}",
                                    comment.carriedFromSnapshotId.slice(0, 8),
                                  )}
                                </span>
                              ) : null}
                              <button
                                type="button"
                                className="ml-auto rounded-md px-1.5 py-0.5 hover:text-foreground disabled:opacity-50"
                                disabled={busy}
                                // Resolution records a state, not a location: an orphaned thread can be
                                // closed rather than staying open forever.
                                onClick={() => onResolve(comment, !comment.resolvedAt)}
                              >
                                {comment.resolvedAt
                                  ? labels.reviewReopenLabel
                                  : labels.reviewResolveLabel}
                              </button>
                            </div>
                            <p className="mt-1 text-foreground">{comment.body}</p>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))
              )}

              <div className="grid gap-1 border-t border-border pt-2">
                <h4 className="font-medium">{labels.reviewDecisionTraceTitle}</h4>
                {trace ? (
                  <>
                    <p className="text-foreground">{traceHeadline(trace, labels)}</p>
                    <p className="text-muted-foreground">{traceRevisionLabel(trace, labels)}</p>
                    <p className="text-muted-foreground">
                      {labels.reviewOnThisVersionPrefix} {traceCommentSummary(trace, labels)}
                    </p>
                    {traceBlockers(trace).length > 0 ? (
                      <ul className="list-disc pl-4 text-destructive">
                        {traceBlockers(trace).map((message) => (
                          <li key={message}>{message}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-emerald-700 dark:text-emerald-400">
                        {labels.reviewNoBlockerLabel}
                      </p>
                    )}
                    <ol className="grid gap-0.5 text-muted-foreground">
                      {trace.timeline.map((step) => (
                        <li key={`${step.at}-${step.kind}-${step.actor}`}>
                          <span className="text-foreground">{traceStepLabel(step, labels)}</span>{" "}
                          {formatTraceTime(step.at, labels)} · {step.actor}
                          {step.kind === "approved" ? (
                            <>
                              {" "}
                              · {labels.reviewTraceRevisionPrefix}{" "}
                              {shortRevision(trace.revision.approvedFingerprint, labels)}
                            </>
                          ) : null}
                          {step.detail ? <> — {step.detail}</> : null}
                        </li>
                      ))}
                    </ol>
                  </>
                ) : (
                  <p className="text-muted-foreground">{labels.reviewNoDecisionLabel}</p>
                )}
              </div>
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
