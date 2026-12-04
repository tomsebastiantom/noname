import { PERMISSIONS, type PermissionKey, type PermissionName } from "@noname/auth";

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
}

export function capabilityDescriptor(
  handler: CapabilityHandler,
  kind: CapabilityDescriptor["kind"],
  permission: PermissionName,
  options: Pick<CapabilityDescriptor, "extension" | "publicAccess" | "authorize">,
): CapabilityDescriptor {
  return { handler, kind, permission, ...options };
}

export type { PermissionKey };
export { PERMISSIONS };
