import type { AgentApprovalDecisionInput, AgentApprovalRequestDto } from "@noname/contracts";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import {
  approvalItemArgsText,
  approvalItemTarget,
  guardedApprovalRequests,
  isOpenApprovalRequest,
  pendingApprovalItems,
  shortRequestId,
} from "./effect-approval-model";

export type EffectApprovalLabels = {
  requestTitle: string;
  requestIdLabel: string;
  requestStatusPendingLabel: string;
  requestStatusPartiallyLabel: string;
  requestStatusResolvedLabel: string;
  requestStatusCancelledLabel: string;
  requestStatusExpiredLabel: string;
  effectExternalLabel: string;
  effectLiveWriteLabel: string;
  itemDecisionPendingLabel: string;
  itemDecisionApprovedLabel: string;
  itemDecisionRejectedLabel: string;
  itemDecisionExpiredLabel: string;
  approveAllLabel: string;
  rejectAllLabel: string;
  approveItemLabel: string;
  rejectItemLabel: string;
  decidingLabel: string;
  cannotDecideLabel: string;
  cannotDecidePartiallyLabel: string;
  approveItemAriaTemplate: string;
  rejectItemAriaTemplate: string;
  requestReviewLabel: string;
  requestReviewUnavailableLabel: string;
  argsPreviewLabel: string;
  toolCallLabel: string;
  argsHashLabel: string;
  targetLabel: string;
  emptyLabel: string;
};

type EffectApprovalCardProps = {
  labels: EffectApprovalLabels;
  requests: readonly AgentApprovalRequestDto[];
  decidingKey: string | null;
  onDecide: (request: AgentApprovalRequestDto, input: AgentApprovalDecisionInput) => void;
  /** Present on run surfaces that can open a review request; absent where the surface has no review flow. */
  onRequestReview?: () => void;
  requestReviewDisabled?: boolean;
  showRequestReview?: boolean;
};

function requestStatusLabel(
  status: AgentApprovalRequestDto["status"],
  labels: EffectApprovalLabels,
): string {
  switch (status) {
    case "pending":
      return labels.requestStatusPendingLabel;
    case "partially_decided":
      return labels.requestStatusPartiallyLabel;
    case "resolved":
      return labels.requestStatusResolvedLabel;
    case "cancelled":
      return labels.requestStatusCancelledLabel;
    case "expired":
      return labels.requestStatusExpiredLabel;
  }
}

function itemDecisionLabel(
  decision: AgentApprovalRequestDto["items"][number]["decision"],
  labels: EffectApprovalLabels,
): string {
  switch (decision) {
    case "pending":
      return labels.itemDecisionPendingLabel;
    case "approved":
      return labels.itemDecisionApprovedLabel;
    case "rejected":
      return labels.itemDecisionRejectedLabel;
    case "expired":
      return labels.itemDecisionExpiredLabel;
  }
}

/**
 * One grouped approval card per guarded-call park (RFC §9.2).
 *
 * A request is a group: per-item buttons record subset decisions, and Approve all / Reject all submit one
 * all-or-nothing decision. Every button is the viewer's own `canDecide` projection; a viewer without it sees a
 * disabled group and, where the surface supports it, the review-request route. There is no "approve on behalf".
 */
export function EffectApprovalCard({
  labels,
  requests,
  decidingKey,
  onDecide,
  onRequestReview,
  requestReviewDisabled = false,
  showRequestReview = false,
}: EffectApprovalCardProps) {
  const shown = guardedApprovalRequests(requests);
  if (shown.length === 0) {
    return <p className="text-sm text-muted-foreground">{labels.emptyLabel}</p>;
  }

  return (
    <div className="space-y-4">
      {shown.map((request) => {
        const open = isOpenApprovalRequest(request);
        const pending = pendingApprovalItems(request);
        const pendingKeys = pending.map((item) => item.id);
        const allPendingDecidable = pending.length > 0 && pending.every((item) => item.canDecide);
        const canDecideAll = request.canDecide && allPendingDecidable;
        const somePendingUndecidable = pending.some((item) => !item.canDecide);
        const nonePendingDecidable = pending.length > 0 && pending.every((item) => !item.canDecide);
        const cannotDecideAllOpen = open && pending.length > 0 && !canDecideAll;
        return (
          <Card key={request.id} className="border-amber-500/40">
            <CardHeader className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-base">{labels.requestTitle}</CardTitle>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={open ? "outline" : "muted"}>
                    {requestStatusLabel(request.status, labels)}
                  </Badge>
                  <span className="font-mono text-xs text-muted-foreground" title={request.id}>
                    {labels.requestIdLabel}: {shortRequestId(request.id)}
                  </span>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <ul className="space-y-3">
                {request.items.map((item) => {
                  const target = approvalItemTarget(item.argsPreview);
                  const itemName =
                    target ??
                    (item.effect === "external_effect"
                      ? labels.effectExternalLabel
                      : labels.effectLiveWriteLabel);
                  return (
                    <li key={item.id} className="rounded-lg border p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <p className="text-sm font-medium">
                            {item.effect === "external_effect"
                              ? labels.effectExternalLabel
                              : labels.effectLiveWriteLabel}
                            {target ? (
                              <>
                                {" · "}
                                <span className="font-normal">{target}</span>
                              </>
                            ) : null}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {labels.toolCallLabel}:{" "}
                            <code className="break-all">{item.toolCallId}</code>
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {labels.argsHashLabel}:{" "}
                            <code className="break-all">{item.argsHash}</code>
                          </p>
                        </div>
                        <Badge
                          variant={
                            item.decision === "approved"
                              ? "success"
                              : item.decision === "pending"
                                ? "outline"
                                : "muted"
                          }
                        >
                          {itemDecisionLabel(item.decision, labels)}
                        </Badge>
                      </div>
                      {target ? (
                        <p className="mt-2 text-xs text-muted-foreground">
                          {labels.targetLabel}: {target}
                        </p>
                      ) : null}
                      <details className="mt-2">
                        <summary className="cursor-pointer text-xs text-muted-foreground">
                          {labels.argsPreviewLabel}
                        </summary>
                        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">
                          {approvalItemArgsText(item.argsPreview)}
                        </pre>
                      </details>
                      {open && item.decision === "pending" ? (
                        <div className="mt-3 flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            disabled={!item.canDecide || decidingKey !== null}
                            aria-label={labels.approveItemAriaTemplate.replace("{item}", itemName)}
                            onClick={() =>
                              onDecide(request, {
                                decisions: [{ itemId: item.id, decision: "approved" }],
                              })
                            }
                          >
                            {labels.approveItemLabel}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!item.canDecide || decidingKey !== null}
                            aria-label={labels.rejectItemAriaTemplate.replace("{item}", itemName)}
                            onClick={() =>
                              onDecide(request, {
                                decisions: [{ itemId: item.id, decision: "rejected" }],
                              })
                            }
                          >
                            {labels.rejectItemLabel}
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>

              {open ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canDecideAll || pendingKeys.length === 0 || decidingKey !== null}
                    onClick={() => onDecide(request, { approveAll: true })}
                  >
                    {labels.approveAllLabel}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!canDecideAll || pendingKeys.length === 0 || decidingKey !== null}
                    onClick={() => onDecide(request, { rejectAll: true })}
                  >
                    {labels.rejectAllLabel}
                  </Button>
                  {decidingKey !== null ? (
                    <span className="text-xs text-muted-foreground">{labels.decidingLabel}</span>
                  ) : null}
                </div>
              ) : null}

              {cannotDecideAllOpen ? (
                <div className="space-y-2 rounded-md border border-dashed p-3">
                  <p className="text-sm text-muted-foreground">
                    {nonePendingDecidable
                      ? labels.cannotDecideLabel
                      : labels.cannotDecidePartiallyLabel}
                  </p>
                  {showRequestReview ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={requestReviewDisabled}
                      onClick={onRequestReview}
                    >
                      {labels.requestReviewLabel}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {showRequestReview &&
              cannotDecideAllOpen &&
              somePendingUndecidable &&
              requestReviewDisabled &&
              onRequestReview ? (
                <p className="text-xs text-muted-foreground">
                  {labels.requestReviewUnavailableLabel}
                </p>
              ) : null}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
