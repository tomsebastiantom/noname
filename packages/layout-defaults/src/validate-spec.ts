import { validateCatalogElement } from "@noname/catalog";

export type LayoutSpecValidation = { ok: true } | { ok: false; issues: string[] };

/**
 * Validate a layout spec against the catalogue.
 *
 * The spec must be the json-render shape (`root` naming an element, plus the `elements` map). The element
 * *type* must exist and, when its props are static, they must satisfy the component schema. Dynamic bindings
 * (`$state`, `$item`, …) defer the prop check to render time — the stored spec carries a placeholder there by
 * design. Missing `elements` used to pass, so a React-like tree (`{ type, props, children }`) was stored and
 * published, then rendered as an empty page.
 */
export function validateLayoutSpec(spec: unknown): LayoutSpecValidation {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    return { ok: false, issues: ["spec must be an object"] };
  }
  const candidate = spec as { root?: unknown; elements?: unknown };
  if (typeof candidate.root !== "string" || candidate.root.trim() === "") {
    return { ok: false, issues: ["spec.root must be a non-empty element id"] };
  }
  const elements = candidate.elements;
  if (!elements || typeof elements !== "object" || Array.isArray(elements)) {
    return { ok: false, issues: ["spec.elements must be an object"] };
  }
  if (!Object.hasOwn(elements, candidate.root)) {
    return {
      ok: false,
      issues: [`spec.root "${candidate.root}" is not in spec.elements`],
    };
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
