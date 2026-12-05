import { PERMISSIONS, type PermissionKey, type PermissionName } from "@noname/auth";
import { z } from "zod";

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

export interface CapabilityDescriptor {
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
  options: Pick<CapabilityDescriptor, "extension" | "publicAccess" | "authorize" | "tool">,
): CapabilityDescriptor {
  return { handler, kind, permission, ...options };
}

export type { PermissionKey };
export { PERMISSIONS };
