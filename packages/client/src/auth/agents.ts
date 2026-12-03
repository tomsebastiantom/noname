import { agentRouteTable, tenantSettingsRouteTable } from "@noname/contracts";
import { apiFetchData, apiFetchDataParsed, apiFetchVoid } from "../lib/api";

export interface RegisteredAgent {
  id: string;
  orgId: string;
  slug: string;
  label: string;
  ownerUserId: string;
  allowedTools: string[];
  createdAt: string;
}

export type AgentTaskStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "approved"
  | "rejected";

export type AgentTaskType =
  | "generate_layout"
  | "generate_content"
  | "generate_machine"
  | "analyze_analytics"
  | "orchestrate";

export interface AgentStepRecord {
  index: number;
  tool: string;
  status: "ok" | "denied" | "error";
  startedAt: string;
  durationMs: number;
  inputSummary?: string;
  outputSummary?: string;
  documentIds?: string[];
}

export interface AgentArtifact {
  kind: "layout" | "content" | "insight" | "machine";
  documentId?: string;
  label: string;
  revertSpec?: Record<string, unknown>;
  liveEditorPatch?: boolean;
}

export interface OrchestrateOutput {
  summary: string;
  steps: AgentStepRecord[];
  artifacts: AgentArtifact[];
  stoppedReason: "completed" | "max_steps" | "error" | "denied";
}

export interface TaskAuditRecord {
  actorType: string;
  actorId: string;
  onBehalfOf: string | null;
  at: string;
}

export interface AgentTask {
  id: string;
  orgId: string;
  type: AgentTaskType;
  status: AgentTaskStatus;
  prompt: string;
  input: Record<string, unknown>;
  output: Record<string, unknown> | null;
  error: string | null;
  model: string | null;
  tokens: number | null;
  /** How the spend policy judged this run (SRV-EX-09); null before it ran. */
  usageBudgetState?: "ok" | "warned" | "blocked" | "stopped" | null;
  registeredAgentId: string | null;
  createdBy: TaskAuditRecord | null;
  approvedBy: TaskAuditRecord | null;
  rejectedBy: TaskAuditRecord | null;
  createdAt: string;
  updatedAt: string;
}

export interface MintedAgentToken {
  token: string;
  expiresAt: string;
  permissions: string[];
}

export async function fetchRegisteredAgents(): Promise<RegisteredAgent[]> {
  return apiFetchData<RegisteredAgent[]>("/api/agents/registry");
}

export async function registerAgent(input: {
  slug: string;
  label?: string;
}): Promise<RegisteredAgent> {
  return apiFetchData<RegisteredAgent>("/api/agents/registry", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function deleteRegisteredAgent(agentId: string): Promise<void> {
  await apiFetchVoid(`/api/agents/registry/${encodeURIComponent(agentId)}`, {
    method: "DELETE",
  });
}

export async function mintAgentToken(agentId: string): Promise<MintedAgentToken> {
  return apiFetchData<MintedAgentToken>(
    `/api/agents/registry/${encodeURIComponent(agentId)}/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    },
  );
}

export async function grantAgentCollectionEditor(
  agentId: string,
  collectionSlug: string,
): Promise<void> {
  await apiFetchVoid(
    `/api/agents/registry/${encodeURIComponent(agentId)}/collections/${encodeURIComponent(collectionSlug)}/editors`,
    { method: "PUT" },
  );
}

export async function fetchAgentTasks(status?: AgentTaskStatus): Promise<AgentTask[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : "";
  return apiFetchData<AgentTask[]>(`/api/agents/tasks${query}`);
}

export async function fetchAgentTasksForLayout(
  layoutDocumentId: string,
  limit = 50,
): Promise<AgentTask[]> {
  const params = new URLSearchParams({
    type: "orchestrate",
    layoutDocumentId,
    limit: String(limit),
  });
  return apiFetchData<AgentTask[]>(`/api/agents/tasks?${params.toString()}`);
}

export async function fetchAgentTaskById(taskId: string): Promise<AgentTask> {
  return apiFetchData<AgentTask>(`/api/agents/tasks/${encodeURIComponent(taskId)}`);
}

export async function createAgentTask(input: {
  type: AgentTaskType;
  prompt: string;
  registeredAgentId: string;
  input?: Record<string, unknown>;
}): Promise<AgentTask> {
  return apiFetchData<AgentTask>("/api/agents/tasks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function approveAgentTask(taskId: string): Promise<AgentTask> {
  return apiFetchData<AgentTask>(`/api/agents/tasks/${encodeURIComponent(taskId)}/approve`, {
    method: "PUT",
  });
}

export type RevertedLayoutSpec = {
  layoutDocumentId: string;
  spec: Record<string, unknown>;
  label: string;
};

export type RejectAgentTaskResult = AgentTask & {
  revertedLayouts?: RevertedLayoutSpec[];
};

export async function rejectAgentTask(taskId: string): Promise<RejectAgentTaskResult> {
  return apiFetchData<RejectAgentTaskResult>(
    `/api/agents/tasks/${encodeURIComponent(taskId)}/reject`,
    {
      method: "PUT",
    },
  );
}

export function parseOrchestrateOutput(
  output: Record<string, unknown> | null,
): OrchestrateOutput | null {
  if (!output || typeof output !== "object") return null;
  const summary = typeof output.summary === "string" ? output.summary : "";
  const steps = Array.isArray(output.steps) ? (output.steps as AgentStepRecord[]) : [];
  const artifacts = Array.isArray(output.artifacts) ? (output.artifacts as AgentArtifact[]) : [];
  const stoppedReason =
    output.stoppedReason === "max_steps" ||
    output.stoppedReason === "error" ||
    output.stoppedReason === "denied"
      ? output.stoppedReason
      : "completed";
  if (!summary && steps.length === 0 && artifacts.length === 0) return null;
  return { summary, steps, artifacts, stoppedReason };
}

export type ToolApproval = {
  id: string;
  taskId: string;
  tool: string;
  decision: "approved" | "rejected";
  reason: string | null;
  actorId: string;
  createdAt: Date;
};

/** A tool's decisions for one run (SRV-EX-08). */
export async function fetchToolApprovals(taskId: string): Promise<ToolApproval[]> {
  const payload: { approvals: ToolApproval[] } = await apiFetchDataParsed(
    agentRouteTable.toolApprovals.path.replace(":id", encodeURIComponent(taskId)),
    agentRouteTable.toolApprovals.response,
  );
  return payload.approvals;
}

/** Record a person's decision about one tool on one run. */
export async function recordToolApproval(
  taskId: string,
  input: { tool: string; decision: "approved" | "rejected"; reason?: string },
): Promise<ToolApproval> {
  return apiFetchDataParsed(
    agentRouteTable.recordToolApproval.path.replace(":id", encodeURIComponent(taskId)),
    agentRouteTable.recordToolApproval.response,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

export type AgentBudgetStatus = {
  spend: number;
  periodStart: Date;
  state: "ok" | "warned" | "blocked" | "stopped";
  policy: {
    runCeiling: number;
    monthlyBudget: number;
    warnAtPercent: number;
    inflightOnExhaustion: "stop" | "finish";
  };
};

/** The org's spend situation for this period, from the same rule the guard uses (SRV-EX-09). */
export async function loadAgentBudget(): Promise<AgentBudgetStatus> {
  return apiFetchDataParsed(agentRouteTable.budget.path, agentRouteTable.budget.response, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  }) as Promise<AgentBudgetStatus>;
}

/** Save the tenant's policy; the settings endpoint merges, so sending only what changed is enough. */
export async function saveAgentBudget(policy: Partial<AgentBudgetStatus["policy"]>): Promise<void> {
  await apiFetchVoid(tenantSettingsRouteTable.updateTenantSettings.path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agentBudget: policy }),
  });
}
