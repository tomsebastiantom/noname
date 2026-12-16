import { type useActions, useStateValue } from "@json-render/react";
import { APPROVAL_GUARDED_TOOLS } from "@noname/contracts";
import { useMemo, useState } from "react";
import type { AgentTask, OrchestrateOutput, ToolApproval } from "../../../auth/agents";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { AgentsAdminLabels } from "./agents-admin-labels";
import { artifactHref, stepStatusLabel } from "./orchestrate-output";

type TaskDetailProps = {
  labels: AgentsAdminLabels;
  selectedTaskDetail: AgentTask;
  orchestrateOutput: OrchestrateOutput | null;
  execute: ReturnType<typeof useActions>["execute"];
};

export function TaskDetail({
  labels,
  selectedTaskDetail,
  orchestrateOutput,
  execute,
}: TaskDetailProps) {
  const taskId = selectedTaskDetail.id;
  // The decisions recorded for this run; loaded on open and after each decision, because the run's toolset depends on them (SRV-EX-08).
  const storedApprovals =
    (useStateValue(ADMIN_STATE.agents.taskApprovals) as ToolApproval[] | undefined) ?? [];
  const approvalsNextCursor = useStateValue(ADMIN_STATE.agents.taskApprovalsNextCursor) as
    | string
    | null
    | undefined;
  const approvalsCursors = (useStateValue(ADMIN_STATE.agents.taskApprovalsCursors) as
    | Array<string | null>
    | undefined) ?? [null];
  const approvalsLoading =
    (useStateValue(ADMIN_STATE.agents.taskApprovalsLoading) as boolean | undefined) ?? false;
  const approvalsError = useStateValue(ADMIN_STATE.agents.taskApprovalsError) as
    | string
    | null
    | undefined;
  const approvals = storedApprovals.filter((approval) => approval.taskId === taskId);
  const [deciding, setDeciding] = useState<string | null>(null);
  const loadParams = useMemo(() => ({ taskId }), [taskId]);
  useMountAction("loadAgentTaskApprovals", loadParams);

  const decide = async (tool: string, decision: "approved" | "rejected") => {
    setDeciding(tool);
    try {
      await execute({
        action: "recordAgentTaskToolApproval",
        params: { taskId, tool, decision },
      });
    } finally {
      setDeciding(null);
    }
  };

  function nextApprovalsPage(): void {
    if (!approvalsNextCursor) return;
    void execute({ action: "nextAgentTaskApprovalsPage" });
  }

  function previousApprovalsPage(): void {
    if (approvalsCursors.length <= 1) return;
    void execute({ action: "previousAgentTaskApprovalsPage" });
  }

  return (
    <div className="space-y-4 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-medium">{selectedTaskDetail.type}</h3>
          <p className="text-sm text-muted-foreground">{selectedTaskDetail.prompt}</p>
        </div>
        <Badge>{selectedTaskDetail.status}</Badge>
      </div>

      {selectedTaskDetail.status === "pending" || selectedTaskDetail.status === "running" ? (
        <p className="text-sm text-muted-foreground">{labels.runningTaskLabel}</p>
      ) : null}

      {selectedTaskDetail.error ? (
        <Alert variant="destructive">
          <AlertDescription>{selectedTaskDetail.error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-2 rounded-md border p-3">
        <h4 className="text-sm font-medium">{labels.approvalsSectionTitle}</h4>
        <p className="text-xs text-muted-foreground">{labels.awaitingApprovalLabel}</p>
        {approvalsError ? (
          <Alert variant="destructive">
            <AlertDescription>{approvalsError}</AlertDescription>
          </Alert>
        ) : null}
        <ul className="space-y-2">
          {APPROVAL_GUARDED_TOOLS.map((tool) => {
            const decision = approvals.find((approval) => approval.tool === tool);
            return (
              <li key={tool} className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <code className="text-xs">{tool}</code>
                  {decision ? (
                    <Badge variant={decision.decision === "approved" ? "success" : "muted"}>
                      {decision.decision === "approved"
                        ? labels.approvedToolLabel
                        : labels.rejectedToolLabel}
                    </Badge>
                  ) : null}
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    disabled={deciding === tool}
                    onClick={() => void decide(tool, "approved")}
                  >
                    {labels.approveToolLabel}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={deciding === tool}
                    onClick={() => void decide(tool, "rejected")}
                  >
                    {labels.rejectToolLabel}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
        {approvals.length > 0 || approvalsCursors.length > 1 ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={approvalsLoading || approvalsCursors.length <= 1}
              onClick={previousApprovalsPage}
            >
              {labels.previousLabel}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={approvalsLoading || !approvalsNextCursor}
              onClick={nextApprovalsPage}
            >
              {labels.nextLabel}
            </Button>
          </div>
        ) : null}
      </div>

      {orchestrateOutput ? (
        <>
          {orchestrateOutput.summary ? (
            <div className="space-y-1">
              <p className="text-sm font-medium">{labels.runSummaryLabel}</p>
              <p className="text-sm text-muted-foreground">{orchestrateOutput.summary}</p>
            </div>
          ) : null}

          {orchestrateOutput.steps.length > 0 ? (
            <div className="space-y-2">
              <p className="text-sm font-medium">{labels.stepsSectionTitle}</p>
              <ol className="space-y-2">
                {orchestrateOutput.steps.map((step) => (
                  <li
                    key={`${step.index}-${step.tool}`}
                    className="rounded-md border px-3 py-2 text-sm"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs">{step.tool}</span>
                      <Badge variant="outline">{stepStatusLabel(step.status, labels)}</Badge>
                      <span className="text-xs text-muted-foreground">{step.durationMs}ms</span>
                    </div>
                    {step.outputSummary ? (
                      <p className="mt-1 text-xs text-muted-foreground">{step.outputSummary}</p>
                    ) : null}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          <div className="space-y-2">
            <p className="text-sm font-medium">{labels.artifactsSectionTitle}</p>
            {orchestrateOutput.artifacts.length === 0 ? (
              <p className="text-sm text-muted-foreground">{labels.noArtifactsMessage}</p>
            ) : (
              <ul className="space-y-1">
                {orchestrateOutput.artifacts.map((artifact) => {
                  const href = artifactHref(artifact);
                  return (
                    <li key={`${artifact.kind}-${artifact.documentId ?? artifact.label}`}>
                      {href ? (
                        <a
                          href={href}
                          className="text-sm text-primary underline-offset-4 hover:underline"
                        >
                          {artifact.kind}: {artifact.label}
                        </a>
                      ) : (
                        <span className="text-sm">
                          {artifact.kind}: {artifact.label}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      ) : null}

      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => void execute({ action: "selectAgentTask", params: { taskId: null } })}
      >
        {labels.closeTaskLabel}
      </Button>
    </div>
  );
}
