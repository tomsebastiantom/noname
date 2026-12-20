import type { TraceContext } from "../../traces";
import { agentStepChildRunId } from "../agent-step";
import type {
  AgentChildTerminalOutcome,
  AgentChildTerminalOutcomeCode,
  AgentStepChild,
  AgentStepHandler,
  AgentStepSettleRequest,
  AgentStepStartRequest,
} from "../ports";

/** Test-fixture failure (not a production error path); kept out of the raw-Error ratchet by type. */
class AgentStepFixtureError extends Error {}

/** One fake agent child. The workflow tests drive its terminal state by hand. */
export interface FakeAgentChild {
  id: string;
  orgId: string;
  parentRunId: string;
  stepId: string;
  agentType: string;
  attempt: number;
  prompt: string;
  input: Record<string, unknown>;
  actorPermissions: readonly string[];
  status: AgentStepChild["status"];
  output: Record<string, unknown> | null;
  error: string | null;
  draftIds: string[];
  killSwitch: "tenant" | "agent" | null;
  trace: TraceContext | null;
  updatedAt: Date | null;
  outcome: AgentChildTerminalOutcome | null;
}

export interface FakeStartFailure {
  error: unknown;
  /** Create the child first, then throw (a post-create/pre-link dispatch failure). */
  afterCreate?: boolean;
}

export interface FakeAgentStep {
  handler: AgentStepHandler;
  children: Map<string, FakeAgentChild>;
  creates: FakeAgentChild[];
  cancels: Array<{ childRunId: string; error: string }>;
  complete(id: string, output?: Record<string, unknown>, at?: Date): void;
  fail(
    id: string,
    error: string,
    options?: {
      killSwitch?: "tenant" | "agent";
      code?: AgentChildTerminalOutcomeCode;
      at?: Date;
    },
  ): void;
  awaitApproval(id: string, at?: Date): void;
  setOutput(id: string, output: Record<string, unknown>): void;
  failNextStart(error: unknown, options?: { afterCreate?: boolean }): void;
  failNextSettle(error: unknown): void;
}

function completionOutcome(output: Record<string, unknown>): AgentChildTerminalOutcome {
  const stoppedReason =
    typeof output.stoppedReason === "string" ? output.stoppedReason : "completed";
  const code: AgentChildTerminalOutcomeCode =
    stoppedReason === "token_ceiling"
      ? "budget_exhausted"
      : stoppedReason === "denied"
        ? "approval_rejected"
        : stoppedReason === "error"
          ? "failed"
          : stoppedReason === "max_steps"
            ? "max_steps"
            : stoppedReason === "action_ceiling"
              ? "action_ceiling"
              : "completed";
  return { status: code === "failed" ? "failed" : "completed", code, stoppedReason };
}

function project(child: FakeAgentChild): AgentStepChild {
  return {
    runId: child.id,
    status: child.status,
    output: child.output,
    error: child.error,
    draftIds: child.draftIds,
    killSwitch: child.killSwitch,
    trace: child.trace,
    updatedAt: child.updatedAt,
    outcome: child.outcome,
  };
}

/**
 * A deterministic, store-free `AgentStepHandler` for the workflow tests. It mirrors the production
 * contract: find-or-create by deterministic child id, parent/step validation on settle and cancel,
 * typed terminal outcomes, and cancel as a CAS on a non-terminal child.
 */
export function createFakeAgentStep(): FakeAgentStep {
  const children = new Map<string, FakeAgentChild>();
  const creates: FakeAgentChild[] = [];
  const cancels: Array<{ childRunId: string; error: string }> = [];
  const startFailures: FakeStartFailure[] = [];
  const settleFailures: unknown[] = [];

  function ensureChild(request: AgentStepStartRequest): FakeAgentChild {
    const existing = children.get(request.childRunId);
    if (existing) return existing;
    const child: FakeAgentChild = {
      id: request.childRunId,
      orgId: request.orgId,
      parentRunId: request.parentRunId,
      stepId: request.stepId,
      agentType: request.agentType,
      attempt: request.attempt,
      prompt: request.prompt,
      input: request.input,
      actorPermissions: request.actorPermissions,
      status: "pending",
      output: null,
      error: null,
      draftIds: [],
      killSwitch: null,
      trace: request.trace,
      updatedAt: null,
      outcome: null,
    };
    children.set(child.id, child);
    creates.push(child);
    return child;
  }

  function matches(
    child: FakeAgentChild | undefined,
    request: { orgId: string; parentRunId: string; stepId: string; childRunId: string },
  ): child is FakeAgentChild {
    return (
      child !== undefined &&
      child.orgId === request.orgId &&
      child.parentRunId === request.parentRunId &&
      child.stepId === request.stepId &&
      agentStepChildRunId(child.orgId, child.parentRunId, child.stepId, child.attempt) ===
        child.id &&
      child.id === request.childRunId
    );
  }

  const handler: AgentStepHandler = {
    async start(request: AgentStepStartRequest): Promise<AgentStepChild> {
      const failure = startFailures.shift();
      if (failure) {
        if (failure.afterCreate) ensureChild(request);
        throw failure.error;
      }
      const existing = children.get(request.childRunId);
      if (existing) {
        if (!matches(existing, request)) {
          throw new AgentStepFixtureError(
            `agent child ${request.childRunId} is not linked to workflow step ${request.stepId}`,
          );
        }
        return project(existing);
      }
      return project(ensureChild(request));
    },

    async settle(request: AgentStepSettleRequest): Promise<AgentStepChild> {
      const failure = settleFailures.shift();
      if (failure !== undefined) throw failure;
      const child = children.get(request.childRunId);
      if (!matches(child, request)) {
        return {
          runId: null,
          status: "missing",
          output: null,
          error: null,
          draftIds: [],
        };
      }
      return project(child);
    },

    async cancel(request): Promise<void> {
      const child = children.get(request.childRunId);
      if (!matches(child, request)) return;
      cancels.push({ childRunId: request.childRunId, error: request.error });
      if (
        child.status === "pending" ||
        child.status === "running" ||
        child.status === "awaiting_approval"
      ) {
        child.status = "failed";
        child.error = request.error;
        child.updatedAt = new Date();
        child.outcome = {
          status: "failed",
          code: request.error.startsWith("approval_timeout:")
            ? "approval_timeout"
            : request.error.startsWith("timeout:")
              ? "timeout"
              : "cancelled",
          reason: request.error,
          finishedAt: child.updatedAt.toISOString(),
        };
      }
    },

    async parentOf(_orgId, childRunId): Promise<string | null> {
      return children.get(childRunId)?.parentRunId ?? null;
    },
  };

  function requireChild(id: string): FakeAgentChild {
    const child = children.get(id);
    if (!child) throw new AgentStepFixtureError(`fake agent child ${id} not found`);
    return child;
  }

  return {
    handler,
    children,
    creates,
    cancels,
    complete(id, output = { summary: "done" }, at = new Date()) {
      const child = requireChild(id);
      child.status = "completed";
      child.output = output;
      child.error = null;
      child.updatedAt = at;
      child.outcome = { ...completionOutcome(output), finishedAt: at.toISOString() };
    },
    fail(id, error, options = {}) {
      const child = requireChild(id);
      child.status = "failed";
      child.error = error;
      child.killSwitch = options.killSwitch ?? null;
      child.updatedAt = options.at ?? new Date();
      child.outcome = {
        status: "failed",
        code: options.code ?? "failed",
        reason: error,
        finishedAt: child.updatedAt.toISOString(),
      };
    },
    awaitApproval(id, at = new Date()) {
      const child = requireChild(id);
      child.status = "awaiting_approval";
      child.error = "Awaiting approval for: generateLayoutDraft";
      child.updatedAt = at;
    },
    setOutput(id, output) {
      requireChild(id).output = output;
    },
    failNextStart(error, options = {}) {
      startFailures.push({ error, ...(options.afterCreate ? { afterCreate: true } : {}) });
    },
    failNextSettle(error) {
      settleFailures.push(error);
    },
  };
}
