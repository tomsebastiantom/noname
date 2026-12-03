import { catalogComponentSchemas } from "./index";

/**
 * What a block can hold and how.
 *
 * `slots` said a block *may* have children; nothing said how they flow, so three separate places in the editor tested
 * `type === "GridBase"` to find out (CAT-07). Renaming the block then silently changed drag behaviour instead of breaking a
 * compile.
 */
export type ChildAxis = "horizontal" | "vertical" | "from-props";

export function childAxisOf(type: string | null | undefined): ChildAxis | null {
  if (!type) return null;
  const definition = (
    catalogComponentSchemas as Record<string, { capabilities?: { childAxis?: ChildAxis } }>
  )[type];
  return definition?.capabilities?.childAxis ?? null;
}

/** Whether a container's children flow horizontally, given its declared capability and (for stacks) its props. */
export function flowsHorizontally(
  type: string | null | undefined,
  props: Record<string, unknown> | null | undefined,
): boolean {
  const axis = childAxisOf(type);
  if (axis === "horizontal") return true;
  if (axis === "from-props") return props?.direction === "row";
  return false;
}

/**
 * Legacy prop names this block accepts, as `old -> new` (CAT-07).
 *
 * A normalizer used to test `type === "TextBase"` and rename `text` to `content` itself, so renaming the block or the field changed behaviour silently.
 * Declared here, the knowledge moves with the block.
 */
export function propAliasesOf(type: string | null | undefined): Record<string, string> {
  if (!type) return {};
  const definition = (
    catalogComponentSchemas as Record<
      string,
      { capabilities?: { propAliases?: Record<string, string> } }
    >
  )[type];
  return definition?.capabilities?.propAliases ?? {};
}

/**
 * Whether this component can be placed in a page (CAT-07).
 *
 * `LoginForm`, `AuthLayout` and `MountAction` are session-bound or app-level rather than page blocks, so the editor's palette excluded them by name. Declared
 * here, the exclusion follows the component instead of a list that a rename can stale.
 */
export function isPageBlock(type: string | null | undefined): boolean {
  if (!type) return false;
  const definition = (
    catalogComponentSchemas as Record<string, { capabilities?: { pageBlock?: boolean } }>
  )[type];
  return definition?.capabilities?.pageBlock ?? true;
}

/**
 * The branding role a block plays in the login layout, if any (CAT-07).
 *
 * The branding contract used to test the type against "AuthLayout" (and the form beside it), so renaming either block broke branding without a compile
 * error. The role is a fact about the block, so the block declares it.
 */
export type BrandingRole = "auth" | "form";

export function brandingRoleOf(type: string | null | undefined): BrandingRole | null {
  if (!type) return null;
  const definition = (
    catalogComponentSchemas as Record<string, { capabilities?: { brandingHost?: BrandingRole } }>
  )[type];
  return definition?.capabilities?.brandingHost ?? null;
}

/** Whether this block is page chrome that carries permission-filtered navigation (CAT-07). */
export function hasChrome(type: string | null | undefined): boolean {
  if (!type) return false;
  const definition = (
    catalogComponentSchemas as Record<string, { capabilities?: { chrome?: boolean } }>
  )[type];
  return definition?.capabilities?.chrome ?? false;
}

/** Whether this block is bound to a live session rather than being static page content (CAT-07). */
export function isSessionBound(type: string | null | undefined): boolean {
  if (!type) return false;
  const definition = (
    catalogComponentSchemas as Record<string, { capabilities?: { sessionBound?: boolean } }>
  )[type];
  return definition?.capabilities?.sessionBound ?? false;
}

/**
 * Whether this block is a wrapper rather than content (CAT-07).
 *
 * `MountAction` and `StackBase` carry no meaning of their own in a panel, so the chrome walk looked *through* them — by name — to find the block that owns the
 * title. Declared here, adding another wrapper does not require editing that walk.
 */
export function isTransparent(type: string | null | undefined): boolean {
  if (!type) return false;
  const definition = (
    catalogComponentSchemas as Record<string, { capabilities?: { transparent?: boolean } }>
  )[type];
  return definition?.capabilities?.transparent ?? false;
}
