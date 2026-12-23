import { catalogSchemasFor, storefrontCatalogSchemaGroups } from "@noname/catalog";
import { layoutSpecSchema } from "@noname/contracts";
import { z } from "zod";
import { noteSwallowed } from "../../../platform/swallowed";

/**
 * The `layout` target's prompt, generated from the same contract and catalogue the write gate validates against.
 *
 * The old target was a hand-written list of legacy block names (`container`, `heading`, `text`, …) and a
 * `{type, props, children}` tree — the pre-json-render shape. It drifted from the renderer, and the permissive
 * validator let the tree through until the page rendered blank. The contract keys and component vocabulary are
 * read here instead of restated, so a catalogue rename or a new enabled extension is reflected in the prompt.
 */

const BASE = "You are a JSON generator for a platform called noname. ";
const SPEC_KEYS = Object.keys(layoutSpecSchema.shape);
const EXAMPLE_SPEC = {
  root: "page",
  elements: {
    page: {
      type: "StackBase",
      props: { direction: "column", gap: 24, align: "stretch" },
      children: ["title", "body"],
    },
    title: {
      type: "TextBase",
      props: { content: "A page title", variant: "h1", align: "left" },
    },
    body: {
      type: "TextBase",
      props: { content: "A short description.", variant: "body", align: "left" },
    },
  },
};

interface CatalogDefinition {
  description?: unknown;
  props?: unknown;
}

interface JsonSchemaProperty {
  type?: string | string[];
  enum?: readonly unknown[];
  anyOf?: readonly JsonSchemaProperty[];
  items?: JsonSchemaProperty;
  properties?: Record<string, JsonSchemaProperty>;
  required?: readonly string[];
}

function typeLabel(schema: JsonSchemaProperty): string {
  if (Array.isArray(schema.enum))
    return schema.enum.map((value) => JSON.stringify(value)).join("|");
  if (Array.isArray(schema.anyOf)) {
    return [...new Set(schema.anyOf.map(typeLabel))].join("|");
  }
  if (Array.isArray(schema.type)) return [...new Set(schema.type)].join("|");
  if (schema.type === "array") {
    return `array<${schema.items ? typeLabel(schema.items) : "unknown"}>`;
  }
  return schema.type ?? "unknown";
}

/**
 * A compact prop vocabulary derived from each component's Zod schema: names, required markers, types, enum values
 * and nullability. Hand-written prop hints still let models guess the wrong enum or type; the schema does not.
 */
function propHint(definition: CatalogDefinition): string {
  if (!definition.props) return "props: (none declared)";
  let schema: JsonSchemaProperty;
  try {
    schema = z.toJSONSchema(definition.props as never, { io: "input" }) as JsonSchemaProperty;
  } catch (cause) {
    noteSwallowed("ai-generation.layout-system#props-schema", cause);
    const shape = (definition.props as { shape?: Record<string, unknown> }).shape;
    return shape && Object.keys(shape).length > 0
      ? `props: ${Object.keys(shape).join(", ")}`
      : "props: (none declared)";
  }
  const properties = schema.properties ?? {};
  const names = Object.keys(properties);
  if (names.length === 0) return "props: (none declared)";
  const required = new Set(schema.required ?? []);
  return `props (* = required): ${names
    .map((name) => `${name}${required.has(name) ? "*" : ""}: ${typeLabel(properties[name]!)}`)
    .join(", ")}`;
}

/** The exact component types a storefront page can render, from the catalogue slice its surface loads. */
export function layoutComponentTypes(extensions: readonly string[] = []): string[] {
  return Object.keys(catalogSchemasFor(storefrontCatalogSchemaGroups(extensions))).sort();
}

/** The generated layout target's instructions for one tenant's enabled extensions. */
export function layoutGenerationSystemPrompt(extensions: readonly string[] = []): string {
  const groups = storefrontCatalogSchemaGroups(extensions);
  const schemas = catalogSchemasFor(groups) as Record<string, CatalogDefinition>;
  const types = layoutComponentTypes(extensions);
  const vocabulary = types
    .map((type) => {
      const definition = schemas[type] ?? {};
      const description =
        typeof definition.description === "string" ? ` — ${definition.description}` : "";
      return `- ${type}${description}: ${propHint(definition)}`;
    })
    .join("\n");
  const enabledExtensions = extensions.length > 0 ? extensions.join(", ") : "none";

  return `${BASE}Generate json-render layout specs as a single JSON object.
The response must be an object with these keys: ${SPEC_KEYS.join(", ")}.
- root: the id of the element to render first. It must be a key in elements.
- elements: an object mapping element ids to element definitions.
Each element definition has:
- type (required): one of the exact component types listed below.
- props (required): an object following that component's declared props below. The platform resolves $state and
  other dynamic bindings at render time; otherwise use the declared prop types. A prop marked * is required — a
  nullable type accepts null, so include the key with null when you have no value. Unmarked props can be omitted.
- children (optional): an array of element ids. Every child id must exist in elements. Never put text strings in
  children; text belongs in a TextBase content prop or the component's declared copy prop.
Do not output a React-like tree: no lower-case type names, no inline child strings, and no undeclared style props.
Use only components that render on this storefront page. Enabled extensions: ${enabledExtensions}.

Available component types (use only these exact type names; do not invent one):
${types.join(", ")}
Component prop vocabulary:
${vocabulary}

Example valid spec:
${JSON.stringify(EXAMPLE_SPEC, null, 2)}

Return only the JSON object. If the validator rejects your proposal, the next attempt includes the exact validation
problems; fix those problems and try again.`;
}

/** The deterministic credential-less answer for the layout target; it is a valid spec by construction. */
export function layoutGenerationDevResponse(prompt: string): Record<string, unknown> {
  return {
    root: "page",
    elements: {
      page: {
        type: "StackBase",
        props: { direction: "column", gap: 24, align: "stretch" },
        children: ["title", "body"],
      },
      title: {
        type: "TextBase",
        props: { content: "Generated Layout", variant: "h1", align: "left" },
      },
      body: {
        type: "TextBase",
        props: { content: prompt.slice(0, 100), variant: "body", align: "left" },
      },
    },
  };
}
