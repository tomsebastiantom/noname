import type { useActions } from "@json-render/react";
import { APPROVAL_GUARDED_TOOLS } from "@noname/contracts";
import { useCallback, useEffect, useState } from "react";
import type { AgentTask, OrchestrateOutput } from "../../../auth/agents";
import { fetchToolApprovals, recordToolApproval, type ToolApproval } from "../../../auth/agents";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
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
  // The decisions recorded for this run; fetched on open and after each decision, because the run's toolset depends on them (SRV-EX-08).
  const [approvals, setApprovals] = useState<ToolApproval[]>([]);
  const [deciding, setDeciding] = useState<string | null>(null);
  const taskId = selectedTaskDetail.id;

  const reload = useCallback(async () => {
    try {
      setApprovals(await fetchToolApprovals(taskId));
    } catch {
      // A run with no decisions answers with an empty list; a real failure leaves the surface empty rather than blocking the panel.
      setApprovals([]);
    }
  }, [taskId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const decide = async (tool: string, decision: "approved" | "rejected") => {
    setDeciding(tool);
    try {
      await recordToolApproval(taskId, { tool, decision });
      await reload();
    } finally {
      setDeciding(null);
    }
  };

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
        Close
      </Button>
    </div>
  );
}
