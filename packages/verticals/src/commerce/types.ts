import { PERMISSIONS, type PermissionKey, type PermissionName } from "@noname/auth";
import { z } from "zod";

/** The surface a capability invocation is executing on (AR-B1). */
export const CAPABILITY_CHANNELS = ["internal", "mcp", "http"] as const;
export type CapabilityChannel = (typeof CAPABILITY_CHANNELS)[number];

/** How a capability changes state: read, a proposal a human must accept, or a direct apply. */
export const CAPABILITY_EFFECTS = ["read", "propose", "apply"] as const;
export type CapabilityEffect = (typeof CAPABILITY_EFFECTS)[number];

/** Which audience may see/call the capability. Internal is the trusted server surface. */
export const CAPABILITY_EXPOSURES = ["internal", "external", "public"] as const;
export type CapabilityExposure = (typeof CAPABILITY_EXPOSURES)[number];

/** Whether invoking the capability needs a human approval before its effect lands. */
export const CAPABILITY_APPROVALS = ["none", "human"] as const;
export type CapabilityApproval = (typeof CAPABILITY_APPROVALS)[number];

export type CapabilityAgentKind = "internal" | "external";

export interface CapabilityAgentIdentity {
  kind: CapabilityAgentKind;
  id?: string;
}

/**
 * Who is acting for one capability invocation (AR-B1).
 *
 * `userId` is the delegating human; `public` marks an anonymous publishable-key caller; `agent` is
 * the internal/external agent identity (or external connection when `kind: "external"`). `grantId`
 * and `scopes` are only meaningful for an explicit grant (B3); `channel` is the surface the run is
 * executing on. The same record is recorded by the audit sink and passed to handlers.
 */
export interface CapabilityActor {
  userId?: string;
  public?: boolean;
  agent?: CapabilityAgentIdentity;
  grantId?: string;
  scopes?: readonly string[];
  channel: CapabilityChannel;
}

/** The run-tree position of an internal invocation (AR-A1/AR-B1). */
export interface CapabilityRun {
  runId: string;
  rootRunId: string;
  parentRunId?: string;
  depth: number;
}

/** Optional capability metadata (B1); the registry resolves defaults at registration. */
export interface CapabilityMetadata {
  effect?: CapabilityEffect;
  exposure?: CapabilityExposure;
  approval?: CapabilityApproval;
}

export interface ResolvedCapabilityMetadata {
  effect: CapabilityEffect;
  exposure: CapabilityExposure;
  approval: CapabilityApproval;
}

/**
 * Resolve the metadata defaults without changing existing definitions.
 *
 * A query is a read and a command applies unless it declares otherwise; a public-access capability
 * is public, every other existing capability is external (it is already exposed over HTTP/MCP);
 * no existing capability had an approval gate. Explicit declarations always win.
 */
export function resolveCapabilityMetadata(
  input: {
    kind: "command" | "query";
    publicAccess?: "publishable-key";
  } & CapabilityMetadata,
): ResolvedCapabilityMetadata {
  return {
    effect: input.effect ?? (input.kind === "query" ? "read" : "apply"),
    exposure: input.exposure ?? (input.publicAccess ? "public" : "external"),
    approval: input.approval ?? "none",
  };
}

/**
 * The canonical capability execution context (RFC-CLEANUP-001). `@noname/verticals` owns the
 * capability contract — handlers and descriptors — so the context lives here and the server imports
 * it rather than declaring a second, thinner copy.
 *
 * `clientAddress` is the edge-asserted caller address, present only for anonymous callers. It is for
 * rate limiting and spam correlation, never identity: handlers must hash it (with the org as salt)
 * before storing, and the raw value must not reach a row.
 */
export interface CapabilityContext {
  orgId: string;
  actorId?: string;
  requestId: string;
  idempotencyKey: string;
  clientAddress?: string;
  /**
   * The prepared actor for this invocation (AR-B1). Optional on the shared type so legacy handler
   * callers and tests keep compiling; every server invocation (HTTP, MCP, internal run) populates it.
   */
  actor?: CapabilityActor;
  /** The run this invocation belongs to (AR-B1). Present for internal agent/workflow calls. */
  run?: CapabilityRun;
}

export type CapabilityHandler = (input: unknown, context: CapabilityContext) => Promise<unknown>;

/**
 * How a capability presents itself to an agent (F3), independent of any one transport.
 *
 * Deliberately *not* named after MCP: a capability is a capability whether a browser action, an HTTP
 * route or an MCP client calls it. The MCP wire contract (`@noname/contracts/mcp`) validates this
 * shape structurally, so the capability layer never imports a transport module.
 *
 * The tool *name* is not here: it is the registry key, so a surface can never offer a name that
 * differs from the capability.
 */
export interface CapabilityToolDescriptor {
  description?: string;
  /** JSON Schema 2020-12 for the arguments; `toJSONSchema` output with the dialect URI removed. */
  inputSchema: Record<string, unknown>;
}

/**
 * Build a tool descriptor from the same Zod object the handler parses.
 *
 * One rule in one place: the published schema and the runtime validation cannot drift because the
 * schema is generated from the validator (the pattern `domains/workflows/capabilities.ts` uses for
 * step parameters). `$schema` is dropped — a tool describes its arguments, and repeating the dialect
 * URI in every tool is noise the transports do not need.
 */
export function capabilityToolDescriptor(
  description: string,
  schema: z.ZodType,
): CapabilityToolDescriptor {
  const json = z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
  const { $schema: _dialect, ...inputSchema } = json;
  return { description, inputSchema };
}

export interface CapabilityDescriptor extends CapabilityMetadata {
  handler: CapabilityHandler;
  kind: "command" | "query";
  /**
   * The capability's permission: a core `PermissionKey` or a key this vertical declared in its
   * manifest (VER-03 item 7). The manifest is validated at boot, so the name is known before a
   * capability can be called.
   */
  permission: PermissionName;
  extension: string;
  publicAccess?: "publishable-key";
  authorize?: (input: unknown, context: CapabilityContext) => Promise<boolean>;
  /**
   * The capability's agent-facing presentation. A capability that does not declare this is still
   * exposed by the MCP surface with the generic object schema, but it loses the precise argument
   * description; the registry validates whatever is declared at registration time.
   */
  tool?: CapabilityToolDescriptor;
}

export function capabilityDescriptor(
  handler: CapabilityHandler,
  kind: CapabilityDescriptor["kind"],
  permission: PermissionName,
  options: Pick<
    CapabilityDescriptor,
    "extension" | "publicAccess" | "authorize" | "tool" | keyof CapabilityMetadata
  >,
): CapabilityDescriptor {
  return { handler, kind, permission, ...options };
}

export type { PermissionKey };
export { PERMISSIONS };
