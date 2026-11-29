import type { ComponentRegistry } from "@json-render/react";

/**
 * Catalog merge precedence.
 *
 * The merge used to be last-writer-wins with a `console.warn` and one **hardcoded** exception
 * (`Pagination` from commerce), so an extension could silently replace a platform component and the one
 * intentional replacement was knowledge buried in the loader.
 *
 * The rule is now explicit and declared: an earlier registry (platform) wins unless a later registry declares
 * the key as an intentional replacement. A collision that is not declared is a conflict: the earlier component is
 * kept and the conflict is reported, because dropping the platform component silently is the worse outcome.
 */
export interface NamedRegistry {
  name: string;
  registry: ComponentRegistry;
  /** Keys this registry intentionally replaces from an earlier registry. */
  overrides?: readonly string[];
}

export interface MergeResult {
  registry: ComponentRegistry;
  /** Undeclared collisions, with the winner named. */
  conflicts: Array<{ key: string; keptFrom: string; ignoredFrom: string }>;
}

export function mergeRegistries(registries: NamedRegistry[]): MergeResult {
  const merged: ComponentRegistry = {};
  const sourceByKey = new Map<string, string>();
  const conflicts: MergeResult["conflicts"] = [];

  for (const { name, registry, overrides } of registries) {
    for (const key of Object.keys(registry)) {
      const existingSource = sourceByKey.get(key);
      if (existingSource !== undefined) {
        const declared = overrides?.includes(key) ?? false;
        if (!declared) {
          conflicts.push({ key, keptFrom: existingSource, ignoredFrom: name });
          continue;
        }
      }
      merged[key] = registry[key]!;
      sourceByKey.set(key, name);
    }
  }

  return { registry: merged, conflicts };
}

export interface NamedHandlers {
  name: string;
  handlers: Record<string, unknown>;
  /** Action names this registry intentionally replaces from an earlier registry. */
  overrides?: readonly string[];
}

export interface HandlerMergeResult {
  handlers: Record<string, unknown>;
  conflicts: Array<{ key: string; keptFrom: string; ignoredFrom: string }>;
}

/** Same precedence rule for action handlers: platform first, declared replacements only. */
export function mergeActionHandlers(groups: NamedHandlers[]): HandlerMergeResult {
  const merged: Record<string, unknown> = {};
  const sourceByKey = new Map<string, string>();
  const conflicts: HandlerMergeResult["conflicts"] = [];

  for (const { name, handlers, overrides } of groups) {
    for (const key of Object.keys(handlers)) {
      const existingSource = sourceByKey.get(key);
      if (existingSource !== undefined && !(overrides?.includes(key) ?? false)) {
        conflicts.push({ key, keptFrom: existingSource, ignoredFrom: name });
        continue;
      }
      merged[key] = handlers[key];
      sourceByKey.set(key, name);
    }
  }

  return { handlers: merged, conflicts };
}
