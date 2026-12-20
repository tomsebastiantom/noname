import type { CapabilityActor } from "@noname/verticals";
import { noteSwallowed } from "../../platform/swallowed";
import type { CapabilityDefinition, CapabilityRegistry } from "../capabilities/registry";
import { capabilityExposuresForChannel } from "../capabilities/run-authority";
import type { ResolvedExternalConnection } from "./types";

/** The actor record every MCP capability invocation carries for a connection (AR-B3). */
export function externalActorForConnection(
  connection: Pick<ResolvedExternalConnection, "id" | "userId">,
): CapabilityActor {
  return {
    userId: connection.userId,
    agent: { kind: "external", id: connection.id },
    grantId: connection.id,
    channel: "mcp",
  };
}

export function isExternallyExposed(definition: Pick<CapabilityDefinition, "exposure">): boolean {
  return capabilityExposuresForChannel("mcp").includes(definition.exposure);
}

export type ExternalCapabilityDenial = {
  allowed: false;
  status: 400 | 403 | 404 | 503;
  message: string;
  reason: string;
};

export type ExternalCapabilityDecision =
  | { allowed: true; definition: CapabilityDefinition }
  | ExternalCapabilityDenial;

async function extensionAvailable(
  definition: CapabilityDefinition,
  orgId: string,
  isExtensionInstalled: ((orgId: string, extension: string) => Promise<boolean>) | undefined,
): Promise<boolean> {
  if (!definition.extension) return true;
  if (!isExtensionInstalled) return false;
  try {
    return await isExtensionInstalled(orgId, definition.extension);
  } catch (cause) {
    noteSwallowed("external-connections.authority#extension", cause);
    return false;
  }
}

/**
 * Effective external authority for one call: the capability must exist in the transport registry, be explicitly
 * granted to this connection, be exposed to MCP (never `internal`), require a permission the user currently holds,
 * and be enabled for the org. The shared invocation seam re-checks the stored run snapshot, live user permission,
 * extension and resource `authorize`; this check is the connection-specific and transport-exposure gate.
 */
export async function checkExternalCapability(input: {
  registry: CapabilityRegistry;
  connection: Pick<ResolvedExternalConnection, "grants">;
  orgId: string;
  capability: string;
  permissions: readonly string[];
  isExtensionInstalled?: (orgId: string, extension: string) => Promise<boolean>;
}): Promise<ExternalCapabilityDecision> {
  let definition: CapabilityDefinition | undefined;
  let malformed = false;
  try {
    definition = input.registry.definition(input.capability);
  } catch (cause) {
    // A malformed capability name is an invalid tool, not a 500: keep this resolution total so the MCP route can
    // answer it as a JSON-RPC invalid-params error (the shared invocation seam maps the same case to 400).
    noteSwallowed("external-connections.authority#name", cause);
    malformed = true;
    definition = undefined;
  }
  if (!definition) {
    return {
      allowed: false,
      status: malformed ? 400 : 404,
      message: malformed ? "Invalid capability" : "Capability not found",
      reason: malformed ? "invalid capability name" : "unknown capability",
    };
  }
  if (!input.connection.grants.includes(input.capability)) {
    return {
      allowed: false,
      status: 403,
      message: "Forbidden",
      reason: "capability is not granted to this connection",
    };
  }
  if (!isExternallyExposed(definition)) {
    return {
      allowed: false,
      status: 403,
      message: "Forbidden",
      reason: "capability is not exposed to MCP",
    };
  }
  if (!definition.permission) {
    return {
      allowed: false,
      status: 403,
      message: "Capability policy is incomplete",
      reason: "capability policy is incomplete",
    };
  }
  if (!input.permissions.includes(definition.permission)) {
    return {
      allowed: false,
      status: 403,
      message: "Forbidden",
      reason: "permission denied",
    };
  }
  if (!(await extensionAvailable(definition, input.orgId, input.isExtensionInstalled))) {
    return {
      allowed: false,
      status: 403,
      message: "Capability is unavailable",
      reason: "extension is not installed",
    };
  }
  return { allowed: true, definition };
}

/** Names `tools/list` may offer for this connection: the same intersection as a call, in registry order. */
export async function externallyVisibleCapabilities(input: {
  registry: CapabilityRegistry;
  connection: Pick<ResolvedExternalConnection, "grants">;
  orgId: string;
  permissions: readonly string[];
  isExtensionInstalled?: (orgId: string, extension: string) => Promise<boolean>;
}): Promise<string[]> {
  const granted = new Set(input.connection.grants);
  const names: string[] = [];
  for (const name of input.registry.names()) {
    if (!granted.has(name)) continue;
    const decision = await checkExternalCapability({ ...input, capability: name });
    if (decision.allowed) names.push(name);
  }
  return names;
}
