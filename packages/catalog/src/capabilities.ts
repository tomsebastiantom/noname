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
