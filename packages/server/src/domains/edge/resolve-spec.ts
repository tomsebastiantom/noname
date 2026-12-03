import { resolveElementProps, type StateModel } from "@json-render/core";

interface SpecElement {
  type: string;
  props?: Record<string, unknown>;
  children?: string[];
}

/** Walk a json-render spec and resolve `{ "$state": "..." }` props using the content model. */
export function resolveSpecWithState(
  spec: Record<string, unknown>,
  stateModel: StateModel,
): Record<string, unknown> {
  const root = spec.root;
  const elements = spec.elements;
  if (
    typeof root !== "string" ||
    !elements ||
    typeof elements !== "object" ||
    Array.isArray(elements)
  ) {
    return spec;
  }

  const ctx = { stateModel };
  const resolvedElements: Record<string, SpecElement> = {};

  for (const [key, element] of Object.entries(elements as Record<string, SpecElement>)) {
    const props = element.props;
    resolvedElements[key] = {
      ...element,
      props:
        props && typeof props === "object" && !Array.isArray(props)
          ? containsItemScope(props)
            ? // Item-scoped expressions are the **client's** to resolve inside a repeat; resolving them here has no scope to read and would delete them (SRV-C-03).
              props
            : resolveElementProps(props, ctx)
          : props,
    };
  }

  return { ...spec, elements: resolvedElements };
}

/** Parse `product:uuid` into type + document id. */
export function parseContentRef(contentRef: string): { type: string; id: string } | null {
  const trimmed = contentRef.trim();
  const colon = trimmed.indexOf(":");
  if (colon <= 0 || colon === trimmed.length - 1) return null;
  const type = trimmed.slice(0, colon);
  const id = trimmed.slice(colon + 1);
  if (!type || !id) return null;
  return { type, id };
}

/** True when any prop value (at any depth) is an `{ "$item": … }` binding. */
function containsItemScope(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsItemScope);
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if ("$item" in record) return true;
  return Object.values(record).some(containsItemScope);
}
