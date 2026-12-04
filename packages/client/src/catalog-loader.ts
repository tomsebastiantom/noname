import type { ComponentRegistry } from "@json-render/react";
import { loadRemote, registerRemotes } from "@module-federation/runtime";
import { verifyCatalogPack } from "@noname/auth";
import type { CatalogManifestRemote } from "@noname/documents";
import { type ExtensionActionHandlerFactory, extensionLoaders } from "@noname/extensions";
import { LOGIN_EVENT } from "./auth/session";
import { mergeRegistries, type NamedRegistry } from "./catalog-merge";
import { remotePacksFor } from "./catalog-remotes";
import { type ExtensionLoader, loadExtensionRegistries } from "./extension-registry-loader";
import { initMfRuntime } from "./mf-init";
import { dedupedParseReporter, withParsedProps } from "./platform/parsed-props";
import { type PlatformSurface, storefrontRegistry } from "./platform/registry";

export interface TenantBootstrap {
  platform: { version: string; hash: string };
  /** Built-in extensions to merge (e.g. "commerce"). Loaded via code-split imports. */
  extensions: string[];
  /** Publishable key for anonymous storefront access. Public by design. */
  publishableKey: string | null;
  private?: CatalogManifestRemote;
}

export interface LoadedCatalogs {
  registry: ComponentRegistry;
  actionHandlerFactories: ExtensionActionHandlerFactory[];
}

let catalogCache: {
  key: string;
  registry: ComponentRegistry;
  actionHandlerFactories: ExtensionActionHandlerFactory[];
  lifecycles: Array<{ name: string; onLogin: () => void }>;
} | null = null;

/**
 * The platform registry for one surface (CLI-05).
 *
 * The storefront's is the module-level singleton, so nothing admin can be reached from it statically. The admin set is a
 * dynamic import: a storefront boot never evaluates it, and an admin/account route pays for it once.
 */
export async function platformRegistryFor(surface: PlatformSurface): Promise<ComponentRegistry> {
  if (surface === "storefront") return storefrontRegistry;
  const { adminRegistry } = await import("./platform/admin-registry");
  return adminRegistry;
}

/** Stable fingerprint for bootstrap change detection (admin soft-nav refresh). */
export function manifestFingerprint(manifest: TenantBootstrap): string {
  return manifestCacheKey(manifest);
}

function manifestCacheKey(manifest: TenantBootstrap): string {
  const parts = [manifest.platform.hash];
  for (const ext of manifest.extensions) {
    parts.push(`ext:${ext}`);
  }
  if (manifest.private) {
    // Include the release id/version so a pointer move invalidates the client cache even when the hash is reused.
    parts.push(`${manifest.private.name}:${manifest.private.hash}:${manifest.private.version}`);
  }
  return parts.join("|");
}

/**
 * Load a single remote's catalog registry. Isolated in its own try/catch so
 * one broken/unreachable remote (e.g. a marketplace extension) can't crash
 * the entire storefront load — it's simply omitted from the merged registry.
 */
async function loadRemoteRegistry(
  name: string,
  url: string,
  shareScope: string,
): Promise<ComponentRegistry | null> {
  try {
    registerRemotes([{ name, entry: url, shareScope }]);
    const mod = await loadRemote<{ registry: ComponentRegistry }>(`${name}/catalog`);
    return mod?.registry ?? null;
  } catch (err) {
    console.error(`[catalog-loader] failed to load remote "${name}" from ${url}:`, err);
    return null;
  }
}

/**
 * Extensions whose lifecycle hooks are wired, with the teardown that removes each listener.
 *
 * This was a `Set<string>` plus a bare `addEventListener`, so a listener outlived every consumer and
 * `resetCatalogCache` could not undo it (EXT-05).
 */
const wiredLifecycle = new Map<string, () => void>();

/** The deployment's trusted pack-signing key (SPKI base64) from the boot document, if configured. */
function pinnedPackKey(): string | null {
  const value = (window as unknown as { __NONAME_PACK_PUBLIC_KEY__?: unknown })
    .__NONAME_PACK_PUBLIC_KEY__;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The host API generation this client provides; an extension must declare it (EXT-03). */
export const HOST_API_VERSION = "1";

/**
 * Platform-owned wiring for extension lifecycle callbacks. Domains declare
 * (`ExtensionLifecycle`), the loader subscribes once — no window code in domains.
 */
/**
 * Wire each extension's `onLogin` once and keep the matching remover.
 *
 * Idempotent across catalog reloads, and reversible: `disposeExtensionLifecycles` removes exactly the listeners
 * this module added.
 */
export function wireExtensionLifecycles(
  lifecycles: ReadonlyArray<{ name: string; onLogin: () => void }>,
): void {
  if (typeof window === "undefined") return;
  for (const { name, onLogin } of lifecycles) {
    if (wiredLifecycle.has(name)) continue;
    const handler = () => onLogin();
    window.addEventListener(LOGIN_EVENT, handler);
    wiredLifecycle.set(name, () => window.removeEventListener(LOGIN_EVENT, handler));
  }
}

/** Remove every lifecycle listener this module wired. */
export function disposeExtensionLifecycles(): void {
  if (typeof window === "undefined") {
    wiredLifecycle.clear();
    return;
  }
  for (const teardown of wiredLifecycle.values()) teardown();
  wiredLifecycle.clear();
}

export async function loadCatalogs(
  manifest: TenantBootstrap,
  surface: PlatformSurface,
): Promise<LoadedCatalogs> {
  // The surface is part of the key: the same deployment composes a different platform registry per surface, and
  // returning the storefront's registry to an admin panel would blank every admin block (CLI-05).
  const cacheKey = `${manifestCacheKey(manifest)}|surface:${surface}`;
  if (catalogCache?.key === cacheKey) {
    for (const lifecycle of catalogCache.lifecycles) {
      wireExtensionLifecycles([lifecycle]);
    }
    return {
      registry: catalogCache.registry,
      actionHandlerFactories: catalogCache.actionHandlerFactories,
    };
  }

  initMfRuntime();

  const {
    registries: extensionRegistries,
    actionHandlerFactories,
    lifecycles,
  } = await loadExtensionRegistries<ComponentRegistry, ExtensionActionHandlerFactory>(
    manifest.extensions,
    // The extension packages type their loaders against their own module shape; the loader only needs the host-API number, the registry and the optional hooks.
    extensionLoaders as unknown as Record<string, ExtensionLoader>,
    HOST_API_VERSION,
  );
  const registries: NamedRegistry[] = [
    { name: "platform", registry: await platformRegistryFor(surface) },
    ...extensionRegistries,
  ];

  // EXT-01: the rule lives in ./catalog-remotes so it is testable without booting this module graph; today it yields nothing.
  for (const pack of remotePacksFor(manifest)) {
    const { name, url } = pack;
    // Integrity before execution: a pack that is not signed by the trusted key is not registered at all (EXT-02).
    const integrity = await verifyCatalogPack(pack, pinnedPackKey());
    if (!integrity.ok) {
      console.error(
        `[catalog-loader] pack.integrity_failed (${integrity.reason}); refusing to load "${name}"`,
      );
    } else {
      const registry = await loadRemoteRegistry(name, url, name);
      if (registry) registries.push({ name, registry });
    }
  }

  wireExtensionLifecycles(lifecycles);

  const merged = mergeRegistries(registries);
  for (const conflict of merged.conflicts) {
    console.error(
      `[catalog-loader] component "${conflict.key}" from ${conflict.ignoredFrom} conflicts with ${conflict.keptFrom}; keeping ${conflict.keptFrom}. Declare it in catalogOverrides to replace it.`,
    );
  }
  // CAT-06: extension components go through the same parser as the platform's, so a defaulted prop behaves identically wherever the block came from.
  const registry = withParsedProps(
    merged.registry as unknown as Record<string, (context: never) => unknown>,
    dedupedParseReporter(),
  ) as unknown as typeof merged.registry;
  catalogCache = { key: cacheKey, registry, actionHandlerFactories, lifecycles };
  return { registry, actionHandlerFactories };
}

/** Clear memoized catalog (tests or hot reload), including the lifecycle listeners it wired. */
export function resetCatalogCache(): void {
  catalogCache = null;
  disposeExtensionLifecycles();
}
