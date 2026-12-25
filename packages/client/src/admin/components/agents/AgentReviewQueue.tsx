import { useActions, useStateValue } from "@json-render/react";
import { type AgentReviewQueueEntry, agentActorLabel } from "@noname/contracts";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../../components/ui/card";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { fillLabelTemplate } from "../../../lib/label-template";
import { navigateApp } from "../../../platform/app-navigation";
import { AgentDraftReview } from "./AgentDraftReview";
import type { AgentReviewQueueLabels } from "./agent-review-queue-labels";
import { runStatusLabel } from "./agent-workspace-model";

/**
 * The reviewer queue (`/admin/settings/agents/review`, RFC §9.4).
 *
 * The server's `/api/agents/reviews` read is already filtered to open requests the viewer may review; each
 * draft's `canApprove`/`canApply`/`applyPermission` is the viewer's own projection. An admin or owner without a
 * draft-kind permission sees the request and can review, but apply is disabled with the permission it needs.
 */
export function AgentReviewQueue({ props }: ComponentCtx<AgentReviewQueueLabels>) {
  const { execute } = useActions();
  const catalog = useCatalogSubmit();
  const { submit, error, success } = catalog;
  const reviews =
    (useStateValue(ADMIN_STATE.agentReview.reviews) as AgentReviewQueueEntry[] | undefined) ?? [];
  const loading = (useStateValue(ADMIN_STATE.agentReview.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.agentReview.error) as string | null | undefined;

  const runAction = (
    action: Parameters<typeof submit>[0]["action"],
    params: Record<string, unknown>,
    successMessage: string,
  ) => {
    catalog.reset();
    void submit({ action, params, successMessage });
  };
  const refresh = () => {
    void execute({ action: "loadAgentReviewQueue" });
  };

  return (
    <div className="max-w-5xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle>{props.title}</CardTitle>
          {props.description ? (
            <p className="mt-1 text-sm text-muted-foreground">{props.description}</p>
          ) : null}
        </div>
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={refresh}>
          {loading ? props.refreshingLabel : props.refreshLabel}
        </Button>
      </div>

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
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{mergeCatalogError(error, loadError)}</AlertDescription>
        </Alert>
      ) : null}
      {success ? (
        <Alert>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      ) : null}

      {loading && reviews.length === 0 ? (
        <p className="text-sm text-muted-foreground">{props.loadingLabel}</p>
      ) : reviews.length === 0 && !loadError ? (
        <p className="text-sm text-muted-foreground">{props.emptyLabel}</p>
      ) : null}

      {reviews.map((review) => (
        <Card key={review.id}>
          <CardHeader className="space-y-2">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <CardTitle className="text-base">{props.reviewRequestTitle}</CardTitle>
                <p className="mt-1 text-sm text-muted-foreground">
                  {props.runLabel}:{" "}
                  <span className="font-mono text-xs break-all">{review.runId}</span>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {review.runStatus ? (
                  <Badge title={review.runStatus}>{runStatusLabel(review.runStatus, props)}</Badge>
                ) : null}
                <Badge variant="outline">
                  {fillLabelTemplate(props.requestedByTemplate, {
                    actor: agentActorLabel(review.requestedBy, props.unknownUserLabel),
                  })}
                </Badge>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              {props.requestedAtLabel}: {new Date(review.requestedAt).toLocaleString()}
            </p>
            {review.note ? (
              <p className="text-sm">
                <span className="text-xs text-muted-foreground">{props.noteLabel}: </span>
                {review.note}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild size="sm" variant="outline">
                <a
                  href={`/admin/agents/runs/${encodeURIComponent(review.runId)}`}
                  onClick={(event) => {
                    event.preventDefault();
                    navigateApp(`/admin/agents/runs/${encodeURIComponent(review.runId)}`);
                  }}
                >
                  {props.openRunLabel}
                </a>
              </Button>
              {review.canReview ? (
                <span className="text-xs text-muted-foreground">{props.canReviewLabel}</span>
              ) : null}
              {review.drafts.some(
                (draft) =>
                  (draft.status === "draft" || draft.status === "approved") && draft.canApply,
              ) ? null : review.drafts.some(
                  (draft) => draft.status === "draft" || draft.status === "approved",
                ) ? (
                <span className="text-xs text-muted-foreground">{props.applyBlockedLabel}</span>
              ) : null}
            </div>
          </CardHeader>
          <CardContent>
            <AgentDraftReview
              labels={props}
              drafts={review.drafts}
              actions={{
                pending: catalog.pending,
                onApprove: (draft) =>
                  runAction(
                    "approveAgentDraft",
                    { draftId: draft.id, runId: review.runId },
                    props.draftApprovedMessage,
                  ),
                onApproveAndApply: (draft) =>
                  runAction(
                    "applyAgentRunDrafts",
                    { runId: review.runId, draftIds: [draft.id] },
                    props.draftAppliedMessage,
                  ),
                onApply: (draft) =>
                  runAction(
                    "applyAgentRunDrafts",
                    { runId: review.runId, draftIds: [draft.id] },
                    props.draftAppliedMessage,
                  ),
                onReject: (draft) =>
                  runAction(
                    "rejectAgentDraft",
                    { draftId: draft.id, runId: review.runId },
                    props.draftRejectedMessage,
                  ),
                onApplyAll: (drafts) =>
                  runAction(
                    "applyAgentRunDrafts",
                    { runId: review.runId, draftIds: drafts.map((draft) => draft.id) },
                    props.draftAppliedMessage,
                  ),
              }}
            />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
