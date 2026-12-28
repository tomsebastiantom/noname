import { type AgentRunReviewDraftDto, agentActorLabel } from "@noname/contracts";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../../components/ui/card";
import { DataTable } from "../shared/DataTable";
import { draftChangeCounts, draftDiffRows, draftDriftState } from "./agent-draft-model";
import type { AgentDraftReviewLabels } from "./agent-draft-review-labels";
import {
  applyAuthorityLine,
  applyableDrafts,
  draftKindLabel,
  draftStatusLabel,
  isDraftActionable,
} from "./agent-workspace-model";

export type AgentDraftReviewActions = {
  onApprove: (draft: AgentRunReviewDraftDto) => void;
  onApproveAndApply: (draft: AgentRunReviewDraftDto) => void;
  onApply: (draft: AgentRunReviewDraftDto) => void;
  onReject: (draft: AgentRunReviewDraftDto) => void;
  onApplyAll: (drafts: AgentRunReviewDraftDto[]) => void;
  pending: boolean;
};

type AgentDraftReviewProps = {
  labels: AgentDraftReviewLabels;
  drafts: readonly AgentRunReviewDraftDto[];
  actions: AgentDraftReviewActions;
  /** The queue opens the diff with the selected preview; the run workspace keeps it collapsed. */
  defaultDiffOpen?: boolean;
};

function applyDisabledReason(
  draft: AgentRunReviewDraftDto,
  labels: AgentDraftReviewLabels,
): string {
  if (draft.applyPermission) {
    return labels.applyDisabledNeedsTemplate.replace("{permission}", draft.applyPermission);
  }
  return labels.applyDisabledNotWiredLabel;
}

function changeVariant(change: "added" | "removed" | "changed"): "success" | "muted" | "outline" {
  if (change === "added") return "success";
  if (change === "removed") return "muted";
  return "outline";
}

/**
 * One grouped, per-run draft review card (RFC §9.3).
 *
 * Every action and every disabled state comes from the server's per-draft projection (`canApprove`, `canApply`,
 * `applyPermission`, `validated`, diff). The bulk action sends only the drafts the viewer may apply, so a partial
 * permission set can never cause the server to refuse the whole batch. No raw tool name is used as a label.
 */
export function AgentDraftReview({
  labels,
  drafts,
  actions,
  defaultDiffOpen = false,
}: AgentDraftReviewProps) {
  if (drafts.length === 0) {
    return <p className="text-sm text-muted-foreground">{labels.draftsEmptyLabel}</p>;
  }
  const authority = applyAuthorityLine(drafts, labels);
  const applyable = applyableDrafts(drafts);
  const actionable = drafts.filter(isDraftActionable);

  return (
    <div className="space-y-4">
      {authority ? <p className="text-sm font-medium">{authority}</p> : null}

      {actionable.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={actions.pending || applyable.length === 0}
            onClick={() => actions.onApplyAll(applyable)}
          >
            {applyable.length > 0
              ? labels.bulkApplyCountTemplate.replace("{count}", String(applyable.length))
              : labels.bulkApplyLabel}
          </Button>
          {applyable.length === 0 ? (
            <span className="text-xs text-muted-foreground">{labels.bulkApplyDisabledLabel}</span>
          ) : null}
        </div>
      ) : null}

      {drafts.map((draft) => {
        const kindLabel = draftKindLabel(draft.kind, labels);
        const statusLabel = draftStatusLabel(draft.status, labels);
        const diffRows = draftDiffRows(draft.diff?.entries);
        const counts = draftChangeCounts(draft.diff?.entries);
        const drift = draftDriftState(draft.diff);
        const actionableDraft = isDraftActionable(draft);
        const applyReason = applyDisabledReason(draft, labels);
        const canApproveOnly = draft.status === "draft" && draft.canApprove;
        const canApplyApproved = draft.status === "approved" && draft.canApply;
        const draftName = `${kindLabel}${draft.title ? ` · ${draft.title}` : ""}`;
        return (
          <Card key={draft.id}>
            <CardHeader className="space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <CardTitle className="text-base">
                    {kindLabel}
                    {draft.title ? ` · ${draft.title}` : ""}
                  </CardTitle>
                  <p className="mt-1 text-sm text-muted-foreground">{draft.summary}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={draft.status === "applied" ? "success" : "secondary"}>
                    {statusLabel}
                  </Badge>
                  <Badge variant={draft.validated ? "success" : "outline"}>
                    {draft.validated ? labels.draftValidatedLabel : labels.draftInvalidLabel}
                  </Badge>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <dl className="grid gap-2 text-sm sm:grid-cols-3">
                {draft.target ? (
                  <div>
                    <dt className="text-xs text-muted-foreground">{labels.draftTargetLabel}</dt>
                    <dd className="break-all">{draft.target}</dd>
                  </div>
                ) : null}
                {draft.locale ? (
                  <div>
                    <dt className="text-xs text-muted-foreground">{labels.draftLocaleLabel}</dt>
                    <dd>{draft.locale}</dd>
                  </div>
                ) : null}
                <div>
                  <dt className="text-xs text-muted-foreground">{labels.draftGeneratedLabel}</dt>
                  <dd>{new Date(draft.createdAt).toLocaleString()}</dd>
                </div>
                {draft.appliedBy ? (
                  <div>
                    <dt className="text-xs text-muted-foreground">{labels.draftAppliedByLabel}</dt>
                    <dd>{agentActorLabel(draft.appliedBy.actor, labels.unknownUserLabel)}</dd>
                  </div>
                ) : null}
                <div>
                  <dt className="text-xs text-muted-foreground">{labels.draftOperationLabel}</dt>
                  <dd>{draft.operation}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{labels.draftValidationLabel}</dt>
                  <dd>{draft.validated ? labels.draftValidatedLabel : labels.draftInvalidLabel}</dd>
                </div>
              </dl>

              {drift === "drifted" ? (
                <Alert variant="destructive">
                  <AlertDescription>{labels.draftDriftedLabel}</AlertDescription>
                </Alert>
              ) : null}

              <details {...(defaultDiffOpen ? { open: true } : {})}>
                <summary className="cursor-pointer text-sm text-muted-foreground">
                  {labels.draftDiffLabel}
                  {draft.diff ? ` (${counts.added} / ${counts.removed} / ${counts.changed})` : ""}
                </summary>
                {draft.diff ? (
                  <>
                    <DataTable
                      columns={[
                        {
                          key: "path",
                          header: labels.draftDiffPathLabel,
                          cell: (row) => <code className="text-xs">{row.path}</code>,
                        },
                        {
                          key: "change",
                          header: labels.draftDiffChangeLabel,
                          cell: (row) => (
                            <Badge variant={changeVariant(row.change)}>
                              {
                                {
                                  added: labels.draftChangeAddedLabel,
                                  removed: labels.draftChangeRemovedLabel,
                                  changed: labels.draftChangeChangedLabel,
                                }[row.change]
                              }
                            </Badge>
                          ),
                        },
                        {
                          key: "before",
                          header: labels.draftDiffBeforeLabel,
                          cell: (row) => (
                            <code className="block max-w-xs break-words text-xs">{row.before}</code>
                          ),
                        },
                        {
                          key: "after",
                          header: labels.draftDiffAfterLabel,
                          cell: (row) => (
                            <code className="block max-w-xs break-words text-xs">{row.after}</code>
                          ),
                        },
                      ]}
                      rows={diffRows}
                      rowKey={(row) => `${row.change}:${row.path}`}
                      emptyMessage={labels.draftNoDiffLabel}
                    />
                    {draft.diff.truncated ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {labels.draftDiffTruncatedLabel}
                      </p>
                    ) : null}
                  </>
                ) : (
                  <p className="mt-2 text-sm text-muted-foreground">{labels.draftNoDiffLabel}</p>
                )}
              </details>

              {actionableDraft ? (
                <div className="flex flex-wrap items-center gap-2">
                  {draft.status === "draft" ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        disabled={actions.pending || !draft.canApprove || !draft.canApply}
                        aria-label={labels.approveAndApplyAriaTemplate.replace(
                          "{draft}",
                          draftName,
                        )}
                        onClick={() => actions.onApproveAndApply(draft)}
                      >
                        {labels.approveAndApplyLabel}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={actions.pending || !canApproveOnly}
                        aria-label={labels.approveOnlyAriaTemplate.replace("{draft}", draftName)}
                        onClick={() => actions.onApprove(draft)}
                      >
                        {labels.approveOnlyLabel}
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      disabled={actions.pending || !canApplyApproved}
                      aria-label={labels.applyAriaTemplate.replace("{draft}", draftName)}
                      onClick={() => actions.onApply(draft)}
                    >
                      {labels.applyOnlyLabel}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={actions.pending || !draft.canApprove}
                    aria-label={labels.rejectDraftAriaTemplate.replace("{draft}", draftName)}
                    onClick={() => actions.onReject(draft)}
                  >
                    {labels.rejectDraftLabel}
                  </Button>
                  {draft.status === "draft" && !draft.canApply ? (
                    <span className="text-xs text-muted-foreground">{applyReason}</span>
                  ) : null}
                  {draft.status === "approved" && !draft.canApply ? (
                    <span className="text-xs text-muted-foreground">{applyReason}</span>
                  ) : null}
                  {draft.status === "draft" && !draft.canApprove ? (
                    <span className="text-xs text-muted-foreground">
                      {labels.approveDisabledLabel}
                    </span>
                  ) : null}
                  {!draft.canApprove ? (
                    <span className="text-xs text-muted-foreground">
                      {labels.rejectDisabledLabel}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
