import { useActions, useStateValue } from "@json-render/react";
import {
  type AgentReviewQueueCounts,
  type AgentReviewQueueEntry,
  type AgentReviewQueueSection,
  agentActorLabel,
} from "@noname/contracts";
import { useId, useState } from "react";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { fillLabelTemplate } from "../../../lib/label-template";
import { ADMIN_AGENT_RUN_ROUTE_PATH, useAdminManifest } from "../../../platform/admin-manifest";
import { navigateApp } from "../../../platform/app-navigation";
import { AdminPageActions } from "../shared/AdminPageSlots";
import { PagerButtons } from "../shared/PagerButtons";
import { AgentDraftReview } from "./AgentDraftReview";
import type { AgentReviewQueueLabels } from "./agent-review-queue-labels";
import { isDraftActionable, runStatusLabel } from "./agent-workspace-model";

const SECTION_ORDER: readonly AgentReviewQueueSection[] = [
  "needs_my_review",
  "waiting_on_someone_else",
  "ready_to_apply",
];

function sectionLabel(section: AgentReviewQueueSection, labels: AgentReviewQueueLabels): string {
  switch (section) {
    case "needs_my_review":
      return labels.needsMyReviewSectionLabel;
    case "waiting_on_someone_else":
      return labels.waitingOnSomeoneElseSectionLabel;
    case "ready_to_apply":
      return labels.readyToApplySectionLabel;
  }
}

/**
 * The reviewer queue (`/admin/settings/agents/review`, RFC §9.4) as a two-pane workspace.
 *
 * The server paginates the viewer's filtered queue and partitions each request into Needs my review
 * / Waiting on someone else / Ready to apply from the viewer's own review and apply gates; the
 * client never recomputes that decision. Section badges show whole-queue counts, not the rows on
 * this page. The left pane lists those sections and selects one request; the right pane previews
 * its drafts with the diff open, the run provenance the projection actually carries, and only the
 * actions the viewer may take. Request changes uses the existing review-gated draft rejection with
 * a note.
 */
export function AgentReviewQueue({ props }: ComponentCtx<AgentReviewQueueLabels>) {
  const { execute } = useActions();
  const catalog = useCatalogSubmit();
  const manifest = useAdminManifest();
  const sectionBaseId = useId();
  const changesFieldId = useId();
  const reviews =
    (useStateValue(ADMIN_STATE.agentReview.reviews) as AgentReviewQueueEntry[] | undefined) ?? [];
  const loading = (useStateValue(ADMIN_STATE.agentReview.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.agentReview.error) as string | null | undefined;
  const counts = useStateValue(ADMIN_STATE.agentReview.counts) as
    AgentReviewQueueCounts | undefined;
  const nextCursor = useStateValue(ADMIN_STATE.agentReview.nextCursor) as string | null | undefined;
  const pageCursors = (useStateValue(ADMIN_STATE.agentReview.pageCursors) as
    Array<string | null> | undefined) ?? [null];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [changesOpen, setChangesOpen] = useState(false);
  const [changesNote, setChangesNote] = useState("");

  const sections = SECTION_ORDER.map((section) => {
    const items = reviews.filter((review) => review.section === section);
    const total = counts
      ? section === "needs_my_review"
        ? counts.needsMyReview
        : section === "waiting_on_someone_else"
          ? counts.waitingOnSomeoneElse
          : counts.readyToApply
      : null;
    return {
      section,
      label: sectionLabel(section, props),
      items,
      total,
    };
  });
  // The initial preview follows the workflow order (needs my review first), not whichever section
  // has the newest request; an explicit selection is always kept until that request disappears.
  const firstInSectionOrder = sections.flatMap((section) => section.items)[0] ?? null;
  const selected = reviews.find((review) => review.id === selectedId) ?? firstInSectionOrder;
  const runRoute =
    manifest.manifest?.routes.find((route) => route.path === ADMIN_AGENT_RUN_ROUTE_PATH) ?? null;
  const runHref =
    selected && runRoute
      ? runRoute.path.replace(":runId", encodeURIComponent(selected.runId))
      : null;
  const actionableDrafts = selected ? selected.drafts.filter(isDraftActionable) : [];
  const openDraftIds = actionableDrafts.map((draft) => draft.id);
  const canRequestChanges = (selected?.canReview ?? false) && openDraftIds.length > 0;
  const anyApplyable = actionableDrafts.some((draft) => draft.canApply);
  const agentLabel = selected
    ? selected.provenance.agentName?.trim() || props.provenanceNotRecordedLabel
    : props.provenanceNotRecordedLabel;
  const sourcesLabel = selected?.provenance.sources?.length
    ? selected.provenance.sources.join(", ")
    : props.provenanceNotRecordedLabel;

  const runAction = (
    action: Parameters<typeof catalog.submit>[0]["action"],
    params: Record<string, unknown>,
    successMessage: string,
  ) => {
    catalog.reset();
    void catalog.submit({ action, params, successMessage });
  };
  const refresh = () => {
    void execute({ action: "loadAgentReviewQueue" });
  };
  const selectRequest = (reviewId: string) => {
    setSelectedId(reviewId);
    setChangesOpen(false);
    setChangesNote("");
  };
  const requestedByLabel = (review: AgentReviewQueueEntry) =>
    fillLabelTemplate(props.requestedByTemplate, {
      actor: agentActorLabel(review.requestedBy, props.unknownUserLabel),
    });
  const pager =
    pageCursors.length > 1 || nextCursor ? (
      <PagerButtons
        previousLabel={props.previousLabel}
        nextLabel={props.nextLabel}
        previousDisabled={loading || pageCursors.length <= 1}
        nextDisabled={loading || !nextCursor}
        onPrevious={() => void execute({ action: "previousAgentReviewQueuePage" })}
        onNext={() => void execute({ action: "nextAgentReviewQueuePage" })}
      />
    ) : null;

  return (
    <div className="space-y-6">
      <AdminPageActions>
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={refresh}>
          {loading ? props.refreshingLabel : props.refreshLabel}
        </Button>
      </AdminPageActions>

      {loadError ? (
        <Alert variant="destructive">
          <AlertDescription>
            {props.errorLabel} {loadError}
          </AlertDescription>
          <Button type="button" size="sm" variant="outline" onClick={refresh}>
            {props.retryLabel}
          </Button>
        </Alert>
      ) : null}
      {catalog.error ? (
        <Alert variant="destructive">
          <AlertDescription>{mergeCatalogError(catalog.error, loadError)}</AlertDescription>
        </Alert>
      ) : null}
      {catalog.success ? (
        <Alert>
          <AlertDescription>{catalog.success}</AlertDescription>
        </Alert>
      ) : null}

      {loading && reviews.length === 0 ? (
        <p className="text-sm text-muted-foreground">{props.loadingLabel}</p>
      ) : null}
      {reviews.length === 0 && !loading && !loadError ? (
        <p className="text-sm text-muted-foreground">{props.emptyLabel}</p>
      ) : null}

      {selected ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          <nav aria-label={props.sectionsAriaLabel} className="min-w-0 space-y-4">
            {sections.map((sectionItem) => {
              const headingId = `${sectionBaseId}-${sectionItem.section}`;
              return (
                <section key={sectionItem.section} aria-labelledby={headingId} className="min-w-0">
                  <h3 id={headingId} className="flex items-center gap-2 text-sm font-semibold">
                    {sectionItem.label}
                    {sectionItem.total !== null ? (
                      <Badge variant="outline">{sectionItem.total}</Badge>
                    ) : null}
                  </h3>
                  {sectionItem.total === 0 && sectionItem.items.length === 0 ? (
                    <p className="mt-2 text-xs text-muted-foreground">{props.sectionEmptyLabel}</p>
                  ) : (
                    <ul className="mt-2 space-y-2">
                      {sectionItem.items.map((review) => {
                        const isSelected = selected.id === review.id;
                        return (
                          <li key={review.id}>
                            <button
                              type="button"
                              aria-current={isSelected ? "true" : undefined}
                              className={`w-full rounded-md border p-3 text-left transition-colors ${
                                isSelected
                                  ? "border-primary bg-primary/5"
                                  : "border-input hover:bg-muted/40"
                              }`}
                              onClick={() => selectRequest(review.id)}
                            >
                              <span className="block truncate text-sm font-medium">
                                {review.drafts[0]?.title ??
                                  review.drafts[0]?.summary ??
                                  props.reviewRequestTitle}
                              </span>
                              <span className="mt-1 block truncate text-xs text-muted-foreground">
                                {requestedByLabel(review)}
                              </span>
                              <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                {review.runStatus ? (
                                  <Badge title={review.runStatus}>
                                    {runStatusLabel(review.runStatus, props)}
                                  </Badge>
                                ) : null}
                                <span>
                                  {fillLabelTemplate(props.draftCountTemplate, {
                                    count: String(review.drafts.length),
                                  })}
                                </span>
                                <span>{new Date(review.requestedAt).toLocaleString()}</span>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              );
            })}
            {pager}
          </nav>

          <section aria-label={props.previewAriaLabel} className="min-w-0">
            <div className="min-w-0 space-y-4 rounded-lg border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-base font-semibold">{props.reviewRequestTitle}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">{requestedByLabel(selected)}</p>
                  <p className="text-xs text-muted-foreground">
                    {props.requestedAtLabel}: {new Date(selected.requestedAt).toLocaleString()}
                  </p>
                  {selected.note ? (
                    <p className="mt-2 text-sm">
                      <span className="text-xs text-muted-foreground">{props.noteLabel}: </span>
                      {selected.note}
                    </p>
                  ) : null}
                </div>
                {selected.runStatus ? (
                  <Badge title={selected.runStatus}>
                    {runStatusLabel(selected.runStatus, props)}
                  </Badge>
                ) : null}
              </div>

              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {props.provenanceTitle}
                </h4>
                <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-xs text-muted-foreground">{props.provenanceAgentLabel}</dt>
                    <dd>{agentLabel}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{props.provenanceModelLabel}</dt>
                    <dd>{selected.provenance.model ?? props.provenanceNotRecordedLabel}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-xs text-muted-foreground">
                      {props.provenanceSourcesLabel}
                    </dt>
                    <dd className="break-all text-xs">{sourcesLabel}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-xs text-muted-foreground">{props.runLabel}</dt>
                    <dd className="break-all font-mono text-xs">{selected.runId}</dd>
                  </div>
                </dl>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {runHref ? (
                  <Button asChild size="sm" variant="outline">
                    <a
                      href={runHref}
                      onClick={(event) => {
                        event.preventDefault();
                        navigateApp(runHref);
                      }}
                    >
                      {props.openRunLabel}
                    </a>
                  </Button>
                ) : null}
                {selected.canReview ? (
                  <span className="text-xs text-muted-foreground">{props.canReviewLabel}</span>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    {props.waitingOnSomeoneElseLabel}
                  </span>
                )}
                {selected.canReview && actionableDrafts.length > 0 && !anyApplyable ? (
                  <span className="text-xs text-muted-foreground">{props.applyBlockedLabel}</span>
                ) : null}
              </div>

              {canRequestChanges ? (
                changesOpen ? (
                  <form
                    className="space-y-2 rounded-md border p-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const note = changesNote.trim();
                      if (!note) return;
                      catalog.reset();
                      void catalog.submit({
                        action: "requestAgentRunChanges",
                        params: {
                          runId: selected.runId,
                          draftIds: openDraftIds,
                          reason: note,
                        },
                        successMessage: props.requestChangesMessage,
                        onSuccess: () => {
                          setChangesOpen(false);
                          setChangesNote("");
                        },
                      });
                    }}
                  >
                    <p className="text-sm font-medium">{props.requestChangesLabel}</p>
                    <p className="text-xs text-muted-foreground">{props.requestChangesHint}</p>
                    <label
                      htmlFor={changesFieldId}
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      {props.requestChangesReasonLabel}
                    </label>
                    <textarea
                      id={changesFieldId}
                      value={changesNote}
                      maxLength={500}
                      rows={3}
                      placeholder={props.requestChangesReasonPlaceholder}
                      className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                      onChange={(event) => setChangesNote(event.target.value)}
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="submit"
                        size="sm"
                        disabled={catalog.pending || changesNote.trim().length === 0}
                      >
                        {props.requestChangesSubmitLabel}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={catalog.pending}
                        onClick={() => {
                          setChangesOpen(false);
                          setChangesNote("");
                        }}
                      >
                        {props.requestChangesCancelLabel}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={catalog.pending}
                      onClick={() => setChangesOpen(true)}
                    >
                      {props.requestChangesLabel}
                    </Button>
                  </div>
                )
              ) : null}

              <AgentDraftReview
                labels={props}
                drafts={selected.drafts}
                defaultDiffOpen
                actions={{
                  pending: catalog.pending,
                  onApprove: (draft) =>
                    runAction(
                      "approveAgentDraft",
                      { draftId: draft.id, runId: selected.runId },
                      props.draftApprovedMessage,
                    ),
                  onApproveAndApply: (draft) =>
                    runAction(
                      "applyAgentRunDrafts",
                      { runId: selected.runId, draftIds: [draft.id] },
                      props.draftAppliedMessage,
                    ),
                  onApply: (draft) =>
                    runAction(
                      "applyAgentRunDrafts",
                      { runId: selected.runId, draftIds: [draft.id] },
                      props.draftAppliedMessage,
                    ),
                  onReject: (draft) =>
                    runAction(
                      "rejectAgentDraft",
                      { draftId: draft.id, runId: selected.runId },
                      props.draftRejectedMessage,
                    ),
                  onApplyAll: (drafts) =>
                    runAction(
                      "applyAgentRunDrafts",
                      {
                        runId: selected.runId,
                        draftIds: drafts.map((draft) => draft.id),
                      },
                      props.draftAppliedMessage,
                    ),
                }}
              />
            </div>
          </section>
        </div>
      ) : null}
      {!selected && pager ? <div className="min-w-0">{pager}</div> : null}
    </div>
  );
}
