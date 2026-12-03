import type { ComponentRegistry } from "@json-render/react";
import { loadRemote, registerRemotes } from "@module-federation/runtime";
import { verifyCatalogPack } from "@noname/auth";
import type { CatalogManifestRemote } from "@noname/documents";
import { type ExtensionActionHandlerFactory, extensionLoaders } from "@noname/extensions";
import { LOGIN_EVENT } from "./auth/session";
import { mergeRegistries, type NamedRegistry } from "./catalog-merge";
import { remotePacksFor } from "./catalog-remotes";
import { initMfRuntime } from "./mf-init";
import { registry as platformRegistry } from "./platform/registry";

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

async function loadExtensionRegistries(extensions: string[]): Promise<{
  registries: NamedRegistry[];
  actionHandlerFactories: ExtensionActionHandlerFactory[];
  lifecycles: Array<{ name: string; onLogin: () => void }>;
}> {
  const registries: NamedRegistry[] = [];
  const actionHandlerFactories: ExtensionActionHandlerFactory[] = [];
  const lifecycles: Array<{ name: string; onLogin: () => void }> = [];

  for (const name of extensions) {
    const loader = extensionLoaders[name];
    if (!loader) continue;
    try {
      const mod = await loader();
      // Refuse a module built against a host API we do not provide, instead of running it half-wired (EXT-03).
      if (mod.hostApiVersion !== HOST_API_VERSION) {
        throw new Error(
          `extension "${name}" targets host API ${mod.hostApiVersion}; this host provides ${HOST_API_VERSION}`,
        );
      }
      registries.push({ name, registry: mod.registry, overrides: mod.catalogOverrides });
      if (mod.handlers) actionHandlerFactories.push(mod.handlers);
      if (mod.lifecycle?.onLogin) {
        lifecycles.push({ name, onLogin: mod.lifecycle.onLogin });
      }
    } catch (err) {
      console.error(`[catalog-loader] failed to load extension "${name}":`, err);
    }
  }

  return { registries, actionHandlerFactories, lifecycles };
}

export async function loadCatalogs(manifest: TenantBootstrap): Promise<LoadedCatalogs> {
  const cacheKey = manifestCacheKey(manifest);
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
  } = await loadExtensionRegistries(manifest.extensions);
  const registries: NamedRegistry[] = [
    { name: "platform", registry: platformRegistry },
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
  const registry = merged.registry;
  catalogCache = { key: cacheKey, registry, actionHandlerFactories, lifecycles };
  return { registry, actionHandlerFactories };
}

/** Clear memoized catalog (tests or hot reload), including the lifecycle listeners it wired. */
export function resetCatalogCache(): void {
  catalogCache = null;
  disposeExtensionLifecycles();
}
