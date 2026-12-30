import type { Spec } from "@json-render/core";
import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  Renderer,
  type SetState,
} from "@json-render/react";
import type { ExtensionActionHandlerFactory } from "@noname/extensions";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { mergeActionHandlers } from "../catalog-merge";
import { navigateApp } from "./app-navigation";
import { withBlockMarkers } from "./block-markers";
import { getFlagsSnapshot, subscribeFlags } from "./browser-observability";
import { wrapCatalogActionHandlers } from "./catalog-action-trace";
import { handlers as createHandlers } from "./handlers";
import { SurfaceBoundary } from "./surface-boundary";

type StateRecord = Record<string, unknown>;

/**
 * Renders a layout spec with json-render providers and catalog action handlers.
 *
 * Handlers must be passed synchronously via `JSONUIProvider handlers={…}` (dashboard
 * example). registerHandler in useEffect runs too late — child useEffects fire in
 * the same tick before handler state commits.
 *
 * Parent must pass `key={routeKey}` so each platform route gets a fresh store and
 * ActionProvider mount (ActionProvider only reads handlers from props on first mount).
 *
 * Feature flags mirror into state at `/flags/{key}` so specs can use:
 * `"visible": { "$state": "/flags/show_summer_sale" }`
 *
 * @see https://github.com/vercel-labs/json-render/blob/main/examples/dashboard/lib/render/renderer.tsx
 */
export function CatalogUiShell({
  spec,
  registry,
  actionHandlerFactories = [],
  store: providedStore,
}: Readonly<{
  spec: Spec;
  registry: ComponentRegistry;
  actionHandlerFactories?: ExtensionActionHandlerFactory[];
  /**
   * The state store to render on. A screen that owns a shell passes its store, so the shell and the content are one
   * document's state rather than two — the admin screen used to mount two independent stores (CLI-10).
   */
  store?: ReturnType<typeof createStateStore>;
}>) {
  const flags = useSyncExternalStore(subscribeFlags, getFlagsSnapshot, getFlagsSnapshot);
  const createdStore = useMemo(() => createStateStore({}), []);
  // One store per screen: the provided one when a shell owns it, otherwise one this component creates.
  const store = providedStore ?? createdStore;
  // Every block rendered from the spec carries data-block-type / data-block-id (B1.structure's input).
  const markedRegistry = useMemo(() => withBlockMarkers(registry), [registry]);

  useEffect(() => {
    // Explicit readiness signal for the eval browser — no arbitrary sleeps.
    document.documentElement.dataset.evalReady = "true";
    return () => {
      delete document.documentElement.dataset.evalReady;
    };
  }, []);

  const actionHandlers = useMemo(() => {
    const getState = () => store.getSnapshot();
    const getPathSetState = () => store.set.bind(store) as unknown as SetState;
    const handlers = createHandlers(getPathSetState, getState);
    const getUpdaterSetState = () => (updater: (previous: StateRecord) => StateRecord) => {
      const previous = store.getSnapshot() as Record<string, unknown>;
      const next = updater(previous);
      const updates: Record<string, unknown> = {};
      const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
      for (const key of keys) {
        if (previous[key] !== next[key]) {
          const escapedKey = key.replace(/~/g, "~0").replace(/\//g, "~1");
          updates[`/${escapedKey}`] = next[key];
        }
      }
      if (Object.keys(updates).length > 0) store.update(updates);
    };
    // Same precedence rule as the component merge: platform handlers win unless an extension declares the
    // action as an intentional replacement. `Object.assign` silently overwrote them.
    const merged = mergeActionHandlers([
      { name: "platform", handlers: handlers as Record<string, unknown> },
      ...actionHandlerFactories.map((createExtensionHandlers) => ({
        name: "extension",
        handlers: createExtensionHandlers(getUpdaterSetState, getState) as Record<string, unknown>,
      })),
    ]);
    for (const conflict of merged.conflicts) {
      console.error(
        `[catalog-ui-shell] action "${conflict.key}" from ${conflict.ignoredFrom} conflicts with ${conflict.keptFrom}; keeping ${conflict.keptFrom}.`,
      );
    }
    return wrapCatalogActionHandlers(merged.handlers) as unknown as ReturnType<
      typeof createHandlers
    >;
  }, [store, actionHandlerFactories]);

  const navigate = useMemo(() => (path: string) => navigateApp(path), []);

  // Initial renderer state (SRV-C-03): the edge supplies a bounded `state` for list-driven layouts, and the store is seeded the same way flags are — one path per key,
  // because the renderer resolves `repeat.statePath` against this store rather than against the spec.
  useEffect(() => {
    const updates: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(flags)) {
      updates[`/flags/${key}`] = value;
    }
    const initialState = (spec as { state?: Record<string, unknown> | null }).state;
    for (const [key, value] of Object.entries(initialState ?? {})) {
      updates[`/${key}`] = value;
    }
    if (Object.keys(updates).length > 0) {
      store.update(updates);
    }
  }, [flags, spec, store]);

  return (
    <JSONUIProvider
      registry={markedRegistry}
      store={store}
      handlers={actionHandlers}
      navigate={navigate}
    >
      <SurfaceBoundary surface="catalog-renderer">
        <Renderer spec={spec} registry={markedRegistry} />
      </SurfaceBoundary>
    </JSONUIProvider>
  );
}
