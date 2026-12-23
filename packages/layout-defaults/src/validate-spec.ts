import { validateCatalogElement } from "@noname/catalog";

export type LayoutSpecValidation = { ok: true } | { ok: false; issues: string[] };

export interface LayoutSpecValidationOptions {
  /**
   * Optional surface allowlist. The write gates validate against the whole platform catalogue because admin,
   * editor and storefront layouts all pass through them; a generator that knows its page's surface (for
   * example a storefront page with only its enabled extensions) must also refuse types that surface cannot
   * render.
   */
  allowedComponentTypes?: Iterable<string>;
}

/**
 * Validate a layout spec against the catalogue.
 *
 * The spec must be the json-render shape (`root` naming an element, plus the `elements` map). The element
 * *type* must exist and, when its props are static, they must satisfy the component schema. Dynamic bindings
 * (`$state`, `$item`, …) defer the prop check to render time — the stored spec carries a placeholder there by
 * design. Missing `elements` used to pass, so a React-like tree (`{ type, props, children }`) was stored and
 * published, then rendered as an empty page.
 */
export function validateLayoutSpec(
  spec: unknown,
  options: LayoutSpecValidationOptions = {},
): LayoutSpecValidation {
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

  const allowed =
    options.allowedComponentTypes === undefined ? null : new Set(options.allowedComponentTypes);
  const issues: string[] = [];
  for (const [id, element] of Object.entries(elements as Record<string, unknown>)) {
    if (!element || typeof element !== "object" || Array.isArray(element)) {
      issues.push(`${id}: element must be an object`);
      continue;
    }
    const record = element as Record<string, unknown>;
    const validation = validateCatalogElement(record as { type?: unknown; props?: unknown });
    if (!validation.ok) {
      issues.push(`${id}: ${validation.reason}`);
      continue;
    }
    const type = typeof record.type === "string" ? record.type.trim() : "";
    if (allowed && type && !allowed.has(type)) {
      issues.push(`${id}: block type "${type}" is not available on this layout's surface`);
    }
    const children = record.children;
    if (children === undefined) continue;
    if (!Array.isArray(children)) {
      issues.push(`${id}: children must be an array of element ids`);
      continue;
    }
    for (const child of children) {
      if (typeof child !== "string" || child.trim() === "") {
        issues.push(`${id}: child ids must be non-empty strings`);
      } else if (!Object.hasOwn(elements, child)) {
        issues.push(`${id}: child "${child}" does not exist in spec.elements`);
      }
    }
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true };
}
