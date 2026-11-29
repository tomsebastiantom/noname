import { validateCatalogElement } from "@noname/catalog";

export type LayoutSpecValidation = { ok: true } | { ok: false; issues: string[] };

/**
 * Validate a layout spec against the catalogue.
 *
 * The element *type* must exist and, when its props are static, they must satisfy the component schema.
 * Dynamic bindings (`$state`, `$item`, …) defer the prop check to render time — the stored spec carries a
 * placeholder there by design. Before this, the API boundary only checked "spec is an object", so a typo'd
 * block type or a missing required prop was stored happily and surfaced as an empty area on the page.
 */
export function validateLayoutSpec(spec: unknown): LayoutSpecValidation {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    return { ok: false, issues: ["spec must be an object"] };
  }
  const elements = (spec as { elements?: unknown }).elements;
  if (elements === undefined) return { ok: true };
  if (!elements || typeof elements !== "object" || Array.isArray(elements)) {
    return { ok: false, issues: ["spec.elements must be an object"] };
  }

  const issues: string[] = [];
  for (const [id, element] of Object.entries(elements as Record<string, unknown>)) {
    const validation = validateCatalogElement(
      (element ?? {}) as { type?: unknown; props?: unknown },
    );
    if (!validation.ok) issues.push(`${id}: ${validation.reason}`);
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true };
}
