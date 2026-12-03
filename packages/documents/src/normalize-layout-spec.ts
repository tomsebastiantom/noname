import { propAliasesOf } from "@noname/catalog/capabilities";

type SpecElement = {
  type?: string;
  props?: Record<string, unknown>;
};

/**
 * Fix common model mistakes on text blocks (copy lives at `props.content` — flat props).
 *
 * Which legacy names a block accepts is **declared by the catalogue** (`propAliasesOf`), not hard-coded here: the shim used to test `type === "TextBase"` and
 * rename `text` itself, so renaming the block or the field changed behaviour silently instead of breaking a compile (CAT-07).
 */
export function normalizeLayoutSpec(spec: Record<string, unknown>): Record<string, unknown> {
  const next = JSON.parse(JSON.stringify(spec)) as Record<string, unknown>;
  const elements = next.elements as Record<string, SpecElement> | undefined;
  if (!elements || typeof elements !== "object") return next;

  for (const el of Object.values(elements)) {
    if (!el.props || typeof el.props !== "object") continue;
    const aliases = propAliasesOf(el.type);
    if (Object.keys(aliases).length === 0) continue;
    const props = el.props;
    for (const [from, to] of Object.entries(aliases)) {
      if (typeof props[from] === "string" && props[to] === undefined) {
        props[to] = props[from];
        delete props[from];
      }
    }
  }

  return next;
}

export function layoutSpecsEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
