import { useActions, useStateValue } from "@json-render/react";
import type {
  AgentApprovalDecisionInput,
  AgentApprovalRequestDto,
  AgentRunReviewDto,
  AgentTaskDto,
} from "@noname/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { parseOrchestrateOutput } from "../../../auth/agents";
import { EffectApprovalCard } from "../../../components/agents/effect-approval-card";
import { guardedApprovalRequests } from "../../../components/agents/effect-approval-model";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { Label } from "../../../components/ui/label";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { useAdminManifest } from "../../../platform/admin-manifest";
import { navigateApp } from "../../../platform/app-navigation";
import { AgentDraftReview } from "./AgentDraftReview";
import type { AgentRunWorkspaceLabels } from "./agent-run-labels";
import {
  draftKindLabel,
  isDraftActionable,
  reviewRequestedFromSearch,
  runIdFromAdminRunPath,
  runStatusLabel,
} from "./agent-workspace-model";
import { stepStatusLabel } from "./orchestrate-output";

/**
 * The dedicated agent workspace (`/admin/agents/runs/:runId`, RFC §9.2/§9.3).
 *
 * The run id is read from the URL (deep-linkable and refresh-safe). The timeline, grouped effect-approval cards,
 * grouped draft review and review-request state are all server reads; every button is the viewer's own projected
 * permission. A proposal run has no approval stop — only its drafts appear for review.
 */
export function AgentRunWorkspace({ props }: ComponentCtx<AgentRunWorkspaceLabels>) {
  const { execute } = useActions();
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const catalog = useCatalogSubmit();
  const manifest = useAdminManifest();

  const pathname = typeof window === "undefined" ? "" : window.location.pathname;
  const search = typeof window === "undefined" ? "" : window.location.search;
  const runId = useMemo(() => runIdFromAdminRunPath(pathname), [pathname]);
  const requestReviewOnLoad = useMemo(() => reviewRequestedFromSearch(search), [search]);
  const loadParams = useMemo(() => ({ runId }), [runId]);
  useMountAction("loadAgentRunWorkspace", loadParams);

  const task =
    (useStateValue(ADMIN_STATE.agentRun.task) as AgentTaskDto | null | undefined) ?? null;
  const taskError = useStateValue(ADMIN_STATE.agentRun.taskError) as string | null | undefined;
  const approvals =
    (useStateValue(ADMIN_STATE.agentRun.approvals) as AgentApprovalRequestDto[] | undefined) ?? [];
  const approvalsError = useStateValue(ADMIN_STATE.agentRun.approvalsError) as
    | string
    | null
    | undefined;
  const review =
    (useStateValue(ADMIN_STATE.agentRun.review) as AgentRunReviewDto | null | undefined) ?? null;
  const reviewError = useStateValue(ADMIN_STATE.agentRun.reviewError) as string | null | undefined;
  const loading = (useStateValue(ADMIN_STATE.agentRun.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.agentRun.error) as string | null | undefined;

  const [decidingKey, setDecidingKey] = useState<string | null>(null);
  const [reviewNote, setReviewNote] = useState("");
  const [autoReviewError, setAutoReviewError] = useState<string | null>(null);
  const autoReviewRequestedRef = useRef(false);
  const { submit, error: submitError, success } = catalog;

  const status = task?.status ?? review?.run.status ?? null;
  useEffect(() => {
    if (!runId || status === null) return;
    if (status !== "pending" && status !== "running" && status !== "awaiting_approval") return;
    const timer = window.setInterval(() => {
      void executeRef.current({ action: "loadAgentRunWorkspace", params: { runId } });
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [runId, status]);

  const reviewableDrafts = (review?.drafts ?? []).filter(isDraftActionable);
  const drafts = review?.drafts ?? [];
  const guarded = guardedApprovalRequests(approvals);
  const runSettled =
    status === "completed" || status === "failed" || status === "approved" || status === "rejected";
  const runStatus = status ? runStatusLabel(status, props) : null;
  const applyPermissions = [
    ...new Set(
      drafts
        .filter((draft) => isDraftActionable(draft) && !draft.canApply && draft.applyPermission)
        .map((draft) => draft.applyPermission as string),
    ),
  ];
  const routes = manifest.manifest?.routes ?? null;
  const reviewRouteAvailable =
    routes === null ? true : routes.some((route) => route.path === "/admin/settings/agents/review");
  const settingsRouteAvailable =
    routes === null ? false : routes.some((route) => route.path === "/admin/settings/agents");

  useEffect(() => {
    if (!requestReviewOnLoad || autoReviewRequestedRef.current) return;
    if (!runSettled) return;
    if (!review || review.review.requested) return;
    const draftIds = review.drafts.filter(isDraftActionable).map((draft) => draft.id);
    if (draftIds.length === 0) return;
    autoReviewRequestedRef.current = true;
    void executeRef
      .current({
        action: "requestAgentRunReview",
        params: { runId, draftIds },
      })
      .then(() => {
        setAutoReviewError(null);
        // One-shot intent: drop the hand-off flag after a successful request so a later refresh cannot
        // reinterpret it as a new request once the open request has resolved.
        if (typeof window !== "undefined") {
          window.history.replaceState(null, "", `/admin/agents/runs/${encodeURIComponent(runId)}`);
        }
      })
      .catch((error: unknown) => {
        setAutoReviewError(error instanceof Error ? error.message : String(error));
      });
  }, [requestReviewOnLoad, review, runId, runSettled]);

  const runAction = (
    action: Parameters<typeof submit>[0]["action"],
    params: Record<string, unknown>,
    successMessage?: string,
  ) => {
    catalog.reset();
    void submit({ action, params, ...(successMessage ? { successMessage } : {}) });
  };

  const requestReview = () => {
    if (reviewableDrafts.length === 0) return;
    runAction(
      "requestAgentRunReview",
      {
        runId,
        draftIds: reviewableDrafts.map((draft) => draft.id),
        ...(reviewNote.trim() ? { note: reviewNote.trim() } : {}),
      },
      props.requestReviewDoneMessage,
    );
  };

  const decideApproval = (request: AgentApprovalRequestDto, input: AgentApprovalDecisionInput) => {
    setDecidingKey(`${request.id}:all`);
    const rejected =
      input.rejectAll === true ||
      ((input.decisions?.length ?? 0) > 0 &&
        (input.decisions ?? []).every((decision) => decision.decision === "rejected"));
    catalog.reset();
    void submit({
      action: "decideAgentApprovalRequest",
      params: { taskId: runId, requestId: request.id, ...input },
      successMessage: rejected ? props.approvalRejectMessage : props.approvalDecisionMessage,
    }).finally(() => setDecidingKey(null));
  };

  if (!runId) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{props.runNotFoundLabel}</AlertDescription>
      </Alert>
    );
  }

  const output = task ? parseOrchestrateOutput(task.output) : null;
  const timelineSteps = output?.steps ?? [];
  const timelineHasContent = timelineSteps.length > 0 || drafts.length > 0;

  return (
    <div className="max-w-5xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle>{props.title}</CardTitle>
          {props.description ? (
            <CardDescription className="mt-1">{props.description}</CardDescription>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => runAction("loadAgentRunWorkspace", { runId })}
          >
            {loading ? props.refreshingLabel : props.refreshLabel}
          </Button>
          <Button asChild size="sm" variant="ghost">
            <a
              href={props.createHref}
              onClick={(event) => {
                event.preventDefault();
                navigateApp(props.createHref);
              }}
            >
              {props.backToCreateLabel}
            </a>
          </Button>
          {reviewRouteAvailable ? (
            <Button asChild size="sm" variant="ghost">
              <a
                href={props.reviewQueueHref}
                onClick={(event) => {
                  event.preventDefault();
                  navigateApp(props.reviewQueueHref);
                }}
              >
                {props.reviewQueueLabel}
              </a>
            </Button>
          ) : null}
          {settingsRouteAvailable ? (
            <Button asChild size="sm" variant="ghost">
              <a
                href={props.agentsSettingsHref}
                onClick={(event) => {
                  event.preventDefault();
                  navigateApp(props.agentsSettingsHref);
                }}
              >
                {props.agentsSettingsLabel}
              </a>
            </Button>
          ) : null}
        </div>
      </div>

      {loadError ? (
        <Alert variant="destructive">
          <AlertDescription>
            {props.errorLabel} {loadError}
          </AlertDescription>
        </Alert>
      ) : null}
      {submitError ? (
        <Alert variant="destructive">
          <AlertDescription>{mergeCatalogError(submitError, loadError)}</AlertDescription>
        </Alert>
      ) : null}
      {success ? (
        <Alert>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      ) : null}

      {taskError ? (
        <Alert>
          <AlertDescription>
            {props.taskUnavailableLabel} {taskError}
          </AlertDescription>
        </Alert>
      ) : null}
      {reviewError ? (
        <Alert>
          <AlertDescription>
            {props.draftsErrorLabel} {reviewError}
          </AlertDescription>
        </Alert>
      ) : null}
      {autoReviewError && review && !review.review.requested ? (
        <Alert variant="destructive">
          <AlertDescription>
            {props.requestReviewAutoFailedTemplate.replace("{error}", autoReviewError)}
          </AlertDescription>
        </Alert>
      ) : null}
      {approvalsError ? (
        <Alert>
          <AlertDescription>
            {props.approvalsErrorLabel} {approvalsError}
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle className="text-base">{props.runIdLabel}</CardTitle>
              <CardDescription className="break-all font-mono text-xs">{runId}</CardDescription>
            </div>
            {runStatus ? <Badge title={status ?? undefined}>{runStatus}</Badge> : null}
          </div>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {loading && !task ? (
            <p className="text-sm text-muted-foreground">{props.loadingLabel}</p>
          ) : null}
          {task ? (
            <>
              <div>
                <p className="text-xs text-muted-foreground">{props.promptLabel}</p>
                <p>{task.prompt}</p>
              </div>
              <dl className="grid gap-2 sm:grid-cols-3">
                <div>
                  <dt className="text-xs text-muted-foreground">{props.statusLabel}</dt>
                  <dd>{runStatus ?? task.status}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{props.startedAtLabel}</dt>
                  <dd>{new Date(task.createdAt).toLocaleString()}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{props.updatedAtLabel}</dt>
                  <dd>{new Date(task.updatedAt).toLocaleString()}</dd>
                </div>
              </dl>
              {task.error ? (
                <Alert variant="destructive">
                  <AlertDescription>
                    {props.runErrorTitle}: {task.error}
                  </AlertDescription>
                </Alert>
              ) : null}
            </>
          ) : null}
          {!loading && !task && !taskError ? (
            <p className="text-sm text-muted-foreground">{props.runNotFoundLabel}</p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{props.timelineTitle}</CardTitle>
          <CardDescription>{props.timelineDescription}</CardDescription>
        </CardHeader>
        <CardContent>
          {timelineHasContent ? (
            <ol className="space-y-2">
              {timelineSteps.map((step) => (
                <li
                  key={`${step.index}-${step.tool}`}
                  className="rounded-md border px-3 py-2 text-sm"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{props.timelineStepLabel}</span>
                    <Badge variant="outline">{stepStatusLabel(step.status, props)}</Badge>
                    <span className="text-xs text-muted-foreground">
                      {props.timelineToolLabel}: <code>{step.tool}</code>
                    </span>
                    <span className="text-xs text-muted-foreground">{step.durationMs}ms</span>
                  </div>
                  {step.outputSummary ? (
                    <p className="mt-1 text-xs text-muted-foreground">{step.outputSummary}</p>
                  ) : null}
                </li>
              ))}
              {drafts.map((draft) => (
                <li key={`draft-${draft.id}`} className="rounded-md border px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{props.timelineDraftCreatedLabel}</span>
                    <Badge variant="secondary">{draftKindLabel(draft.kind, props)}</Badge>
                    <span className="text-xs text-muted-foreground">
                      {draft.title ?? draft.summary}
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-muted-foreground">{props.timelineEmptyLabel}</p>
          )}
        </CardContent>
      </Card>

      {guarded.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{props.effectApprovalTitle}</CardTitle>
            <CardDescription>{props.effectApprovalDescription}</CardDescription>
          </CardHeader>
          <CardContent>
            <EffectApprovalCard
              labels={props}
              requests={approvals}
              decidingKey={decidingKey}
              onDecide={decideApproval}
              onRequestReview={requestReview}
              requestReviewDisabled={reviewableDrafts.length === 0}
              showRequestReview
            />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{props.draftsTitle}</CardTitle>
          <CardDescription>{props.draftsDescription}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2 rounded-md border p-3">
            <p className="text-sm font-medium">{props.reviewStatusTitle}</p>
            {review?.review.requested ? (
              <div className="space-y-1 text-sm">
                <p className="font-medium">{props.requestReviewRequestedTitle}</p>
                <p className="text-muted-foreground">
                  {props.requestReviewRequestedByTemplate
                    .replace("{actor}", review.review.requestedBy ?? "")
                    .replace(
                      "{when}",
                      review.review.requestedAt
                        ? new Date(review.review.requestedAt).toLocaleString()
                        : "",
                    )}
                </p>
                {review.review.note ? (
                  <p className="text-muted-foreground">{review.review.note}</p>
                ) : null}
                <p className="text-muted-foreground">
                  {applyPermissions.length > 0
                    ? props.requestReviewAwaitingTemplate.replace(
                        "{permission}",
                        applyPermissions.join(", "),
                      )
                    : props.requestReviewAwaitingGenericLabel}
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  {props.requestReviewNotRequestedLabel}
                </p>
                <div className="space-y-1">
                  <Label htmlFor="agent-run-review-note">{props.requestReviewNoteLabel}</Label>
                  <textarea
                    id="agent-run-review-note"
                    className="min-h-20 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    value={reviewNote}
                    placeholder={props.requestReviewNotePlaceholder}
                    onChange={(event) => setReviewNote(event.target.value)}
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={catalog.pending || reviewableDrafts.length === 0}
                  onClick={requestReview}
                >
                  {props.requestReviewLabel}
                </Button>
                {reviewableDrafts.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {props.requestReviewUnavailableLabel}
                  </p>
                ) : null}
              </div>
            )}
          </div>

          <AgentDraftReview
            labels={props}
            drafts={drafts}
            actions={{
              pending: catalog.pending,
              onApprove: (draft) =>
                runAction(
                  "approveAgentDraft",
                  { draftId: draft.id, runId },
                  props.draftApprovedMessage,
                ),
              onApproveAndApply: (draft) =>
                runAction(
                  "applyAgentRunDrafts",
                  { runId, draftIds: [draft.id] },
                  props.applyDoneMessage,
                ),
              onApply: (draft) =>
                runAction(
                  "applyAgentRunDrafts",
                  { runId, draftIds: [draft.id] },
                  props.applyDoneMessage,
                ),
              onReject: (draft) =>
                runAction(
                  "rejectAgentDraft",
                  { draftId: draft.id, runId },
                  props.draftRejectedMessage,
                ),
              onApplyAll: (applyable) =>
                runAction(
                  "applyAgentRunDrafts",
                  { runId, draftIds: applyable.map((draft) => draft.id) },
                  props.bulkApplyDoneMessage,
                ),
            }}
          />
        </CardContent>
      </Card>
    </div>
  );
}
