import { useActions, useStateValue } from "@json-render/react";
import { useMemo } from "react";
import { useAdminComponentState } from "../../../auth/admin-access";
import type { AgentDraft, AgentTask, ToolApproval } from "../../../auth/agents";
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
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { DataTable } from "../shared/DataTable";
import { approvalRows } from "./agent-approval-model";
import type { AgentDraftsAdminLabels } from "./agent-draft-labels";
import {
  draftActionState,
  draftAgentLabel,
  draftChangeCounts,
  draftDiffRows,
  draftDriftState,
  draftListDriftState,
} from "./agent-draft-model";

type BadgeVariant = "default" | "secondary" | "outline" | "success" | "muted";

function driftVariant(state: ReturnType<typeof draftDriftState>): BadgeVariant {
  if (state === "drifted") return "muted";
  if (state === "current") return "success";
  return "outline";
}

function changeVariant(change: "added" | "removed" | "changed"): BadgeVariant {
  if (change === "added") return "success";
  if (change === "removed") return "muted";
  return "outline";
}

/**
 * F4's review surface (G7): what the agents propose, and the human decisions that unblock them.
 *
 * Two reads, deliberately separate: the draft queue needs any draft-kind permission, the parked-run queue needs the
 * task list's `content:draft_write`. A reviewer who may read drafts but not runs must still get the drafts half, so a
 * refusal in the approvals half is rendered in that half instead of blanking the panel.
 *
 * The panel acts only through the existing routes: `POST /drafts/:id/{approve,apply,reject}` for drafts and
 * `PUT /tasks/:id/tool-approvals` for decisions. Approving a run's last outstanding tool makes the server resume and
 * enqueue it (SRV-EX-08); the panel re-reads the queue and the run leaves the list, which is the visible proof.
 */
function AgentDraftsAdminBody({ props }: ComponentCtx<AgentDraftsAdminLabels>) {
  const labels = props;
  const catalog = useCatalogSubmit();
  const { submit, error, success } = catalog;
  const { execute } = useActions();

  const drafts = (useStateValue(ADMIN_STATE.agentReview.drafts) as AgentDraft[] | undefined) ?? [];
  const draftsNextCursor = useStateValue(ADMIN_STATE.agentReview.draftsNextCursor) as
    | string
    | null
    | undefined;
  const draftsCursors = (useStateValue(ADMIN_STATE.agentReview.draftsCursors) as
    | Array<string | null>
    | undefined) ?? [null];
  const selectedDraftId = useStateValue(ADMIN_STATE.agentReview.selectedDraftId) as
    | string
    | null
    | undefined;
  const selectedDraft = useStateValue(ADMIN_STATE.agentReview.selectedDraft) as
    | AgentDraft
    | null
    | undefined;
  const loading = (useStateValue(ADMIN_STATE.agentReview.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.agentReview.error) as string | null | undefined;

  const approvalQueue =
    (useStateValue(ADMIN_STATE.agentReview.approvalQueue) as AgentTask[] | undefined) ?? [];
  const approvalQueueNextCursor = useStateValue(ADMIN_STATE.agentReview.approvalQueueNextCursor) as
    | string
    | null
    | undefined;
  const approvalQueueCursors = (useStateValue(ADMIN_STATE.agentReview.approvalQueueCursors) as
    | Array<string | null>
    | undefined) ?? [null];
  const approvals =
    (useStateValue(ADMIN_STATE.agentReview.approvals) as
      | Record<string, ToolApproval[]>
      | undefined) ?? {};
  const approvalDecisionNextCursors =
    (useStateValue(ADMIN_STATE.agentReview.approvalDecisionNextCursors) as
      | Record<string, string | null>
      | undefined) ?? {};
  const approvalsLoading =
    (useStateValue(ADMIN_STATE.agentReview.approvalsLoading) as boolean | undefined) ?? true;
  const approvalsError = useStateValue(ADMIN_STATE.agentReview.approvalsError) as
    | string
    | null
    | undefined;

  const draftColumns = useMemo(
    () => [
      {
        key: "agent",
        header: labels.agentColumnHeader,
        cell: (row: AgentDraft) => draftAgentLabel(row) ?? row.agentType ?? row.registeredAgentId,
      },
      { key: "kind", header: labels.kindColumnHeader, cell: (row: AgentDraft) => row.kind },
      {
        key: "status",
        header: labels.statusColumnHeader,
        cell: (row: AgentDraft) => <Badge variant="secondary">{row.status}</Badge>,
      },
      {
        key: "drift",
        header: labels.driftColumnHeader,
        cell: (row: AgentDraft) => {
          const drift = draftListDriftState(row);
          const driftLabel = {
            new: labels.driftNewLabel,
            current: labels.driftCurrentLabel,
            drifted: labels.driftDriftedLabel,
            unknown: labels.driftUnknownLabel,
          }[drift];
          return <Badge variant={driftVariant(drift)}>{driftLabel}</Badge>;
        },
      },
      {
        key: "summary",
        header: labels.summaryColumnHeader,
        cell: (row: AgentDraft) => row.summary,
      },
      {
        key: "created",
        header: labels.createdColumnHeader,
        cell: (row: AgentDraft) => new Date(row.createdAt).toLocaleString(),
      },
      {
        key: "actions",
        header: "",
        cell: (row: AgentDraft) => (
          <Button
            type="button"
            size="sm"
            variant={selectedDraftId === row.id ? "default" : "outline"}
            disabled={catalog.pending}
            onClick={() => {
              void submit({ action: "selectAgentDraft", params: { draftId: row.id } });
            }}
          >
            {labels.reviewLabel}
          </Button>
        ),
      },
    ],
    [labels, selectedDraftId, submit, catalog.pending],
  );

  function nextDraftsPage(): void {
    if (!draftsNextCursor) return;
    void execute({ action: "nextAgentDraftsPage" });
  }

  function previousDraftsPage(): void {
    if (draftsCursors.length <= 1) return;
    void execute({ action: "previousAgentDraftsPage" });
  }

  function nextApprovalQueuePage(): void {
    if (!approvalQueueNextCursor) return;
    void execute({ action: "nextAgentApprovalQueuePage" });
  }

  function previousApprovalQueuePage(): void {
    if (approvalQueueCursors.length <= 1) return;
    void execute({ action: "previousAgentApprovalQueuePage" });
  }

  if (loading) {
    return <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>;
  }

  const selectedActionState = selectedDraft ? draftActionState(selectedDraft) : null;
  const selectedDiffRows = draftDiffRows(selectedDraft?.diff?.entries);
  const selectedCounts = draftChangeCounts(selectedDraft?.diff?.entries);

  return (
    <div className="space-y-6">
      {loadError ? (
        <Alert variant="destructive">
          <AlertDescription>{loadError}</AlertDescription>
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

      <Card>
        <CardHeader>
          <CardTitle>{labels.draftsSectionTitle}</CardTitle>
          <CardDescription>{labels.draftsSectionDescription}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <DataTable
            columns={draftColumns}
            rows={drafts}
            rowKey={(row) => row.id}
            emptyMessage={labels.emptyDraftsLabel}
          />
          {drafts.length > 0 || draftsCursors.length > 1 ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading || draftsCursors.length <= 1}
                onClick={previousDraftsPage}
              >
                {labels.previousLabel}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading || !draftsNextCursor}
                onClick={nextDraftsPage}
              >
                {labels.nextLabel}
              </Button>
            </div>
          ) : null}

          {selectedDraft ? (
            <div className="space-y-4 rounded-lg border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-medium">{labels.reviewSectionTitle}</h3>
                  <p className="text-sm text-muted-foreground">{selectedDraft.summary}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">{selectedDraft.kind}</Badge>
                  <Badge variant="secondary">{selectedDraft.status}</Badge>
                  <Badge variant={driftVariant(draftDriftState(selectedDraft.diff))}>
                    {
                      {
                        new: labels.driftNewLabel,
                        current: labels.driftCurrentLabel,
                        drifted: labels.driftDriftedLabel,
                        unknown: labels.driftUnknownLabel,
                      }[draftDriftState(selectedDraft.diff)]
                    }
                  </Badge>
                </div>
              </div>

              <dl className="grid gap-2 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-muted-foreground">{labels.baseHashLabel}</dt>
                  <dd className="break-all font-mono text-xs">
                    {selectedDraft.diff?.baseHash ?? selectedDraft.baseHash ?? labels.noBaseLabel}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{labels.currentHashLabel}</dt>
                  <dd className="break-all font-mono text-xs">
                    {selectedDraft.diff?.currentHash ?? labels.noBaseLabel}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    {labels.changeAddedLabel} / {labels.changeRemovedLabel} /{" "}
                    {labels.changeChangedLabel}
                  </dt>
                  <dd className="font-mono text-xs">
                    {selectedCounts.added} / {selectedCounts.removed} / {selectedCounts.changed}
                  </dd>
                </div>
              </dl>

              {selectedDraft.diff?.drifted ? (
                <Alert variant="destructive">
                  <AlertDescription>{labels.driftBlocksApplyLabel}</AlertDescription>
                </Alert>
              ) : null}

              {selectedDraft.diff ? (
                <>
                  <DataTable
                    columns={[
                      {
                        key: "path",
                        header: labels.diffPathColumnHeader,
                        cell: (row) => <code className="text-xs">{row.path}</code>,
                      },
                      {
                        key: "change",
                        header: labels.diffChangeColumnHeader,
                        cell: (row) => (
                          <Badge variant={changeVariant(row.change)}>
                            {
                              {
                                added: labels.changeAddedLabel,
                                removed: labels.changeRemovedLabel,
                                changed: labels.changeChangedLabel,
                              }[row.change]
                            }
                          </Badge>
                        ),
                      },
                      {
                        key: "before",
                        header: labels.diffBeforeColumnHeader,
                        cell: (row) => (
                          <code className="block max-w-xs break-words text-xs">{row.before}</code>
                        ),
                      },
                      {
                        key: "after",
                        header: labels.diffAfterColumnHeader,
                        cell: (row) => (
                          <code className="block max-w-xs break-words text-xs">{row.after}</code>
                        ),
                      },
                    ]}
                    rows={selectedDiffRows}
                    rowKey={(row) => `${row.change}:${row.path}`}
                    emptyMessage={labels.noDiffLabel}
                  />
                  {selectedDraft.diff.truncated ? (
                    <p className="text-sm text-muted-foreground">{labels.diffTruncatedLabel}</p>
                  ) : null}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">{labels.noDiffLabel}</p>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {selectedActionState?.canApprove ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={catalog.pending}
                    onClick={() => {
                      void submit({
                        action: "approveAgentDraft",
                        params: { draftId: selectedDraft.id },
                        successMessage: labels.draftApprovedMessage,
                      });
                    }}
                  >
                    {labels.approveDraftLabel}
                  </Button>
                ) : null}
                {selectedActionState?.canApply ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={catalog.pending}
                    onClick={() => {
                      void submit({
                        action: "applyAgentDraft",
                        params: { draftId: selectedDraft.id },
                        successMessage: labels.draftAppliedMessage,
                      });
                    }}
                  >
                    {labels.applyDraftLabel}
                  </Button>
                ) : null}
                {selectedActionState?.canReject ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={catalog.pending}
                    onClick={() => {
                      void submit({
                        action: "rejectAgentDraft",
                        params: { draftId: selectedDraft.id },
                        successMessage: labels.draftRejectedMessage,
                      });
                    }}
                  >
                    {labels.rejectDraftLabel}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={catalog.pending}
                  onClick={() => {
                    void execute({ action: "selectAgentDraft", params: { draftId: null } });
                  }}
                >
                  {labels.closeDraftLabel}
                </Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{labels.approvalsSectionTitle}</CardTitle>
          <CardDescription>{labels.approvalsSectionDescription}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {approvalsError ? (
            <Alert>
              <AlertDescription>
                {labels.approvalsForbiddenLabel} {approvalsError}
              </AlertDescription>
            </Alert>
          ) : null}
          {approvalsLoading && !approvalsError ? (
            <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
          ) : null}
          {!approvalsLoading && !approvalsError && approvalQueue.length === 0 ? (
            <p className="text-sm text-muted-foreground">{labels.emptyApprovalsLabel}</p>
          ) : null}
          {approvalQueue.map((task) => {
            const rows = approvalRows(task, approvals[task.id] ?? [], null);
            return (
              <div key={task.id} className="space-y-3 rounded-lg border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs text-muted-foreground">{labels.approvalRunLabel}</p>
                    <p className="text-sm font-medium">{task.prompt}</p>
                  </div>
                  <Badge variant="outline">{task.type}</Badge>
                </div>
                {task.error ? <p className="text-xs text-muted-foreground">{task.error}</p> : null}
                <DataTable
                  columns={[
                    {
                      key: "tool",
                      header: labels.approvalToolColumnHeader,
                      cell: (row) => <code className="text-xs">{row.tool}</code>,
                    },
                    {
                      key: "decision",
                      header: labels.approvalDecisionColumnHeader,
                      cell: (row) =>
                        row.decision ? (
                          <Badge variant={row.decision === "approved" ? "success" : "muted"}>
                            {row.decision === "approved"
                              ? labels.approveToolLabel
                              : labels.rejectToolLabel}
                          </Badge>
                        ) : (
                          <Badge variant="outline">{labels.toolDecisionPendingLabel}</Badge>
                        ),
                    },
                    {
                      key: "actions",
                      header: "",
                      cell: (row) => (
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            disabled={catalog.pending}
                            onClick={() => {
                              void submit({
                                action: "recordAgentToolApproval",
                                params: {
                                  taskId: task.id,
                                  tool: row.tool,
                                  decision: "approved",
                                },
                                successMessage: labels.toolApprovedMessage,
                              });
                            }}
                          >
                            {labels.approveToolLabel}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={catalog.pending}
                            onClick={() => {
                              void submit({
                                action: "recordAgentToolApproval",
                                params: {
                                  taskId: task.id,
                                  tool: row.tool,
                                  decision: "rejected",
                                },
                                successMessage: labels.toolRejectedMessage,
                              });
                            }}
                          >
                            {labels.rejectToolLabel}
                          </Button>
                        </div>
                      ),
                    },
                  ]}
                  rows={rows}
                  rowKey={(row) => row.tool}
                  emptyMessage={labels.emptyApprovalsLabel}
                />
                {approvalDecisionNextCursors[task.id] ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void execute({
                        action: "loadMoreAgentTaskApprovals",
                        params: { taskId: task.id },
                      });
                    }}
                  >
                    {labels.loadMoreApprovalsLabel}
                  </Button>
                ) : null}
                <p className="text-xs text-muted-foreground">{labels.runResumesLabel}</p>
              </div>
            );
          })}
          {approvalQueue.length > 0 || approvalQueueCursors.length > 1 ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={approvalsLoading || approvalQueueCursors.length <= 1}
                onClick={previousApprovalQueuePage}
              >
                {labels.previousLabel}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={approvalsLoading || !approvalQueueNextCursor}
                onClick={nextApprovalQueuePage}
              >
                {labels.nextLabel}
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * The page opens because the projection included it; the write scope only narrows the review controls
 * (ADMIN-ACCESS §5.1). A failed session read used to print a role message for this panel.
 */
export function AgentDraftsAdmin(props: ComponentCtx<AgentDraftsAdminLabels>) {
  const write = useAdminComponentState("AgentDraftsAdmin");
  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <AgentDraftsAdminBody {...props} />
    </AdminWriteScope>
  );
}
