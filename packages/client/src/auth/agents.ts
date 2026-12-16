import {
  type AgentDraftKind,
  type AgentDraftStatus,
  type AgentPolicies,
  type AgentPolicy,
  type AgentTaskDto,
  agentDraftDtoSchema,
  agentDraftPageSchema,
  agentRouteTable,
  agentTaskDtoSchema,
  agentTaskPageSchema,
  agentTaskRejectionDtoSchema,
  type CursorPage,
  mintedAgentTokenDtoSchema,
  type RegisteredAgentDto,
  registeredAgentDtoSchema,
  tenantSettingsRouteTable,
} from "@noname/contracts";
import type { z } from "zod";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";
import { buildPageUrl } from "../lib/pagination";

export type RegisteredAgent = RegisteredAgentDto;

export type AgentTaskStatus = AgentTaskDto["status"];

export type AgentTaskType = AgentTaskDto["type"];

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
  kind: "layout" | "content" | "insight" | "aggregate_type";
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

export type AgentTask = AgentTaskDto;

/** Epoch seconds on the wire; the interface that said `string` here was wrong (CON-01). */
export type MintedAgentToken = { token: string; expiresAt: number; permissions: string[] };

export async function fetchRegisteredAgents(
  limit?: number,
  cursor?: string | null,
  filters: { mine?: boolean } = {},
  options: { signal?: AbortSignal } = {},
): Promise<CursorPage<RegisteredAgent>> {
  const url = buildPageUrl(
    agentRouteTable.registry.path,
    { limit, cursor },
    { mine: filters.mine ? "true" : undefined },
  );
  return apiFetchDataParsed(
    url,
    agentRouteTable.registry.response,
    options.signal ? { signal: options.signal } : {},
  );
}

export async function registerAgent(input: {
  slug: string;
  label?: string;
}): Promise<RegisteredAgent> {
  return apiFetchDataParsed(agentRouteTable.register.path, registeredAgentDtoSchema, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function deleteRegisteredAgent(agentId: string): Promise<void> {
  await apiFetchVoid(agentRouteTable.deleteAgent.path.replace(":id", encodeURIComponent(agentId)), {
    method: "DELETE",
  });
}

export async function mintAgentToken(agentId: string): Promise<MintedAgentToken> {
  return apiFetchDataParsed(
    agentRouteTable.mintToken.path.replace(":id", encodeURIComponent(agentId)),
    mintedAgentTokenDtoSchema,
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
    agentRouteTable.grantCollectionEditor.path
      .replace(":id", encodeURIComponent(agentId))
      .replace(":collection", encodeURIComponent(collectionSlug)),
    { method: "PUT" },
  );
}

export async function fetchAgentTasks(
  status?: AgentTaskStatus,
  limit?: number,
  cursor?: string | null,
  options: { signal?: AbortSignal } = {},
): Promise<CursorPage<AgentTask>> {
  const url = buildPageUrl(agentRouteTable.tasks.path, { limit, cursor }, { status });
  return apiFetchDataParsed(
    url,
    agentTaskPageSchema,
    options.signal ? { signal: options.signal } : {},
  );
}

export async function fetchAgentTasksForLayout(
  layoutDocumentId: string,
  limit = 50,
): Promise<CursorPage<AgentTask>> {
  const url = buildPageUrl(
    agentRouteTable.tasks.path,
    { limit },
    { type: "orchestrate", layoutDocumentId },
  );
  return apiFetchDataParsed(url, agentTaskPageSchema);
}

export async function fetchAgentTaskById(taskId: string): Promise<AgentTask> {
  return apiFetchDataParsed(
    agentRouteTable.task.path.replace(":id", encodeURIComponent(taskId)),
    agentTaskDtoSchema,
  );
}

export async function createAgentTask(input: {
  type: AgentTaskType;
  prompt: string;
  registeredAgentId: string;
  input?: Record<string, unknown>;
}): Promise<AgentTask> {
  return apiFetchDataParsed(agentRouteTable.createTask.path, agentTaskDtoSchema, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function approveAgentTask(taskId: string): Promise<AgentTask> {
  return apiFetchDataParsed(
    agentRouteTable.approveTask.path.replace(":id", encodeURIComponent(taskId)),
    agentTaskDtoSchema,
    { method: "PUT" },
  );
}

export type RevertedLayoutSpec = {
  layoutDocumentId: string;
  spec: Record<string, unknown>;
  label: string;
};

export type RejectAgentTaskResult = AgentTask & {
  revertedLayouts: RevertedLayoutSpec[];
};

export async function rejectAgentTask(taskId: string): Promise<RejectAgentTaskResult> {
  return apiFetchDataParsed(
    agentRouteTable.rejectTask.path.replace(":id", encodeURIComponent(taskId)),
    agentTaskRejectionDtoSchema,
    { method: "PUT" },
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

/** One cursor page of a tool's decisions for one run (SRV-EX-08), newest first. */
export async function fetchToolApprovals(
  taskId: string,
  limit?: number,
  cursor?: string | null,
  options: { signal?: AbortSignal } = {},
): Promise<CursorPage<ToolApproval>> {
  const url = buildPageUrl(
    agentRouteTable.toolApprovals.path.replace(":id", encodeURIComponent(taskId)),
    { limit, cursor },
  );
  return apiFetchDataParsed(
    url,
    agentRouteTable.toolApprovals.response,
    options.signal ? { signal: options.signal } : {},
  );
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

/**
 * The org's spend situation for this period, from the same rule the guard uses (SRV-EX-09), plus the effective policy
 * per catalogue type (F4 §5.4). Derived from the contract so a new field (`agentPolicies`, F4/L36) arrives without a
 * second hand-written shape that can drop it.
 */
export type AgentBudgetStatus = z.infer<typeof agentRouteTable.budget.response>;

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

/**
 * The review surface's draft vocabulary (F1), derived from the contract for the same reason as the budget status.
 *
 * `diff` is present on the detail route only (`GET /drafts/:id`): the list route does not read live state, so a list
 * row has no diff and the panel fetches the detail before it shows one.
 */
export type AgentDraft = z.infer<typeof agentDraftDtoSchema>;
export type AgentDraftDiff = NonNullable<AgentDraft["diff"]>;
export type AgentDraftDiffEntry = AgentDraftDiff["entries"][number];

/** A kill switch's current state (F2): tenant-wide when `agentId` is null, otherwise per registered agent. */
export type AgentKillSwitch = z.infer<typeof agentRouteTable.setKillSwitch.response>;

export type AgentDraftFilters = {
  status?: AgentDraftStatus;
  kind?: AgentDraftKind;
  limit?: number;
  cursor?: string | null;
  signal?: AbortSignal;
};

/** Pending proposals, newest first. The server scopes a non-admin reviewer to the agents they own. */
export async function fetchAgentDrafts(
  filters: AgentDraftFilters = {},
): Promise<CursorPage<AgentDraft>> {
  const url = buildPageUrl(
    agentRouteTable.drafts.path,
    { limit: filters.limit, cursor: filters.cursor },
    { status: filters.status, kind: filters.kind },
  );
  return apiFetchDataParsed(
    url,
    agentDraftPageSchema,
    filters.signal ? { signal: filters.signal } : {},
  );
}

/** One draft **with** its structural diff against live state, which is what a reviewer acts on. */
export async function fetchAgentDraft(draftId: string): Promise<AgentDraft> {
  return apiFetchDataParsed(
    agentRouteTable.draft.path.replace(":id", encodeURIComponent(draftId)),
    agentDraftDtoSchema,
  );
}

export async function approveAgentDraft(draftId: string): Promise<AgentDraft> {
  return apiFetchDataParsed(
    agentRouteTable.approveDraft.path.replace(":id", encodeURIComponent(draftId)),
    agentRouteTable.approveDraft.response,
    { method: "POST" },
  );
}

export async function applyAgentDraft(draftId: string): Promise<AgentDraft> {
  // No `force`: a drifted draft is refused by the server (409), and the panel shows the drift instead of overriding it.
  return apiFetchDataParsed(
    agentRouteTable.applyDraft.path.replace(":id", encodeURIComponent(draftId)),
    agentRouteTable.applyDraft.response,
    { method: "POST" },
  );
}

export async function rejectAgentDraft(draftId: string, reason?: string): Promise<AgentDraft> {
  return apiFetchDataParsed(
    agentRouteTable.rejectDraft.path.replace(":id", encodeURIComponent(draftId)),
    agentRouteTable.rejectDraft.response,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reason ? { reason } : {}),
    },
  );
}

/** The tenant and per-agent stops (F2). Requires `agent:manage`; callers treat a 403 as "not readable". */
export async function fetchAgentKillSwitches(
  limit?: number,
  cursor?: string | null,
  options: { signal?: AbortSignal } = {},
): Promise<CursorPage<AgentKillSwitch>> {
  const url = buildPageUrl(agentRouteTable.killSwitches.path, { limit, cursor });
  return apiFetchDataParsed(
    url,
    agentRouteTable.killSwitches.response,
    options.signal ? { signal: options.signal } : {},
  );
}

export async function setAgentKillSwitch(input: {
  scope: AgentKillSwitch["scope"];
  agentId?: string;
  enabled: boolean;
  reason?: string;
}): Promise<AgentKillSwitch> {
  return apiFetchDataParsed(
    agentRouteTable.setKillSwitch.path,
    agentRouteTable.setKillSwitch.response,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

/** The tenant's **stored** per-agent overrides (`tenant_settings.agentPolicies`), not the resolved map. */
export async function fetchAgentPolicies(): Promise<AgentPolicies> {
  const settings = await apiFetchDataParsed(
    tenantSettingsRouteTable.tenantSettings.path,
    tenantSettingsRouteTable.tenantSettings.response,
  );
  return settings.agentPolicies ?? {};
}

/**
 * Save per-agent overrides through the existing settings route (F4 D5) — no agent-specific endpoint.
 *
 * The route merges two levels (agent type, then field), and a `null` entry clears that type so it falls back to the
 * org policy. Sending only the type being edited is the documented shape: the merge keeps every other type.
 */
export async function saveAgentPolicies(
  policies: Record<string, AgentPolicy | null>,
): Promise<AgentPolicies> {
  const settings = await apiFetchDataParsed(
    tenantSettingsRouteTable.updateTenantSettings.path,
    tenantSettingsRouteTable.updateTenantSettings.response,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentPolicies: policies }),
    },
  );
  return settings.agentPolicies ?? {};
}
