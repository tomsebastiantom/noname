import { isRendererComponentType, RENDERER_COMPONENT_TYPES } from "./renderer-components";

export {
  isRendererComponentType,
  RENDERER_COMPONENT_TYPES,
  type RendererComponentType,
} from "./renderer-components";

import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import type { z } from "zod";
import { adminComponentSchemas } from "./admin-components";
import { commerceComponentSchemas } from "./commerce";
import { coreComponentSchemas } from "./core";
import { editorComponentSchemas } from "./editor-components";

/**
 * The platform catalog — the single node-safe definition of what a block is.
 *
 * The client needs these schemas to render and validate edits; the bundler needs them to compile a tenant
 * catalog; the eval service needs them to answer “is this block type and these props legal?”. Keeping one copy
 * here means the answer cannot differ between those consumers.
 *
 * React-free on purpose: importing a component implementation to learn its prop schema would drag the UI
 * runtime into a Node process.
 */

export * from "./action-contracts";
export * from "./actions";
export * from "./admin-actions";
export * from "./admin-components";
export * from "./admin-shared";

import { type CatalogComponentType, catalogComponentSchemas } from "./catalog-schemas";
import { parseComponentProps } from "./parse-props";

export * from "./commerce";
export * from "./core";
export * from "./editor-actions";
export * from "./editor-components";
export * from "./login-form-labels";
export * from "./platform-admin-manager-labels";
export * from "./shared";
export { type CatalogComponentType, catalogComponentSchemas };

/**
 * Every component type the platform can render: the catalogue's own schemas plus the renderer's vocabulary (CAT-03).
 *
 * This is what `eval`'s vocabulary check and the write gate ask, so it must answer for blocks whose props this package
 * cannot validate — otherwise a page using `Card` fails a check whose subject is "is this block known".
 */
export function catalogComponentTypes(): string[] {
  return [
    ...new Set([...Object.keys(catalogComponentSchemas), ...RENDERER_COMPONENT_TYPES]),
  ].sort();
}

export function catalogHasType(type: string): boolean {
  return (
    Boolean((catalogComponentSchemas as Record<string, unknown>)[type]) ||
    isRendererComponentType(type)
  );
}

/**
 * Whether a prop must be present for the block to render sensibly. R3 uses this to distinguish “content was
 * deleted” (a required prop resolved empty) from “this block legitimately has no image” (a nullable prop).
 */
export function catalogPropRequirement(type: string, prop: string): "required" | "optional" {
  const definition = (catalogComponentSchemas as Record<string, { props: z.ZodTypeAny }>)[type];
  if (!definition) return "optional";

  const shape = (definition.props as unknown as { shape?: Record<string, z.ZodTypeAny> }).shape;
  const field = shape?.[prop];
  if (!field) return "optional";

  const optional = typeof field.isOptional === "function" && field.isOptional();
  const nullable = typeof field.isNullable === "function" && field.isNullable();
  return optional || nullable ? "optional" : "required";
}

type ElementLike = {
  type?: unknown;
  props?: unknown;
};

export type CatalogValidation =
  | {
      ok: true;
      /**
       * False when the type is known but its props could not be checked — the renderer's vocabulary, whose schemas live in a
       * package this one cannot import (CAT-03). Callers that gate writes can record it; `ok` alone must not be read as
       * "props validated".
       */
      validated?: false;
    }
  | { ok: false; reason: string };

/**
 * json-render expressions (`$state`, `$item`, `$computed`, `$bindState`, `$cond`, …) are resolved at render
 * time against tenant content. A stored layout therefore carries placeholders where a string/number would
 * otherwise be, so prop validation is deferred for those elements — the rendered check is what proves the
 * resolved value. Type validation is still exact.
 */
function hasDynamicBinding(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasDynamicBinding);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (Object.keys(record).some((key) => key.startsWith("$"))) return true;
    return Object.values(record).some(hasDynamicBinding);
  }
  return false;
}

/**
 * Validate one spec element against the catalog.
 *
 * The check is deliberately narrow: the type must exist and, when the props are static, they must satisfy the
 * schema. Unknown extra props are stripped by Zod’s default object behaviour, which matches how the renderer
 * treats them — a prop the catalog does not declare cannot affect rendering.
 */
export function validateCatalogElement(element: ElementLike): CatalogValidation {
  const type = typeof element.type === "string" ? element.type.trim() : "";
  if (!type) return { ok: false, reason: "element has no block type" };

  const definition = (catalogComponentSchemas as Record<string, { props: z.ZodTypeAny }>)[type];
  if (!definition) {
    // A renderer component is known, not unknown: its schema lives in the client package this one cannot import, so its
    // props are simply not validated here rather than reported as a broken block (CAT-03).
    if (isRendererComponentType(type)) return { ok: true, validated: false };
    return { ok: false, reason: `unknown block type "${type}"` };
  }

  if (hasDynamicBinding(element.props)) return { ok: true };

  // One parser for both directions (CAT-06): the write gate and the renderer ask the same question of the same schema.
  const parsed = parseComponentProps(type, element.props ?? {});
  if (parsed.ok) return { ok: true };

  const issues = (parsed.issues ?? [])
    .slice(0, 3)
    .map((issue) => `${issue.path}: ${issue.message}`)
    .join("; ");
  return { ok: false, reason: `invalid props for "${type}": ${issues}` };
}
export type { AdminComponentProps } from "./admin-components";
export type { CommerceComponentProps, HeroProps } from "./commerce-props";
/**
 * The props a component declares as action references (CAT-05).
 *
 * A definition had no way to say "this prop names an action", so the projector looked at `props.action` only, the
 * editor guessed by a `…Action` suffix, and eval read `props.action` too — a CTA whose action the session may not run
 * still reached the browser, and any other prop name was invisible to both checks.
 */
export function catalogActionProps(type: string): readonly string[] {
  const entry = (catalogComponentSchemas as Record<string, unknown>)[type] as
    | { actionProps?: readonly string[] }
    | undefined;
  return entry?.actionProps ?? [];
}

/** A surface's slice of the catalogue, in merge order (later wins). */
export type CatalogSchemaGroup = "renderer" | "core" | "commerce" | "admin" | "editor";

const CATALOG_SCHEMA_GROUPS: Record<CatalogSchemaGroup, Record<string, unknown>> = {
  renderer: shadcnComponentDefinitions as unknown as Record<string, unknown>,
  core: coreComponentSchemas,
  commerce: commerceComponentSchemas,
  admin: adminComponentSchemas,
  editor: editorComponentSchemas,
};

/**
 * The schemas one surface renders, merged with the platform winning name conflicts (CAT-03).
 *
 * Scoped on purpose: a surface that asked for the whole catalogue would receive blocks it can never render — a storefront would get admin and editor schemas —
 * which is how a block ends up validated against the wrong contract. Asking for groups makes that impossible rather than merely unlikely.
 */
export function catalogSchemasFor(groups: readonly CatalogSchemaGroup[]): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const group of groups) Object.assign(merged, CATALOG_SCHEMA_GROUPS[group]);
  return merged;
}

/**
 * First-party extensions and the catalogue groups they contribute to a storefront.
 *
 * The server's tenant extension list is the authority for which names are valid; this is the catalogue-side
 * translation from an enabled extension to its component vocabulary. The prompt generator and any future
 * surface-aware validation read the same map, so an enabled extension cannot be missing from the AI's view of
 * what it may render. A server guard test keeps the keys equal to the tenant's known extension names.
 */
export const EXTENSION_CATALOG_SCHEMA_GROUPS: Readonly<
  Record<string, readonly CatalogSchemaGroup[]>
> = {
  commerce: ["commerce"],
};

/**
 * The catalogue slice a storefront renders: the renderer vocabulary plus core, plus each enabled extension's
 * groups. Admin and editor groups never enter it.
 */
export function storefrontCatalogSchemaGroups(
  extensions: readonly string[] = [],
): CatalogSchemaGroup[] {
  const groups: CatalogSchemaGroup[] = ["renderer", "core"];
  for (const name of extensions) {
    for (const group of EXTENSION_CATALOG_SCHEMA_GROUPS[name] ?? []) {
      if (!groups.includes(group)) groups.push(group);
    }
  }
  return groups;
}

export { type ParsedProps, parseComponentProps } from "./parse-props";
