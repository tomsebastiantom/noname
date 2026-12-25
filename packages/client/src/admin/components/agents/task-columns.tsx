import {
  agentActorLabel,
  mapAgentTaskStatus,
  type RunStatus,
  unresolvedAgentActor,
} from "@noname/contracts";
import type { AgentTask } from "../../../auth/agents";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { navigateApp } from "../../../platform/app-navigation";
import type { DataTableColumn } from "../shared/DataTable";
import type { AgentsAdminLabels } from "./agents-admin-labels";

/** A run's outcome decides how loudly it should read. `failed` is not a quiet grey badge. */
function badgeVariantForRunStatus(
  status: RunStatus,
): "default" | "secondary" | "muted" | "success" | "outline" {
  if (status === "failed") return "muted";
  if (status === "running") return "default";
  if (status === "succeeded") return "success";
  return "outline";
}

export function formatReviewer(task: AgentTask): string | null {
  const record = task.approvedBy ?? task.rejectedBy;
  if (!record) return null;
  const when = new Date(record.at).toLocaleString();
  const label = agentActorLabel(record.actor ?? unresolvedAgentActor(record.actorId));
  return `${label} · ${when}`;
}

/**
 * Run history for the Agent settings inventory surface.
 *
 * Opening a run goes to the dedicated workspace (`/admin/agents/runs/:runId`), where effect approvals and the
 * grouped draft review live. There is no task-level or per-tool approval button here: the draft review is the
 * human consent, and the old proposal-approval UI is gone.
 */
export function taskColumns(labels: AgentsAdminLabels): DataTableColumn<AgentTask>[] {
  return [
    { key: "type", header: labels.typeColumnHeader, cell: (row) => row.type },
    {
      key: "status",
      header: labels.statusColumnHeader,
      cell: (row) => {
        const status: RunStatus = mapAgentTaskStatus(row.status);
        return (
          <span className="inline-flex items-center gap-2">
            <Badge variant={badgeVariantForRunStatus(status)} title={row.status}>
              {status}
            </Badge>
            {row.usageBudgetState && row.usageBudgetState !== "ok" ? (
              <Badge variant={row.usageBudgetState === "stopped" ? "muted" : "outline"}>
                {row.usageBudgetState}
              </Badge>
            ) : null}
          </span>
        );
      },
    },
    {
      key: "prompt",
      header: labels.promptColumnHeader,
      cell: (row) => <span className="line-clamp-2 max-w-md text-sm">{row.prompt}</span>,
    },
    {
      key: "reviewedBy",
      header: labels.reviewedByColumnHeader,
      cell: (row) => {
        const reviewer = formatReviewer(row);
        return reviewer ? <span className="text-xs text-muted-foreground">{reviewer}</span> : "—";
      },
    },
    {
      key: "actions",
      header: "",
      cell: (row) => (
        <Button asChild type="button" size="sm" variant="outline">
          <a
            href={`/admin/agents/runs/${encodeURIComponent(row.id)}`}
            onClick={(event) => {
              event.preventDefault();
              navigateApp(`/admin/agents/runs/${encodeURIComponent(row.id)}`);
            }}
          >
            {labels.viewTaskLabel}
          </a>
        </Button>
      ),
    },
  ];
}
