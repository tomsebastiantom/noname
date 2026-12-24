import {
  isPermissionKey,
  type PermissionKey,
  type VerticalPermissionKey,
  type WriteAudit,
} from "@noname/auth";
import { agentCatalogueEntry } from "@noname/contracts";
import { context as otelContext, trace as otelTrace } from "@opentelemetry/api";
import type { AgentDraftService } from "../domains/agent/draft/service";
import { withoutReservedAgentInput } from "../domains/agent/input-reserved";
import type {
  AgentService,
  AgentTaskDTO,
  AgentTaskOutcome,
  AgentTaskStorage,
} from "../domains/agent/ports";
import { enqueueAgentTask } from "../domains/agent/queue";
import { getRunRef } from "../domains/run-tree/service";
import type { TraceContext } from "../domains/traces";
import { agentStepChildRunId } from "../domains/workflows/agent-step";
import type {
  AgentStepChild,
  AgentStepHandler,
  AgentStepSettleInput,
  AgentStepStartInput,
} from "../domains/workflows/ports";
import type { Database } from "../drizzle";
import { NotFoundError, ValidationError } from "../kernel/errors/domain-error";
import { noteSwallowed } from "../platform/swallowed";

/**
 * AR-D1 composition: the workflow `agent` step's production adapter to the agent domain.
 *
 * The workflow domain owns the step, the parent link and the wake CAS; the agent domain owns the
 * real task, run-tree child row, budget envelope and queue. This file is the only join: it calls
 * the same `createAgentService.create` path the HTTP route uses (which creates the A1 run-tree
 * child with the parent's snapshot and a child envelope, then enqueues the real agent job), never a
 * fake row and never a parent pre-hold.
 */

function splitGrant(permissions: readonly string[]): {
  permissions: PermissionKey[];
  verticalPermissions: VerticalPermissionKey[];
} {
  const vertical: VerticalPermissionKey[] = [];
  const kernel: PermissionKey[] = [];
  for (const permission of permissions) {
    // The same rule the agent read tools use: kernel keys come from the kernel vocabulary,
    // vertical keys (`commerce:orders_view`) from the vertical one. Merging them would let a
    // kernel-shaped claim pass as a vertical grant.
    if (isPermissionKey(permission)) kernel.push(permission);
    else vertical.push(permission as VerticalPermissionKey);
  }
  return { permissions: kernel, verticalPermissions: vertical };
}

function traceCarrier(trace: TraceContext) {
  return otelTrace.setSpanContext(otelContext.active(), {
    traceId: trace.traceId,
    spanId: trace.spanId,
    traceFlags: 1,
    isRemote: false,
  });
}

function childAudit(ref: {
  actorUserId: string | null;
  actorAgentId: string | null;
}): WriteAudit | undefined {
  if (ref.actorUserId) return { actorType: "human", actorId: ref.actorUserId };
  if (ref.actorAgentId) return { actorType: "agent", actorId: ref.actorAgentId };
  return undefined;
}

function readTraceFromInput(input: Record<string, unknown>): TraceContext | null {
  const value = input.__workflowTrace;
  if (typeof value !== "object" || value === null) return null;
  const trace = value as Record<string, unknown>;
  return typeof trace.traceId === "string" &&
    typeof trace.spanId === "string" &&
    typeof trace.runId === "string" &&
    typeof trace.rootRunId === "string"
    ? (value as TraceContext)
    : null;
}

function readOutcome(task: AgentTaskDTO): AgentTaskOutcome | null {
  const value = task.output?.__agentOutcome;
  if (typeof value !== "object" || value === null) return null;
  const outcome = value as Record<string, unknown>;
  if (
    (outcome.status !== "completed" && outcome.status !== "failed") ||
    typeof outcome.code !== "string"
  ) {
    return null;
  }
  const { finishedAt: rawFinishedAt, ...rest } = outcome;
  const finishedAt =
    typeof rawFinishedAt === "string" && !Number.isNaN(Date.parse(rawFinishedAt))
      ? rawFinishedAt
      : null;
  return {
    ...(rest as unknown as AgentTaskOutcome),
    ...(finishedAt ? { finishedAt } : {}),
  };
}

function outcomeForCancelError(error: string): AgentTaskOutcome {
  const finishedAt = new Date().toISOString();
  if (error.startsWith("approval_timeout:")) {
    return { status: "failed", code: "approval_timeout", reason: error, finishedAt };
  }
  if (error.startsWith("timeout:")) {
    return { status: "failed", code: "timeout", reason: error, finishedAt };
  }
  return { status: "failed", code: "cancelled", reason: error, finishedAt };
}

function workflowMarkerOf(input: Record<string, unknown>): Record<string, unknown> | null {
  const value = input.__workflow;
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

export function createWorkflowAgentStep(deps: {
  db: Database;
  taskService: Pick<AgentService, "create">;
  taskStorage: Pick<AgentTaskStorage, "cancelActive" | "findById">;
  drafts: Pick<AgentDraftService, "listAllForTask">;
}): AgentStepHandler {
  async function draftIdsOf(orgId: string, taskId: string): Promise<string[]> {
    try {
      const drafts = await deps.drafts.listAllForTask(orgId, taskId);
      return drafts.map((draft) => draft.id);
    } catch (cause) {
      // A draft read failure must not hide the child's terminal state; the parent still settles.
      noteSwallowed("workflows.agent-step.draft-ids", cause);
      return [];
    }
  }

  async function toChild(orgId: string, task: AgentTaskDTO): Promise<AgentStepChild> {
    return {
      runId: task.id,
      status: task.status,
      output: task.output,
      error: task.error,
      draftIds: await draftIdsOf(orgId, task.id),
      killSwitch: task.killSwitch ?? null,
      tokens: task.tokens,
      trace: readTraceFromInput(task.input),
      updatedAt: task.updatedAt,
      outcome: readOutcome(task),
    };
  }

  async function linkedChild(
    request: { orgId: string; parentRunId: string; stepId: string },
    childRunId: string,
    task: AgentTaskDTO | null,
  ): Promise<{
    task: AgentTaskDTO;
    ref: NonNullable<Awaited<ReturnType<typeof getRunRef>>>;
  } | null> {
    if (!task) return null;
    const marker = workflowMarkerOf(task.input);
    const attempt = typeof marker?.attempt === "number" ? marker.attempt : null;
    if (
      !marker ||
      marker.parentRunId !== request.parentRunId ||
      marker.stepId !== request.stepId ||
      attempt === null ||
      agentStepChildRunId(request.orgId, request.parentRunId, request.stepId, attempt) !==
        childRunId
    ) {
      return null;
    }
    const ref = await getRunRef(deps.db, request.orgId, childRunId);
    if (ref?.kind !== "agent" || ref.parentRunId !== request.parentRunId) return null;
    return { task, ref };
  }

  return {
    async start(request: AgentStepStartInput): Promise<AgentStepChild> {
      const existing = await deps.taskStorage.findById(request.orgId, request.childRunId);
      if (existing) {
        const linked = await linkedChild(request, request.childRunId, existing);
        if (!linked) {
          throw new ValidationError(
            "agent-step",
            `agent child ${request.childRunId} is not linked to workflow step "${request.stepId}" of run ${request.parentRunId}`,
          );
        }
        // A pending child from a crash before its first tick: enqueue it again; the worker skips
        // any job that finds the row already running/terminal, so this is safe to replay.
        if (existing.status === "pending") {
          const trace = readTraceFromInput(existing.input) ?? request.trace;
          await otelContext.with(traceCarrier(trace), () =>
            enqueueAgentTask({
              id: existing.id,
              orgId: existing.orgId,
              type: existing.type,
              prompt: existing.prompt,
              input: existing.input,
            }),
          );
        }
        return toChild(request.orgId, existing);
      }

      const parentRef = await getRunRef(deps.db, request.orgId, request.parentRunId);
      if (parentRef?.kind !== "workflow") {
        throw new NotFoundError("Workflow run", request.parentRunId);
      }
      const catalogue = agentCatalogueEntry(request.agentType);
      if (!catalogue) {
        throw new ValidationError("agentType", `unknown agent type "${request.agentType}"`);
      }
      const actorGrant = splitGrant(request.actorPermissions);
      const expectedChildId = agentStepChildRunId(
        request.orgId,
        request.parentRunId,
        request.stepId,
        request.attempt,
      );
      if (expectedChildId !== request.childRunId) {
        throw new ValidationError(
          "agent-step",
          `child id ${request.childRunId} does not match step "${request.stepId}" attempt ${request.attempt}`,
        );
      }
      const existingRef = await getRunRef(deps.db, request.orgId, request.childRunId);
      if (
        existingRef &&
        (existingRef.kind !== "agent" ||
          existingRef.parentRunId !== request.parentRunId ||
          existingRef.agentType !== request.agentType)
      ) {
        throw new ValidationError(
          "agent-step",
          `run ${request.childRunId} already exists but is not this workflow step's agent child`,
        );
      }
      const taskInput: Record<string, unknown> = {
        ...withoutReservedAgentInput(request.input),
        // Reserved internal fields are written here: workflow input can never add tools, forge a
        // registered-agent identity, change policy ceilings, replace the parent grant or override
        // the trace.
        actorGrant,
        agentType: request.agentType,
        allowedTools: catalogue.tools,
        ...(parentRef.actorUserId ? { onBehalfOf: parentRef.actorUserId } : {}),
        __workflow: {
          parentRunId: request.parentRunId,
          stepId: request.stepId,
          attempt: request.attempt,
          agentType: request.agentType,
          allowedTools: catalogue.tools,
        },
        __workflowTrace: request.trace,
      };
      const created = await otelContext.with(traceCarrier(request.trace), () =>
        deps.taskService.create(
          request.orgId,
          {
            id: request.childRunId,
            type: "orchestrate",
            prompt: request.prompt,
            input: taskInput,
            registeredAgentId: null,
            parentRunId: request.parentRunId,
            agentType: request.agentType,
            allowedTools: catalogue.tools,
            runPermissions: request.actorPermissions,
            delegatorUserId: parentRef.actorUserId,
            // LLM RFC §6.3: a workflow child inherits the starter's user context, so user/member
            // policy and usage attribution apply to it exactly as to the parent's actor.
            starterUserId: parentRef.actorUserId,
            // A run-tree row created by an earlier attempt that failed before the task insert is
            // reused instead of re-created (which would conflict on the deterministic id).
            ...(existingRef ? { runRefAlreadyCreated: true } : {}),
          },
          childAudit(parentRef),
        ),
      );
      return toChild(request.orgId, created);
    },

    async settle(request: AgentStepSettleInput): Promise<AgentStepChild> {
      const task = await deps.taskStorage.findById(request.orgId, request.childRunId);
      if (!task) {
        return {
          runId: null,
          status: "missing",
          output: null,
          error: null,
          draftIds: [],
        };
      }
      const linked = await linkedChild(request, request.childRunId, task);
      if (!linked) {
        return {
          runId: null,
          status: "missing",
          output: null,
          error: null,
          draftIds: [],
        };
      }
      return toChild(request.orgId, linked.task);
    },

    async cancel(request): Promise<void> {
      const task = await deps.taskStorage.findById(request.orgId, request.childRunId);
      const linked = await linkedChild(request, request.childRunId, task);
      if (!linked) return;
      const outcome = outcomeForCancelError(request.error);
      await deps.taskStorage.cancelActive(
        request.orgId,
        request.childRunId,
        request.error,
        outcome,
      );
    },

    async parentOf(orgId, childRunId): Promise<string | null> {
      const ref = await getRunRef(deps.db, orgId, childRunId);
      return ref?.kind === "agent" ? (ref.parentRunId ?? null) : null;
    },
  };
}
