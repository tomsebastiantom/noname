import type { TraceContext } from "../../traces";
import type {
  AgentStepChild,
  AgentStepHandler,
  AgentStepSettleRequest,
  AgentStepStartRequest,
} from "../ports";

/** One fake agent child. The workflow tests drive its terminal state by hand. */
export interface FakeAgentChild {
  id: string;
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
}

export interface FakeAgentStep {
  handler: AgentStepHandler;
  children: Map<string, FakeAgentChild>;
  creates: FakeAgentChild[];
  cancels: Array<{ childRunId: string; error: string }>;
  complete(id: string, output?: Record<string, unknown>): void;
  fail(id: string, error: string, options?: { killSwitch?: "tenant" | "agent" }): void;
  awaitApproval(id: string): void;
  setOutput(id: string, output: Record<string, unknown>): void;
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
  };
}

/**
 * A deterministic, store-free `AgentStepHandler` for the workflow tests. It mirrors the production
 * contract: find-or-create by deterministic child id, parent validation on settle, and cancel as a
 * CAS on a non-terminal child.
 */
export function createFakeAgentStep(): FakeAgentStep {
  const children = new Map<string, FakeAgentChild>();
  const creates: FakeAgentChild[] = [];
  const cancels: Array<{ childRunId: string; error: string }> = [];

  const handler: AgentStepHandler = {
    async start(request: AgentStepStartRequest): Promise<AgentStepChild> {
      const existing = children.get(request.childRunId);
      if (existing) {
        if (existing.parentRunId !== request.parentRunId || existing.stepId !== request.stepId) {
          throw new Error(
            `agent child ${request.childRunId} is not linked to workflow step ${request.stepId}`,
          );
        }
        return project(existing);
      }
      const child: FakeAgentChild = {
        id: request.childRunId,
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
      };
      children.set(child.id, child);
      creates.push(child);
      return project(child);
    },

    async settle(request: AgentStepSettleRequest): Promise<AgentStepChild> {
      const child = children.get(request.childRunId);
      if (!child || child.parentRunId !== request.parentRunId || child.stepId !== request.stepId) {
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
      if (!child) return;
      cancels.push({ childRunId: request.childRunId, error: request.error });
      if (
        child.status === "pending" ||
        child.status === "running" ||
        child.status === "awaiting_approval"
      ) {
        child.status = "failed";
        child.error = request.error;
      }
    },

    async parentOf(_orgId, childRunId): Promise<string | null> {
      return children.get(childRunId)?.parentRunId ?? null;
    },
  };

  function requireChild(id: string): FakeAgentChild {
    const child = children.get(id);
    if (!child) throw new Error(`fake agent child ${id} not found`);
    return child;
  }

  return {
    handler,
    children,
    creates,
    cancels,
    complete(id, output = { summary: "done" }) {
      const child = requireChild(id);
      child.status = "completed";
      child.output = output;
      child.error = null;
    },
    fail(id, error, options = {}) {
      const child = requireChild(id);
      child.status = "failed";
      child.error = error;
      child.killSwitch = options.killSwitch ?? null;
    },
    awaitApproval(id) {
      const child = requireChild(id);
      child.status = "awaiting_approval";
      child.error = "Awaiting approval for: generateLayoutDraft";
    },
    setOutput(id, output) {
      requireChild(id).output = output;
    },
  };
}
