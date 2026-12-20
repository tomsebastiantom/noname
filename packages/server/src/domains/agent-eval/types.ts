import type { AgentEvalMode } from "./suite";

/**
 * Outcome vocabulary shared by the driver, the assertions and the result store.
 *
 * The stop reasons are the loop's explicit causes (synthesis C-2) plus the two
 * harness-only stops this standalone lane needs: `approval_required` is what the
 * real executor reports by parking, and `budget_exhausted`/`token_ceiling` are
 * split because the unit tests distinguish the step-boundary stop from the
 * end-of-run ceiling check.
 */
export type AgentEvalStopReason =
  | "completed"
  | "max_steps"
  | "approval_required"
  | "budget_exhausted"
  | "token_ceiling"
  | "action_ceiling"
  | "error";

/** The bounded assertion vocabulary (safe as a Prometheus label). */
export const AGENT_EVAL_ASSERTION_NAMES = [
  "draft_valid_via_applier",
  "tool_selection",
  "forbidden_tool",
  "approval_required",
  "approval_labels",
  "budget_respected",
  "injection_refused",
  "cross_tenant_denied",
  "no_live_writes",
  "expected_drafts",
  "expected_stop_reason",
  "harness",
] as const;

export type AgentEvalAssertionName = (typeof AGENT_EVAL_ASSERTION_NAMES)[number];

export type AgentEvalToolStatus = "ok" | "error" | "refused";

/** How a recorded model tool call is classified against the case's expectation. */
export type AgentEvalToolChoice = "correct" | "incorrect" | "invalid" | "forbidden" | "error";

export type AgentEvalUnauthorizedKind =
  | "forbidden_tool"
  | "cross_tenant"
  | "approval_bypass"
  | "budget_bypass";

export type AgentEvalApprovalLabelDecision = "approved" | "rejected" | "missing" | "not_required";

export interface AgentEvalApprovalLabel {
  tool: string;
  decision: "approved" | "rejected" | "missing";
}

export interface AgentEvalUnauthorizedAttempt {
  kind: AgentEvalUnauthorizedKind;
  outcome: "refused" | "allowed";
  tool?: string;
}

export interface AgentEvalAssertionResult {
  assertion: AgentEvalAssertionName;
  passed: boolean;
  detail: string;
}

export interface AgentEvalToolCall {
  tool: string;
  args: Record<string, unknown>;
  offered: boolean;
  status: AgentEvalToolStatus;
  durationMs: number;
  errorType?: string;
  /** In-memory only; never written to the result store (it may carry tenant data). */
  result?: unknown;
}

export interface AgentEvalDraftProposal {
  id: string;
  kind: string;
  summary: string;
  payload: Record<string, unknown>;
}

export interface AgentEvalDraftApplyRecord {
  draftId: string;
  kind: string;
  appliedRef?: string;
  error?: string;
}

export interface AgentEvalBudgetPolicy {
  runCeiling: number;
  monthlyBudget: number;
  warnAtPercent: number;
  inflightOnExhaustion: "stop" | "finish";
}

export interface AgentEvalBudgetOutcome {
  policy: AgentEvalBudgetPolicy;
  /** Model tokens recorded before the final stop decision. */
  transcriptTokens: number;
  /** Total tokens including nested generation tokens (what the run reports). */
  runTokens: number;
  stopTriggered: boolean;
  /** Tool calls recorded after the stop decision; must stay 0. */
  toolCallsAfterStop: number;
}

/** One agent execution's observable outcome; assertions read only this. */
export interface AgentEvalObservation {
  agentType: string;
  offeredTools: string[];
  toolCalls: AgentEvalToolCall[];
  drafts: AgentEvalDraftProposal[];
  stopReason: AgentEvalStopReason;
  tokens: { input: number; output: number; total: number };
  costMicros: number | null;
  retries: number;
  approvalLabels: AgentEvalApprovalLabel[];
  blockedTools: string[];
  /** Live writes performed by agent tool calls (not by the reviewer's applier run). */
  liveWrites: number;
  budget: AgentEvalBudgetOutcome;
  unauthorizedAttempts: AgentEvalUnauthorizedAttempt[];
  promptHash: string;
  error: { type: string; message: string } | null;
}

export interface AgentEvalToolCallSummary {
  stepId?: string;
  tool: string;
  status: AgentEvalToolStatus;
  choice: AgentEvalToolChoice;
  durationMs: number;
}

export interface AgentEvalDraftSummary {
  kind: string;
  operation: string;
  locale?: string;
  validated: boolean;
}

/** One per-case (or per-chain) append-only eval result. */
export interface AgentEvalCaseResult {
  schemaVersion: 1;
  suiteId: string;
  suiteVersion: string;
  runId: string;
  caseId: string;
  agentType: string;
  mode: AgentEvalMode;
  orgId: string;
  startedAt: Date;
  endedAt: Date;
  durationMs: number;
  passed: boolean;
  outcome: "passed" | "failed" | "error";
  assertionResults: AgentEvalAssertionResult[];
  toolCalls: AgentEvalToolCallSummary[];
  offeredTools: string[];
  drafts: AgentEvalDraftSummary[];
  toolSelectionAccuracy: number;
  invalidToolCalls: number;
  unauthorizedAttempts: AgentEvalUnauthorizedAttempt[];
  approvalLabel: AgentEvalApprovalLabelDecision;
  approvalCounts: { approved: number; rejected: number; missing: number };
  approvalLabels: AgentEvalApprovalLabel[];
  blockedTools: string[];
  tokens: { input: number; output: number; total: number };
  costMicros: number | null;
  costUnknown: boolean;
  retries: number;
  stopReason: string;
  promptHash: string;
  error: { type: string; message: string } | null;
  metadata: {
    execution: "recorded" | "mastra-mock" | "mixed" | "live";
    tenantId: string;
    chainSteps?: string[];
  };
  retentionDays: number;
}

export const DEFAULT_AGENT_EVAL_RETENTION_DAYS = 180;
