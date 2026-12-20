import {
  isPermissionKey,
  type PermissionKey,
  type VerticalPermissionKey,
  type WriteAudit,
} from "@noname/auth";
import { agentCatalogueEntry } from "@noname/contracts";
import { context as otelContext, trace as otelTrace } from "@opentelemetry/api";
import type { AgentDraftService } from "../domains/agent/draft/service";
import type { AgentService, AgentTaskDTO, AgentTaskStorage } from "../domains/agent/ports";
import { enqueueAgentTask } from "../domains/agent/queue";
import { getRunRef } from "../domains/run-tree/service";
import type { TraceContext } from "../domains/traces";
import type {
  AgentStepChild,
  AgentStepHandler,
  AgentStepSettleRequest,
  AgentStepStartRequest,
} from "../domains/workflows/ports";
import type { Database } from "../drizzle";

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

export function createWorkflowAgentStep(deps: {
  db: Database;
  taskService: Pick<AgentService, "create">;
  taskStorage: Pick<AgentTaskStorage, "cancelActive" | "findById">;
  drafts: Pick<AgentDraftService, "list">;
}): AgentStepHandler {
  async function draftIdsOf(orgId: string, taskId: string): Promise<string[]> {
    try {
      const page = await deps.drafts.list(orgId, { taskId }, { limit: 100, position: null });
      return page.items.map((draft) => draft.id);
    } catch {
      // A draft read failure must not hide the child's terminal state; the parent still settles.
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
    };
  }

  return {
    async start(request: AgentStepStartRequest): Promise<AgentStepChild> {
      const existing = await deps.taskStorage.findById(request.orgId, request.childRunId);
      if (existing) {
        const ref = await getRunRef(deps.db, request.orgId, request.childRunId);
        if (ref?.kind !== "agent" || ref.parentRunId !== request.parentRunId) {
          throw new Error(
            `agent child ${request.childRunId} is not linked to workflow run ${request.parentRunId}`,
          );
        }
        // A pending child from a crash before its first tick: enqueue it again; the worker skips
        // any job that finds the row already running/terminal, so this is safe to replay.
        if (existing.status === "pending") {
          await enqueueAgentTask({
            id: existing.id,
            orgId: existing.orgId,
            type: existing.type,
            prompt: existing.prompt,
            input: existing.input,
          });
        }
        return toChild(request.orgId, existing);
      }

      const parentRef = await getRunRef(deps.db, request.orgId, request.parentRunId);
      if (parentRef?.kind !== "workflow") {
        throw new Error(
          `workflow parent run ${request.parentRunId} was not found in organization ${request.orgId}`,
        );
      }
      const catalogue = agentCatalogueEntry(request.agentType);
      if (!catalogue) {
        throw new Error(`unknown agent type "${request.agentType}"`);
      }
      const actorGrant = splitGrant(request.actorPermissions);
      const taskInput: Record<string, unknown> = {
        ...request.input,
        // Internal fields are written last: workflow input can never add tools, change the agent
        // type, replace the parent grant or override the trace.
        actorGrant,
        agentType: request.agentType,
        allowedTools: catalogue.tools,
        ...(parentRef.actorUserId ? { onBehalfOf: parentRef.actorUserId } : {}),
        __workflow: {
          parentRunId: request.parentRunId,
          stepId: request.stepId,
          attempt: request.attempt,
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
          },
          childAudit(parentRef),
        ),
      );
      return toChild(request.orgId, created);
    },

    async settle(request: AgentStepSettleRequest): Promise<AgentStepChild> {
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
      const ref = await getRunRef(deps.db, request.orgId, request.childRunId);
      if (ref?.kind !== "agent" || ref.parentRunId !== request.parentRunId) {
        return {
          runId: null,
          status: "missing",
          output: null,
          error: null,
          draftIds: [],
        };
      }
      return toChild(request.orgId, task);
    },

    async cancel(request): Promise<void> {
      await deps.taskStorage.cancelActive(request.orgId, request.childRunId, request.error);
    },

    async parentOf(orgId, childRunId): Promise<string | null> {
      const ref = await getRunRef(deps.db, orgId, childRunId);
      return ref?.kind === "agent" ? (ref.parentRunId ?? null) : null;
    },
  };
}
