import { isPermissionKey, PERMISSIONS, type PermissionKey } from "./permissions";

/**
 * Vertical-contributed permission vocabulary (VER-03 item 7, RFC-VERTICAL-PERMISSIONS).
 *
 * A vertical declares its permission names and its role bundles in a static manifest. This module
 * validates every declaration once, at boot, and keeps the authoritative record of which vertical
 * owns which name. The kernel vocabulary stays a closed union: `PermissionKey` never gains a member
 * at runtime, and a vertical key is a separate name that only a registered manifest introduces.
 *
 * Declaration is a name registration, never a grant. Grants stay roles -> Keto/ZITADEL, resolved per
 * request; the manifest only says "this name exists and belongs to me", which is what makes a typo
 * loud and cross-vertical impersonation impossible.
 *
 * An invalid manifest aborts startup: it is a deployment error, not a runtime surprise.
 */

/** A permission name owned by one vertical: `<vertical id>:<name>`. */
export type VerticalPermissionKey = `${string}:${string}`;

/** A name a projection rule or a capability may require: kernel permission or vertical declaration. */
export type PermissionName = PermissionKey | VerticalPermissionKey;

/** One permission a vertical declares, with the sentence a reviewer reads instead of guessing. */
export type VerticalPermission = {
  readonly key: VerticalPermissionKey;
  readonly description: string;
};

/** What one vertical declares, statically. Write it `as const satisfies VerticalManifest`. */
export type VerticalManifest = {
  readonly id: string;
  readonly permissions: readonly VerticalPermission[];
  /** Role key -> the permissions it grants. Every declared permission needs at least one role. */
  readonly roles: Readonly<Record<string, readonly VerticalPermissionKey[]>>;
};

/**
 * The rule an invalid manifest was rejected by. The rule name is part of the error message, so a
 * failing boot names the vertical, the key and the rule in one line.
 */
export type VerticalManifestRule =
  | "manifest-id"
  | "duplicate-vertical"
  | "duplicate-key"
  | "vertical-collision"
  | "namespace"
  | "core-collision"
  | "role-namespace"
  | "undeclared-permission"
  | "ungranted-permission";

/** Raised for every invalid declaration; never swallowed, because startup must fail closed. */
export class VerticalManifestError extends Error {
  readonly rule: VerticalManifestRule;
  readonly verticalId: string;
  readonly key: string;

  constructor(rule: VerticalManifestRule, verticalId: string, key: string, detail: string) {
    super(`vertical manifest "${verticalId}" rejected key "${key}" (${rule}): ${detail}`);
    this.name = "VerticalManifestError";
    this.rule = rule;
    this.verticalId = verticalId;
    this.key = key;
  }
}

/** A vertical id is the namespace every key it declares must live in, so it cannot hold a colon. */
const VERTICAL_ID = /^[a-z][a-z0-9_]*$/;
/** The local part of a key or role name. No uppercase, no second colon, no path characters. */
const NAMED_LOCAL_PART = /^[a-z0-9_]+$/;

function isNamespaced(verticalId: string, name: string): boolean {
  const prefix = `${verticalId}:`;
  return name.startsWith(prefix) && NAMED_LOCAL_PART.test(name.slice(prefix.length));
}

/** vertical id -> the manifest registered under it. The registry is per process, populated at boot. */
const manifests = new Map<string, VerticalManifest>();

/** declared key -> the vertical that owns it. This map *is* the ownership record the RFC asks for. */
const owners = new Map<string, string>();

/** The vertical that declared a permission name, or `undefined` when no manifest owns it. */
export function verticalPermissionOwner(key: string): string | undefined {
  return owners.get(key);
}

/**
 * Validate and register one vertical's manifest; returns the registered manifest.
 *
 * Called once per vertical during composition, before the server accepts traffic. Re-registering the
 * identical manifest object is a no-op (a test or a re-entered composition path cannot fail spuriously);
 * a *different* manifest claiming a registered id is rejected, because two declarations for one
 * vertical id is the ambiguity the manifest exists to remove.
 */
export function registerVerticalManifest(
  manifest: VerticalManifest,
  corePermissions: Iterable<string> = Object.values(PERMISSIONS),
): VerticalManifest {
  const existing = manifests.get(manifest.id);
  if (existing === manifest) return existing;
  if (existing) {
    throw new VerticalManifestError(
      "duplicate-vertical",
      manifest.id,
      manifest.id,
      "this vertical id is already registered with a different manifest",
    );
  }
  if (!VERTICAL_ID.test(manifest.id)) {
    throw new VerticalManifestError(
      "manifest-id",
      manifest.id,
      manifest.id,
      "a vertical id must match /^[a-z][a-z0-9_]*$/ because it is the namespace of every key it declares",
    );
  }

  const core = new Set<string>(corePermissions);
  const declared = new Map<string, VerticalPermission>();

  for (const permission of manifest.permissions) {
    const { key } = permission;
    if (declared.has(key)) {
      throw new VerticalManifestError(
        "duplicate-key",
        manifest.id,
        key,
        "this key is declared twice by the same manifest",
      );
    }
    // Another vertical's key outranks the namespace rule: the stronger fact is that someone else
    // owns the name, and the error should say so instead of blaming this vertical's spelling.
    const owner = owners.get(key);
    if (owner !== undefined) {
      throw new VerticalManifestError(
        "vertical-collision",
        manifest.id,
        key,
        `the key is already owned by vertical "${owner}"`,
      );
    }
    if (!isNamespaced(manifest.id, key)) {
      throw new VerticalManifestError(
        "namespace",
        manifest.id,
        key,
        `a vertical may only declare keys in its own namespace ("${manifest.id}:" prefix, lowercase)`,
      );
    }
    if (core.has(key)) {
      throw new VerticalManifestError(
        "core-collision",
        manifest.id,
        key,
        "the key collides with a core permission; a vertical may not shadow the kernel vocabulary",
      );
    }
    declared.set(key, permission);
  }

  const granted = new Set<string>();
  for (const [role, permissions] of Object.entries(manifest.roles)) {
    if (!isNamespaced(manifest.id, role)) {
      throw new VerticalManifestError(
        "role-namespace",
        manifest.id,
        role,
        `a role key must be prefixed with the vertical id ("${manifest.id}:") like the permissions it grants`,
      );
    }
    for (const permission of permissions) {
      if (!declared.has(permission)) {
        const owner = owners.get(permission);
        throw new VerticalManifestError(
          "undeclared-permission",
          manifest.id,
          permission,
          owner === undefined
            ? `role "${role}" grants a permission this manifest does not declare`
            : `role "${role}" grants a permission owned by vertical "${owner}"`,
        );
      }
      granted.add(permission);
    }
  }

  for (const key of declared.keys()) {
    if (!granted.has(key)) {
      throw new VerticalManifestError(
        "ungranted-permission",
        manifest.id,
        key,
        "no role grants this declared permission, so it is dead vocabulary",
      );
    }
  }

  manifests.set(manifest.id, manifest);
  for (const key of declared.keys()) owners.set(key, manifest.id);
  return manifest;
}

/**
 * Role -> permissions for every registered vertical: the seed, derived from the manifests rather
 * than hand-written, so a declared role bundle cannot drift from the name table.
 */
export function registeredVerticalRolePermissions(): Readonly<
  Record<string, readonly VerticalPermissionKey[]>
> {
  const out: Record<string, readonly VerticalPermissionKey[]> = {};
  for (const manifest of manifests.values()) {
    for (const [role, permissions] of Object.entries(manifest.roles)) {
      out[role] = permissions;
    }
  }
  return out;
}

/**
 * The vertical permissions a set of role keys grants.
 *
 * This is the only path from a role key to a vertical permission: the seed is the registered
 * manifests, so a JWT carrying `commerce:viewer` resolves to the keys the commerce manifest declares
 * and to nothing else. Empty until a manifest registers, which is why registration happens at boot
 * before the first request.
 */
export function verticalPermissionsForRoleKeys(
  roleKeys: Iterable<string>,
): VerticalPermissionKey[] {
  const seed = registeredVerticalRolePermissions();
  const out = new Set<VerticalPermissionKey>();
  for (const role of roleKeys) {
    for (const permission of seed[role] ?? []) out.add(permission);
  }
  return [...out];
}

/** Whether a name is part of the closed vocabulary: a kernel permission or a declared vertical key. */
export function isKnownPermission(value: string): value is PermissionName {
  return isPermissionKey(value) || owners.has(value);
}

/**
 * Is this role key declared by a registered vertical? Declaration is not a grant: this only says the name exists and belongs to a vertical, which is what a tenant
 * admin needs in order to hand it to a person (VER-03's UI gap).
 */
export function isVerticalRole(key: string): boolean {
  for (const vertical of manifests.values()) {
    if (Object.hasOwn(vertical.roles, key)) return true;
  }
  return false;
}

/** The vertical that owns a role key, for error messages that name an owner rather than saying "unknown". */
export function verticalRoleOwner(key: string): string | undefined {
  for (const vertical of manifests.values()) {
    if (Object.hasOwn(vertical.roles, key)) return vertical.id;
  }
  return undefined;
}
