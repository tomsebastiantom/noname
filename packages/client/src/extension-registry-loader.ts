/**
 * Loading first-party extension modules for the boot manifest (EXT-12).
 *
 * Extracted from `catalog-loader.ts` for one reason: that module imports the module-federation runtime, so anything it exports is slow to load in a test and can
 * deadlock under a parallel suite. The rules here are ordinary and worth stating in tests — an unknown name is skipped, a module built against a different host API
 * is refused rather than half-wired, and one broken extension must not stop the others.
 *
 * The loaders and the expected host API are parameters, so the rules can be exercised with plain objects instead of the real extension packages.
 */

export interface ExtensionModule {
  /** String or number: the client's own constant is a string, a third-party module may publish a number. */
  hostApiVersion: string | number;
  registry: unknown;
  catalogOverrides?: readonly string[];
  handlers?: unknown;
  lifecycle?: { onLogin?: () => void };
}

export type ExtensionLoader = () => Promise<ExtensionModule>;

export interface LoadedExtensionRegistries<R = unknown, H = unknown> {
  registries: Array<{ name: string; registry: R; overrides?: readonly string[] }>;
  actionHandlerFactories: H[];
  lifecycles: Array<{ name: string; onLogin: () => void }>;
}

/**
 * Load each enabled extension, keeping what it contributes.
 *
 * A loader that throws, or that targets a different host API, is reported and skipped: extensions are additive, so one broken bundle must not take the storefront
 * down with it, and a half-wired module is the failure the host-API check exists to prevent (EXT-03).
 */
export async function loadExtensionRegistries<R = unknown, H = unknown>(
  extensions: readonly string[],
  loaders: Record<string, ExtensionLoader>,
  hostApiVersion: string | number,
): Promise<LoadedExtensionRegistries<R, H>> {
  const registries: Array<{ name: string; registry: R; overrides?: readonly string[] }> = [];
  const actionHandlerFactories: H[] = [];
  const lifecycles: Array<{ name: string; onLogin: () => void }> = [];

  for (const name of extensions) {
    const loader = loaders[name];
    if (!loader) continue;
    try {
      const mod = await loader();
      if (mod.hostApiVersion !== hostApiVersion) {
        throw new Error(
          `extension "${name}" targets host API ${mod.hostApiVersion}; this host provides ${hostApiVersion}`,
        );
      }
      registries.push({ name, registry: mod.registry as R, overrides: mod.catalogOverrides });
      if (mod.handlers) actionHandlerFactories.push(mod.handlers as H);
      if (mod.lifecycle?.onLogin) lifecycles.push({ name, onLogin: mod.lifecycle.onLogin });
    } catch (error) {
      console.error(`[catalog-loader] failed to load extension "${name}":`, error);
    }
  }

  return { registries, actionHandlerFactories, lifecycles };
}
