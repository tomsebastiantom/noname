/**
 * Shared run-tree vocabulary.
 *
 * The run registry is deliberately separate from the runtime tables (`workflow_runs`, `agent_tasks`):
 * those keep owning their state and their public ids, while `run_refs` owns the cross-type tree,
 * the delegating actor and the snapshotted capability ceiling.
 */
export const RUN_KINDS = ["workflow", "agent", "external_call"] as const;
export type RunKind = (typeof RUN_KINDS)[number];

export const RUN_CHANNELS = ["internal", "mcp", "http"] as const;
export type RunChannel = (typeof RUN_CHANNELS)[number];

export const ACTOR_AGENT_KINDS = ["internal", "external"] as const;
export type ActorAgentKind = (typeof ACTOR_AGENT_KINDS)[number];

export const BUDGET_LEDGER_KINDS = ["reserve", "consume", "release", "adjust"] as const;
export type BudgetLedgerKind = (typeof BUDGET_LEDGER_KINDS)[number];

export const BUDGET_RESERVATION_STATUSES = ["held", "consumed", "released"] as const;
export type BudgetReservationStatus = (typeof BUDGET_RESERVATION_STATUSES)[number];

/**
 * Who a run acts for. A child run inherits the user and grant of its parent; its own agent fields
 * identify the agent doing the child work. `channel` is the surface the run is executing on (for
 * example an external MCP call is `mcp`, never `internal`).
 */
export interface RunActor {
  userId?: string | null;
  agent?: { kind: ActorAgentKind; id?: string | null } | null;
  grantId?: string | null;
  channel: RunChannel;
}

/**
 * Inputs to the authority intersection. A root run supplies `grantCapabilities` (the connection /
 * agent / workflow grant ceiling) and no `parentCapabilities`; a child omits the grant and supplies
 * its parent's snapshot. An explicit `parentCapabilities: null` means the parent has no snapshot
 * and must fail closed.
 */
export interface RunAuthorityInput {
  grantCapabilities?: readonly string[];
  catalogueCapabilities: readonly string[];
  userPermissions: readonly string[];
  channelCapabilities: readonly string[];
  permissionOf: (capability: string) => string | null | undefined;
}

/** The root/child envelope created with the run, when the caller has a limit to apply. */
export interface RunBudgetInput {
  tokenLimit: number;
  costLimitMicros?: number | null;
}

export interface CreateRunRefInput {
  orgId: string;
  /** Supplied when the run already has a public id (workflow_runs.id / agent_tasks.id). */
  id?: string;
  kind: RunKind;
  parentRunId?: string | null;
  agentType?: string | null;
  registeredAgentId?: string | null;
  actor: RunActor;
  authority: RunAuthorityInput;
  budget?: RunBudgetInput;
  /** Overrides the shared depth cap for a narrowly bounded call (for example `callAgent`'s default 1). */
  maxDepth?: number;
}

export interface CreateRootBudgetEnvelopeInput {
  orgId: string;
  runId: string;
  tokenLimit: number;
  costLimitMicros?: number | null;
}

export interface CreateChildBudgetEnvelopeInput {
  orgId: string;
  runId: string;
  /** Optional assertion: when supplied it must be the parent run's envelope. */
  parentEnvelopeId?: string | null;
  tokenLimit: number;
  costLimitMicros?: number | null;
}

export interface ReserveBudgetInput {
  orgId: string;
  runId: string;
  idempotencyKey: string;
  tokens: number;
  costMicros?: number | null;
  provider?: string | null;
  model?: string | null;
  ref?: string | null;
}

export interface ConsumeBudgetInput {
  orgId: string;
  reservationId: string;
  tokens: number;
  costMicros?: number | null;
  provider?: string | null;
  model?: string | null;
  ref?: string | null;
}

export interface ReleaseBudgetInput {
  orgId: string;
  reservationId: string;
}

export interface BudgetReservationResult {
  reservation: import("./schema").BudgetReservationRow;
  replayed: boolean;
}

export type LiveRevocationCheck = (input: {
  orgId: string;
  runId: string;
  capability: string;
  run: import("./schema").RunRefRow;
}) => Promise<boolean>;

export type RunCapabilityDenialReason =
  | "run_not_found"
  | "authority_snapshot_missing"
  | "capability_not_granted"
  | "revoked"
  | "revocation_check_failed";

export type RunCapabilityDecision =
  | { allowed: true; run: import("./schema").RunRefRow }
  | {
      allowed: false;
      reason: RunCapabilityDenialReason;
      run?: import("./schema").RunRefRow;
    };
