import type { PermissionName } from "@noname/auth";
import {
  type CapabilityApproval,
  type CapabilityContext,
  type CapabilityEffect,
  type CapabilityExposure,
  capabilityToolDescriptor,
} from "@noname/verticals";
import type { z } from "zod";
import type { CapabilityDeclaration, CapabilityHandler } from "../../capabilities";

/**
 * AR-B2: the one place a capability definition is shaped from its metadata, Zod schema and
 * handler.
 *
 * The per-tool domain modules export the metadata const and the handler; this helper builds the
 * declaration so the run-local catalogue and the metadata-only authority registry cannot drift
 * in metadata or in the published tool descriptor. `capabilityToolDescriptor` derives the JSON
 * schema from the same Zod schema the handler validates with, and the derived tool adapter reads
 * the description/schema back from the registered definition.
 */
export interface AgentCapabilityMetadata {
  name: string;
  kind: "query" | "command";
  permission: PermissionName;
  effect: CapabilityEffect;
  exposure: CapabilityExposure;
  approval: CapabilityApproval;
  description: string;
  /**
   * Per-run resource authorization, evaluated by the shared seam **before** command
   * idempotency. A closure over the run's deps (document storage, authorization port, agent
   * scope) is built by the capability factory; it must not be cached with a command result.
   */
  authorize?: (input: unknown, context: CapabilityContext) => Promise<boolean>;
}

export function agentCapabilityDeclaration(
  metadata: AgentCapabilityMetadata,
  schema: z.ZodType,
  handler: CapabilityHandler,
): CapabilityDeclaration {
  return {
    ...(metadata.authorize ? { authorize: metadata.authorize } : {}),
    kind: metadata.kind,
    permission: metadata.permission,
    effect: metadata.effect,
    exposure: metadata.exposure,
    approval: metadata.approval,
    tool: capabilityToolDescriptor(metadata.description, schema),
    handler,
  };
}
