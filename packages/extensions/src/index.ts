import type { ComponentRegistry, DefineRegistryResult } from "@json-render/react";

export type ExtensionActionHandlerFactory = DefineRegistryResult["handlers"];

/**
 * Platform-owned lifecycle surface for extensions. The loader (platform)
 * subscribes these once per loaded extension — domains only declare
 * callbacks, never touch window events themselves.
 */
export interface ExtensionLifecycle {
  /** Runs on fresh login (platform fires `noname:login` when a completed login sets the session cookie). */
  onLogin?: () => void;
}

export interface ExtensionModule {
  registry: ComponentRegistry;
  /**
   * Version of the host API this extension was built against. A host that does not support it must refuse to load
   * the extension rather than run it half-wired.
   */
  hostApiVersion: string;
  /**
   * Permissions this extension asks the host to enforce. Declared, never inferred: "what may this extension do?"
   * now has an answer in code (EXT-03).
   */
  permissions: readonly string[];
  handlers?: ExtensionActionHandlerFactory;
  componentSchemas?: Record<string, unknown>;
  actionSchemas?: Record<string, unknown>;
  lifecycle?: ExtensionLifecycle;
  /**
   * Catalog component keys this extension intentionally replaces (declared precedence, not last-writer-wins).
   */
  catalogOverrides?: readonly string[];
}

export type ExtensionLoader = () => Promise<ExtensionModule>;

/** Built-in extensions. Client merges only those listed in org manifest. */
export const extensionLoaders: Record<string, ExtensionLoader> = {
  commerce: () => import("./commerce/registry"),
};

export const KNOWN_EXTENSIONS = Object.keys(extensionLoaders);
