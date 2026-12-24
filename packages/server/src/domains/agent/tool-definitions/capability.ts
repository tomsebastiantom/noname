import { randomUUID } from "node:crypto";
import { ContractError, DomainError } from "../../../kernel/errors/domain-error";
import { noteSwallowed } from "../../../platform/swallowed";
import { invokeCapabilityForRun } from "../../capabilities";
import { type FirstSliceAgentToolId, firstSliceCatalogueForRun } from "../capabilities/first-slice";
import type { AgentCapabilityRuntime } from "../capabilities/runtime";
import { isAgentRunFatalError } from "../run-fatal";
import type { AgentToolDeps, AgentToolScope } from "../tool-deps";
import { defineAgentTool, formatIssueMessage } from "./definition";

/**
 * AR-C2: the ONE capability-tool outcome policy (AR-C1/AR-B2 semantics).
 *
 * `executeCapabilityTool` resolves the stored run/actor, invokes `invokeCapabilityForRun` and maps
 * the seam's result into exactly one LoopToolOutcome shape:
 * - `result` — the capability ran (or replayed via idempotency);
 * - `denied` — a policy/extension/idempotency/resource-authorization refusal, payload-free or the
 *   legacy model-visible refusal shape; the loop continues;
 * - `abort` — authority is gone (missing/invalid run row, snapshot, resolution failure or a
 *   non-policy seam denial); the native loop stops the run fail-closed;
 * - `error` — the handler failed after authority was established (fixed for the model, never the
 *   raw provider/storage message).
 *
 * The native loop's capability toolset and the neutral `AgentToolDefinition` wrapper consume
 * this same function; there is no second handler/authorization path.
 */
export type CapabilityToolOutcome =
  | {
      kind: "result";
      result: unknown;
      trace?: { grantId?: string; idempotencyKey?: string };
    }
  | {
      kind: "denied";
      result: unknown;
      trace?: { grantId?: string; idempotencyKey?: string };
    }
  | { kind: "error"; error: { type: string; message: string } }
  | { kind: "abort"; error: { type: string; message: string } };

const POLICY_DENIAL_REASONS = new Set([
  "capability scopes are not bound to a stored grant",
  "public actor is not valid for a run",
  "capability policy is incomplete",
  "capability_not_granted",
  "unknown capability",
  "resource authorization failed",
  "missing idempotency key",
  "derived idempotency key refused for anonymous caller",
  "idempotency key too long",
  "Idempotency-Key was already used for a different request",
  "A request with this Idempotency-Key is already in progress",
]);

/** Seam denials that mean the run's authority itself is gone — these abort, never feed the model. */
export function isAuthorityFailure(reason: string | undefined): boolean {
  if (reason === undefined) return false;
  return !POLICY_DENIAL_REASONS.has(reason);
}

function refusal(toolId: string, reason: string, status?: number) {
  return {
    allowed: false,
    denied: true,
    reason,
    tool: toolId,
    ...(status !== undefined ? { status } : {}),
  };
}

function capabilityEntry(
  toolId: FirstSliceAgentToolId,
  deps: AgentToolDeps,
  scope: AgentToolScope,
) {
  const { registry, entries } = firstSliceCatalogueForRun(deps, scope);
  const entry = entries[toolId];
  const definition = registry.definition(entry.capabilityName);
  const description = definition?.tool?.description;
  if (!definition || !description) {
    throw new ContractError(`agent capability ${entry.capabilityName}`, [
      `is missing from the run-local catalogue for tool ${toolId}`,
    ]);
  }
  return { registry, entry, definition, description };
}

export async function executeCapabilityTool(input: {
  toolId: FirstSliceAgentToolId;
  deps: AgentToolDeps;
  scope: AgentToolScope;
  invocation?: AgentCapabilityRuntime;
  args: unknown;
}): Promise<CapabilityToolOutcome> {
  const { toolId, deps, scope, args } = input;
  let registry: ReturnType<typeof capabilityEntry>["registry"];
  let entry: ReturnType<typeof capabilityEntry>["entry"];
  let definition: ReturnType<typeof capabilityEntry>["definition"];
  try {
    ({ registry, entry, definition } = capabilityEntry(toolId, deps, scope));
  } catch (cause) {
    if (cause instanceof DomainError) {
      return {
        kind: "error",
        error: { type: cause.code, message: "The capability definition is unavailable" },
      };
    }
    throw cause;
  }
  const taskId = scope.runContext?.taskId;
  if (!taskId) {
    return { kind: "denied", result: refusal(toolId, "missing_agent_context") };
  }
  const runtime = input.invocation ?? deps.capabilities;
  if (!runtime?.resolveRun) {
    return { kind: "denied", result: refusal(toolId, "capability_runtime_unavailable") };
  }
  let resolved: Awaited<ReturnType<NonNullable<AgentCapabilityRuntime["resolveRun"]>>>;
  try {
    resolved = await runtime.resolveRun({ orgId: scope.orgId, taskId });
  } catch (cause) {
    noteSwallowed("agent.capability-tool#resolve-run", cause);
    return {
      kind: "abort",
      error: { type: "authorization", message: "Run authority could not be resolved" },
    };
  }
  if (!resolved) {
    return {
      kind: "abort",
      error: { type: "authorization", message: "Run authority is unavailable" },
    };
  }
  let result: Awaited<ReturnType<typeof invokeCapabilityForRun>>;
  try {
    result = await invokeCapabilityForRun(
      registry,
      {
        orgId: scope.orgId,
        actor: resolved.actor,
        run: resolved.run,
        name: entry.capabilityName,
        input: args,
        requestId: randomUUID(),
        ...(definition.kind === "command" ? { deriveIdempotencyKey: true } : {}),
      },
      runtime,
    );
  } catch (cause) {
    // I/O/accounting/policy failures from a tool-called model call fail the run closed; never
    // redact them into a model-visible tool error (review round 1 P1-3).
    if (isAgentRunFatalError(cause)) throw cause;
    // A handler failure is a tool execution error: fixed/redacted, never the raw provider or
    // storage message. Authority failures were returned as denials above, not thrown.
    return {
      kind: "error",
      error: {
        type: cause instanceof DomainError ? cause.code : "tool_execution_failed",
        message: "The tool failed while executing",
      },
    };
  }
  if (result.ok) {
    const trace =
      resolved.actor.grantId || result.idempotencyKey
        ? {
            ...(resolved.actor.grantId ? { grantId: resolved.actor.grantId } : {}),
            ...(result.idempotencyKey ? { idempotencyKey: result.idempotencyKey } : {}),
          }
        : undefined;
    return { kind: "result", result: result.result, ...(trace ? { trace } : {}) };
  }
  const reason = result.denial.reason;
  if (isAuthorityFailure(reason)) {
    return {
      kind: "abort",
      error: {
        type: "authorization",
        message: `Capability authorization failed${reason ? ` (${reason})` : ""}`,
      },
    };
  }
  if (reason === "resource authorization failed" && entry.authorizationRefusal) {
    return {
      kind: "denied",
      result: entry.authorizationRefusal(args),
      ...(resolved.actor.grantId ? { trace: { grantId: resolved.actor.grantId } } : {}),
    };
  }
  // Policy/extension/idempotency denial: payload-free model-visible refusal, loop continues.
  return {
    kind: "denied",
    result: refusal(toolId, reason ?? "capability_denied", result.denial.status),
    ...(resolved.actor.grantId ? { trace: { grantId: resolved.actor.grantId } } : {}),
  };
}

/**
 * Framework-neutral definition for one first-slice tool (used by the module seam and tests).
 *
 * The definition's schema/description come from the capability contract and its execute delegates
 * to the same `executeCapabilityTool` policy as the native loop. Authority/abort and execution
 * failures are thrown as typed DomainErrors for a generic adapter caller; the native loop's
 * own adapter consumes `executeCapabilityTool` directly to preserve the abort outcome.
 */
export function createCapabilityToolDefinition(
  toolId: FirstSliceAgentToolId,
  deps: AgentToolDeps,
  scope: AgentToolScope,
) {
  const { entry, definition, description } = capabilityEntry(toolId, deps, scope);
  return defineAgentTool({
    id: toolId,
    description,
    inputSchema: entry.schema,
    effect:
      definition.effect === "read" ? "read" : definition.effect === "apply" ? "apply" : "propose",
    execute: async (args: unknown) => {
      const parsed = entry.schema.safeParse(args);
      if (!parsed.success) {
        throw new DomainError(
          `Validation failed for ${toolId}: ${formatIssueMessage(parsed.error)}`,
          "VALIDATION_ERROR",
          400,
        );
      }
      const outcome = await executeCapabilityTool({
        toolId,
        deps,
        scope,
        ...(deps.capabilities ? { invocation: deps.capabilities } : {}),
        args: parsed.data,
      });
      if (outcome.kind === "result" || outcome.kind === "denied") return outcome.result;
      throw new DomainError(
        outcome.error.message,
        outcome.kind === "abort" ? "CAPABILITY_AUTHORITY_ABORT" : outcome.error.type,
        outcome.kind === "abort" ? 403 : 500,
      );
    },
  });
}
