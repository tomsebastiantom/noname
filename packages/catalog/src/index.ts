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
export * from "./commerce";
export * from "./core";
export * from "./editor-actions";
export * from "./editor-components";
export * from "./login-form-labels";
export * from "./shared";

/** Every catalog component the platform ships (core + commerce extension + admin/editor shells). */
export const catalogComponentSchemas = {
  ...coreComponentSchemas,
  ...commerceComponentSchemas,
  ...adminComponentSchemas,
  ...editorComponentSchemas,
};

export type CatalogComponentType = keyof typeof catalogComponentSchemas;

export function catalogComponentTypes(): string[] {
  return Object.keys(catalogComponentSchemas).sort();
}

export function catalogHasType(type: string): boolean {
  return Boolean((catalogComponentSchemas as Record<string, unknown>)[type]);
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

export type CatalogValidation = { ok: true } | { ok: false; reason: string };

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
  if (!definition) return { ok: false, reason: `unknown block type "${type}"` };

  if (hasDynamicBinding(element.props)) return { ok: true };

  const parsed = definition.props.safeParse(element.props ?? {});
  if (parsed.success) return { ok: true };

  const issues = parsed.error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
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
