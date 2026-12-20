import { randomUUID } from "node:crypto";
import { capabilityToolDescriptor } from "@noname/verticals";
import type { z } from "zod";
import { DomainError } from "../../../kernel/errors/domain-error";
import { noteSwallowed } from "../../../platform/swallowed";
import { invokeCapabilityForRun } from "../../capabilities";
import { FIRST_SLICE_AGENT_TOOL_IDS, firstSliceCatalogueForRun } from "../capabilities/first-slice";
import type { AgentCapabilityRuntime } from "../capabilities/runtime";
import type { AgentToolDefinition } from "../tool-definitions/definition";
import type { AgentToolDeps, AgentToolScope } from "../tool-deps";
import "../tool-definitions/modules";
import { buildRunToolDefinitions } from "../tool-definitions/registry";
import { requiresHumanApproval } from "../tool-guards";
import type { LoopTool, LoopToolEffect, LoopToolOutcome } from "./loop";

/**
 * AR-C1 capability-derived tools for the native loop (synthesis C-9/C-11, AR-B2).
 *
 * The tool's name/description/JSON schema come from the framework-free B2 run-local capability
 * catalogue; execution goes through the single `invokeCapabilityForRun` seam with the stored
 * actor/run. No handler is called directly, no context/deps value can come from the model, and the
 * capability's `authorize`/idempotency/live-revocation tail is the same one HTTP/MCP use.
 */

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

function issueMessage(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "(root)"}: ${issue.message}`)
    .join("; ")
    .slice(0, 1000);
}

export interface NativeCapabilityToolset {
  tools: LoopTool[];
  /** Capability names for the run-grant check before model calls. */
  capabilityNames: string[];
  /** Allowlist entries the native loop cannot serve (the selection predicate should avoid this). */
  unsupportedTools: string[];
}

export function createNativeCapabilityTools(input: {
  deps: AgentToolDeps;
  scope: AgentToolScope;
  invocation?: AgentCapabilityRuntime;
  allowedTools: readonly string[];
}): NativeCapabilityToolset {
  const catalogue = firstSliceCatalogueForRun(input.deps, input.scope);
  const tools: LoopTool[] = [];
  const capabilityNames: string[] = [];
  const unsupportedTools: string[] = [];

  for (const toolId of input.allowedTools) {
    const entry = catalogue.entries[toolId as keyof typeof catalogue.entries];
    if (!entry) {
      unsupportedTools.push(toolId);
      continue;
    }
    const definition = catalogue.registry.definition(entry.capabilityName);
    const toolDescriptor = definition?.tool;
    if (!definition || !toolDescriptor?.description) {
      unsupportedTools.push(toolId);
      continue;
    }
    const schema = entry.schema;
    const effect: LoopToolEffect =
      definition.effect === "read" ? "read" : definition.effect === "apply" ? "apply" : "propose";
    capabilityNames.push(entry.capabilityName);

    tools.push({
      name: toolId,
      description: toolDescriptor.description,
      inputSchema: toolDescriptor.inputSchema as Record<string, unknown>,
      capabilityName: entry.capabilityName,
      exposure: definition.exposure,
      effect,
      approval: definition.approval === "human" ? "human" : "none",
      validate(args: unknown) {
        const parsed = schema.safeParse(args);
        if (!parsed.success) {
          return { ok: false, message: issueMessage(parsed.error) };
        }
        return { ok: true, value: parsed.data };
      },
      async execute(args: unknown): Promise<LoopToolOutcome> {
        const runContext = input.scope.runContext;
        const taskId = runContext?.taskId;
        if (!taskId) {
          return {
            kind: "denied",
            result: refusal(toolId, "missing_agent_context"),
          };
        }
        const runtime = input.invocation;
        if (!runtime?.resolveRun) {
          return {
            kind: "denied",
            result: refusal(toolId, "capability_runtime_unavailable"),
          };
        }
        let resolved: Awaited<ReturnType<NonNullable<AgentCapabilityRuntime["resolveRun"]>>>;
        try {
          resolved = await runtime.resolveRun({ orgId: input.scope.orgId, taskId });
        } catch (cause) {
          noteSwallowed("agent.native.tools#resolve-run", cause);
          return {
            kind: "abort",
            error: {
              type: "authorization",
              message: "Run authority could not be resolved",
            },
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
            catalogue.registry,
            {
              orgId: input.scope.orgId,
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
          return {
            kind: "result" as const,
            result: result.result,
            ...(trace ? { trace } : {}),
          };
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
      },
    });
  }

  return {
    tools,
    capabilityNames: [...new Set(capabilityNames)].sort(),
    unsupportedTools,
  };
}

function loopEffectOf(definition: AgentToolDefinition): LoopToolEffect {
  return definition.effect === "read"
    ? "read"
    : definition.effect === "apply"
      ? "apply"
      : "propose";
}

/**
 * Adapt one framework-neutral tool definition into the native loop's validated `LoopTool`.
 *
 * `capabilityName` is set to the tool id for trace metadata only; the executor computes the
 * capability authority names from capability-derived tools, never from converted legacy tools.
 */
function toNativeLegacyTool(definition: AgentToolDefinition): LoopTool {
  const schema = definition.inputSchema;
  const descriptor = capabilityToolDescriptor(definition.description, schema);
  return {
    name: definition.id,
    description: definition.description,
    inputSchema: descriptor.inputSchema,
    capabilityName: definition.id,
    exposure: "internal",
    effect: loopEffectOf(definition),
    approval: requiresHumanApproval(definition.id) ? "human" : "none",
    validate(args: unknown) {
      const parsed = schema.safeParse(args);
      if (!parsed.success) {
        return { ok: false, message: issueMessage(parsed.error) };
      }
      return { ok: true, value: parsed.data };
    },
    async execute(args: unknown): Promise<LoopToolOutcome> {
      try {
        const result = await definition.execute(args);
        return { kind: "result", result };
      } catch (cause) {
        // Handler failure is a fixed/redacted model-visible tool error, matching the capability
        // adapter; the native loop never forwards raw provider/storage messages to the model.
        return {
          kind: "error",
          error: {
            type: cause instanceof DomainError ? cause.code : "tool_execution_failed",
            message: "The tool failed while executing",
          },
        };
      }
    },
  };
}

export interface NativeRunToolset {
  tools: LoopTool[];
  /** Tool ids that are capability-derived (governed by the A1 run snapshot and grant re-check). */
  capabilityTools: Set<string>;
  /** Canonical capability names present in this run's capability-derived toolset. */
  capabilityNames: string[];
  /** Allowlist entries no converted tool can serve (the selection predicate should avoid this). */
  unsupportedTools: string[];
}

/**
 * AR-C2a: build the native loop's full tool surface from the converted definition registry.
 *
 * Every registered non-capability tool is a framework-neutral definition; the five first-slice
 * tools are built from the B2 capability catalogue and execute through `invokeCapabilityForRun`
 * (with the AR-C1 authority-failure abort semantics). No tool is built twice and no framework
 * type is imported.
 */
export function createNativeTools(input: {
  deps: AgentToolDeps;
  scope: AgentToolScope;
  invocation?: AgentCapabilityRuntime;
  agentType: string | null;
  allowedTools: readonly string[];
}): NativeRunToolset {
  const definitions = buildRunToolDefinitions(input.deps, input.scope, input.agentType);
  const tools: LoopTool[] = [];
  const capabilityTools = new Set<string>();
  const capabilityNames: string[] = [];
  const unsupportedTools: string[] = [];
  const capabilityIds: string[] = [];
  const firstSlice = new Set<string>(FIRST_SLICE_AGENT_TOOL_IDS);

  for (const toolId of input.allowedTools) {
    if (!definitions[toolId]) {
      unsupportedTools.push(toolId);
      continue;
    }
    if (firstSlice.has(toolId)) {
      capabilityIds.push(toolId);
      continue;
    }
    tools.push(toNativeLegacyTool(definitions[toolId]));
  }

  if (capabilityIds.length > 0) {
    const capability = createNativeCapabilityTools({
      deps: input.deps,
      scope: input.scope,
      ...(input.invocation ? { invocation: input.invocation } : {}),
      allowedTools: capabilityIds,
    });
    for (const tool of capability.tools) {
      tools.push(tool);
      capabilityTools.add(tool.name);
    }
    capabilityNames.push(...capability.capabilityNames);
    unsupportedTools.push(...capability.unsupportedTools);
  }

  return {
    tools,
    capabilityTools,
    capabilityNames: [...new Set(capabilityNames)].sort(),
    unsupportedTools: [...new Set(unsupportedTools)],
  };
}
