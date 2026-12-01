/**
 * Component types `@json-render/shadcn` provides, which this catalogue does not declare schemas for (CAT-03).
 *
 * `@json-render/shadcn` is a client dependency; the catalogue cannot import it without a workspace dependency (an install),
 * so it cannot validate those props. What it *can* do — and what it failed to do — is know that they exist: a layout using
 * `Card` or `Heading` is valid, and `validateCatalogElement` used to answer "unknown block type", which is a false failure
 * for every eval sweep on a page that renders one.
 *
 * This is a vocabulary, not a schema set: props for these types are unvalidated here by design. The client test
 * `catalog-vocabulary.test.ts` asserts the list equals the renderer's own keys, so it cannot go stale silently.
 */
export const RENDERER_COMPONENT_TYPES = [
  "Accordion",
  "Alert",
  "Avatar",
  "Badge",
  "Button",
  "ButtonGroup",
  "Card",
  "Carousel",
  "Checkbox",
  "Collapsible",
  "Dialog",
  "Drawer",
  "DropdownMenu",
  "Grid",
  "Heading",
  "Image",
  "Input",
  "Link",
  "Pagination",
  "Popover",
  "Progress",
  "Radio",
  "Select",
  "Separator",
  "Skeleton",
  "Slider",
  "Spinner",
  "Stack",
  "Switch",
  "Table",
  "Tabs",
  "Text",
  "Textarea",
  "Toggle",
  "ToggleGroup",
  "Tooltip",
] as const;

export type RendererComponentType = (typeof RENDERER_COMPONENT_TYPES)[number];

const RENDERER_TYPES: ReadonlySet<string> = new Set(RENDERER_COMPONENT_TYPES);

/** Whether the renderer provides this component type (its props are not validated by this catalogue). */
export function isRendererComponentType(type: string): type is RendererComponentType {
  return RENDERER_TYPES.has(type);
}
