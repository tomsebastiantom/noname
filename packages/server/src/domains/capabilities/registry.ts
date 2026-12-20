import type { PermissionKey, PermissionName } from "@noname/auth";
import { PERMISSIONS } from "@noname/auth";
import { mcpToolDescriptorSchema } from "@noname/contracts/mcp";
import {
  CAPABILITY_APPROVALS,
  CAPABILITY_EFFECTS,
  CAPABILITY_EXPOSURES,
  type CapabilityApproval,
  type CapabilityContext,
  type CapabilityEffect,
  type CapabilityExposure,
  type CapabilityToolDescriptor,
  resolveCapabilityMetadata,
} from "@noname/verticals";
import { ConflictError, ContractError, ValidationError } from "../../kernel/errors/domain-error";

/**
 * The context type has one definition: `@noname/verticals` (RFC-CLEANUP-001). It is re-exported
 * here so the ~30 server importers keep their path while the copies cannot drift — the verticals
 * copy used to lack `clientAddress`, which silently hid the rate-limit path from typed handlers.
 */
export type { CapabilityContext };

export type CapabilityHandler = (input: unknown, context: CapabilityContext) => Promise<unknown>;
export type CapabilityKind = "command" | "query";

export interface CapabilityPolicy {
  kind: CapabilityKind;
  permission?: PermissionName;
  /** Named extension required to be installed for the context organization. */
  extension?: string;
  /** Public access still requires server validation of the publishable key. */
  publicAccess?: "publishable-key";
  /** Resource-level check that must run before command idempotency replay. */
  authorize?: (input: unknown, context: CapabilityContext) => Promise<boolean>;
  /**
   * Agent-facing metadata (AR-B1). Optional declarations; the registry resolves the defaults at
   * registration so `definition()` always exposes concrete values.
   */
  effect?: CapabilityEffect;
  exposure?: CapabilityExposure;
  approval?: CapabilityApproval;
}

export interface CapabilityDefinition extends CapabilityPolicy {
  handler: CapabilityHandler;
  effect: CapabilityEffect;
  exposure: CapabilityExposure;
  approval: CapabilityApproval;
  /**
   * The capability's agent-facing presentation (F3). The type is the capability contract's, not the
   * MCP module's; the registry validates the declared value against the MCP wire schema at boot, so
   * a malformed schema fails registration instead of the first `tools/list`.
   */
  tool?: CapabilityToolDescriptor;
}

/** The un-normalised form a caller registers; every metadata field is optional. */
export type CapabilityDeclaration = CapabilityPolicy & {
  handler: CapabilityHandler;
  tool?: CapabilityToolDescriptor;
};

export type CapabilityRegistration = CapabilityHandler | CapabilityDeclaration;

export interface CapabilityRegistry {
  register(name: string, registration: CapabilityRegistration): void;
  resolve(name: string): CapabilityHandler | undefined;
  definition(name: string): CapabilityDefinition | undefined;
  names(): string[];
}

function normalizeRegistration(
  name: string,
  registration: CapabilityRegistration,
): CapabilityDefinition {
  if (typeof registration === "function") {
    // Legacy handlers retain the old runtime policy until they opt into metadata.
    return {
      handler: registration,
      kind: "command",
      permission: PERMISSIONS.STOREFRONT_VIEW,
      ...resolveCapabilityMetadata({ kind: "command" }),
    };
  }
  // A malformed tool descriptor is a boot error, not a request-time 500: the tool list is derived
  // from this definition, so its shape (and the two JSON Schema fields a client relies on) is
  // checked where every capability is registered, and the error names the capability.
  const definition: CapabilityDefinition = {
    ...registration,
    ...resolveCapabilityMetadata(registration),
  };
  const declaredMetadata: ReadonlyArray<[string, readonly string[], string]> = [
    ["effect", CAPABILITY_EFFECTS, definition.effect],
    ["exposure", CAPABILITY_EXPOSURES, definition.exposure],
    ["approval", CAPABILITY_APPROVALS, definition.approval],
  ];
  for (const [field, allowed, value] of declaredMetadata) {
    if (!allowed.includes(value)) {
      throw new ValidationError(field, `capability ${name}: unknown ${field} "${value}"`);
    }
  }
  if (definition.tool !== undefined) {
    const parsed = mcpToolDescriptorSchema.safeParse(definition.tool);
    if (!parsed.success) {
      throw new ValidationError("tool", `capability ${name}: invalid tool descriptor`);
    }
    const properties = parsed.data.inputSchema.properties;
    if (
      properties !== undefined &&
      (typeof properties !== "object" || properties === null || Array.isArray(properties))
    ) {
      throw new ValidationError(
        "tool",
        `capability ${name}: inputSchema.properties must be an object`,
      );
    }
    const required = parsed.data.inputSchema.required;
    if (
      required !== undefined &&
      (!Array.isArray(required) || required.some((field) => typeof field !== "string"))
    ) {
      throw new ValidationError(
        "tool",
        `capability ${name}: inputSchema.required must be an array of property names`,
      );
    }
    definition.tool = parsed.data;
  }
  return definition;
}

export interface CapabilityEntry {
  name: string;
  registration: CapabilityRegistration;
}

/**
 * Entries rather than a record, so a duplicate is a value this code can reject (VER-04).
 *
 * With a `Record` the duplicate never arrived: the object literal had already dropped the first one, and no check could have seen it. The finding's target is a
 * `VerticalManifest[]` boundary; this is the same guarantee at the registry's own edge.
 */
export function createCapabilityRegistry(
  entries: readonly CapabilityEntry[] = [],
): CapabilityRegistry {
  const registered = new Map<string, CapabilityDefinition>();
  for (const entry of entries) {
    const name = normalizeCapabilityName(entry.name);
    if (registered.has(name)) throw new ConflictError(`Capability already registered: ${name}`);
    registered.set(name, normalizeRegistration(name, entry.registration));
  }
  const entriesByName = registered;
  return {
    register(name, registration) {
      const normalized = normalizeCapabilityName(name);
      if (entriesByName.has(normalized))
        throw new ConflictError(`Capability already registered: ${normalized}`);
      entriesByName.set(normalized, normalizeRegistration(normalized, registration));
    },
    resolve(name) {
      return entriesByName.get(normalizeCapabilityName(name))?.handler;
    },
    definition(name) {
      return entriesByName.get(normalizeCapabilityName(name));
    },
    names() {
      return [...entriesByName.keys()].sort();
    },
  };
}

/**
 * A read-only view over two registries, used to derive a run's authority snapshot from the
 * global catalogue plus an internal-only agent catalogue (AR-B2).
 *
 * The combined view is deliberately **not** a way to expose internal capabilities: it is only
 * passed to `capabilityRunAuthority`, never to the HTTP or MCP routes. Registering through it
 * is refused so a caller cannot turn the authority view back into a transport catalogue.
 */
export function combineCapabilityRegistries(
  primary: CapabilityRegistry,
  secondary: CapabilityRegistry,
): CapabilityRegistry {
  const primaryNames = primary.names();
  const secondaryNames = new Set(secondary.names());
  for (const name of primaryNames) {
    if (secondaryNames.has(name))
      throw new ConflictError(`Capability registered in both combined registries: ${name}`);
  }
  const owners = new Map<string, CapabilityRegistry>();
  for (const name of primaryNames) owners.set(name, primary);
  for (const name of secondaryNames) owners.set(name, secondary);
  const names = [...owners.keys()].sort();
  const ownerOf = (name: string) => owners.get(normalizeCapabilityName(name));
  return {
    register() {
      throw new ContractError("combined capability registry (read-only authority view)", [
        "register on a transport registry instead",
      ]);
    },
    resolve(name) {
      return ownerOf(name)?.resolve(name);
    },
    definition(name) {
      return ownerOf(name)?.definition(name);
    },
    names() {
      return [...names];
    },
  };
}

/** A contribution record as entries. The record cannot express a duplicate, which is why the registry takes entries instead (VER-04). */
export function capabilityEntries(
  contributions: Record<string, CapabilityRegistration>,
): CapabilityEntry[] {
  return Object.entries(contributions).map(([name, registration]) => ({ name, registration }));
}

export function normalizeCapabilityName(name: string): string {
  const normalized = name.trim().toLowerCase();
  if (!/^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/.test(normalized)) {
    throw new ValidationError("name", "Capability name must use namespace.action format");
  }
  return normalized;
}

export type { PermissionKey };
export { PERMISSIONS };
