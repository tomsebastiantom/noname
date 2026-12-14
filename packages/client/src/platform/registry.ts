import type { ComponentRegistry, Components } from "@json-render/react";
import { defineRegistry } from "@json-render/react";
import { shadcnComponents } from "@json-render/shadcn";
import { type CatalogSchemaGroup, catalogSchemasFor } from "@noname/catalog";
import type { LayoutRenderAs } from "@noname/contracts";
import { hostShellLabels } from "@noname/layout-defaults";
import { coreActionHandlers } from "../core/actions";
import { coreComponents } from "../core/components";
import { catalog } from "./catalog";
import { dedupedParseReporter, withParsedProps } from "./parsed-props";

/**
 * Registry composition is per surface (CLI-05).
 *
 * The registry used to be one static object with `adminComponents` spread into it, so every component the admin panels
 * can render was imported by the module the storefront boots from. Splitting the *view* into a lazy chunk did not help:
 * the chunk's modules were still in the initial graph, just moved to another file. A surface's registry is composed
 * from the catalogue groups that surface renders, and the admin set is only composed on the admin surface — where it is
 * loaded on demand (`platform/admin-registry.ts`).
 */
export type PlatformSurface = "storefront" | "admin";

type AnyComponent = (context: never) => unknown;

/** The catalogue groups each surface renders. `catalogSchemasFor` is the same composition the catalogue itself uses. */
const SURFACE_GROUPS: Record<PlatformSurface, readonly CatalogSchemaGroup[]> = {
  storefront: ["renderer", "core"],
  admin: ["renderer", "core", "admin"],
};

/** Every group the platform client owns, for every surface. */
const PLATFORM_GROUPS: readonly CatalogSchemaGroup[] = ["renderer", "core", "admin"];

function catalogueNamesIn(groups: readonly CatalogSchemaGroup[]): string[] {
  return Object.keys(catalogSchemasFor(groups));
}

export interface PlatformRegistryOptions {
  surface: PlatformSurface;
  /** Implementations this surface adds to the shared vocabulary — the admin set, on the admin surface. */
  components?: Record<string, AnyComponent>;
}

/**
 * Compose one surface's registry from the catalogue.
 *
 * Two failures are made loud rather than blank:
 *  - at composition, a catalogue name this surface is supposed to render but has no implementation for throws, so a
 *    half-wired surface cannot boot and then render a hole in a page;
 *  - at render, a spec naming a component from *another* surface (an admin block in a tenant layout) hits a guard that
 *    throws the block's name and surface. json-render's default for an unknown type is `console.warn` plus `null` — a
 *    silently blank block, which is the defect this row exists to remove.
 */
export function createPlatformRegistry({
  surface,
  components = {},
}: PlatformRegistryOptions): ComponentRegistry {
  const implemented: Record<string, AnyComponent> = {
    ...shadcnComponents,
    ...coreComponents,
    ...components,
  };

  const missing = catalogueNamesIn(SURFACE_GROUPS[surface]).filter(
    (type) => !(type in implemented),
  );
  if (missing.length > 0) {
    throw new Error(
      hostShellLabels.registryMissingImplementationTemplate
        .replaceAll("{surface}", surface)
        .replaceAll("{missing}", missing.join(", ")),
    );
  }

  const guarded: Record<string, AnyComponent> = { ...implemented };
  for (const type of catalogueNamesIn(PLATFORM_GROUPS)) {
    if (type in implemented) continue;
    guarded[type] = () => {
      throw new Error(
        hostShellLabels.registryUnsupportedComponentTemplate
          .replaceAll("{surface}", surface)
          .replaceAll("{type}", type),
      );
    };
  }

  return defineRegistry(catalog, {
    // A surface slice plus guards is not `Components<typeof catalog>` (which requires every catalogue key to be a real
    // component); the cast is the seam, and `createPlatformRegistry` checks the surface's names before it.
    components: withParsedProps(guarded, dedupedParseReporter()) as unknown as Components<
      typeof catalog
    >,
    actions: coreActionHandlers as never,
  }).registry;
}

/**
 * The tenant surface: the renderer vocabulary plus core components.
 *
 * No admin component is in this module's graph, so it is not in the storefront's.
 */
export const storefrontRegistry = createPlatformRegistry({ surface: "storefront" });

export interface SurfaceInput {
  /** The route requires a session — `requiresAuth` from the layout catalogue. */
  authenticated: boolean;
  /** An editor session: the canvas renders whatever the edited layout contains. */
  editing: boolean;
  /** The resolution mode the edge returned, once the page is known. */
  renderAs?: LayoutRenderAs | null;
}

/**
 * Which registry a render needs.
 *
 * Authenticated platform routes are the admin surface, not just `/admin`: `/account/security` is a standalone tenant page
 * that renders `AccountSecurityForm` (an admin-registry component), and the panel modes only ever come from the admin
 * routes. The anonymous storefront — home, login, forms, published content — needs the storefront registry only.
 */
export function platformSurfaceFor({
  authenticated,
  editing,
  renderAs,
}: SurfaceInput): PlatformSurface {
  if (authenticated || editing) return "admin";
  return renderAs === "panel" || renderAs === "editor" ? "admin" : "storefront";
}
