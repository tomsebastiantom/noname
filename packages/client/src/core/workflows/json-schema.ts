/**
 * A minimal reader for the JSON Schema the workflow capability manifest serves.
 *
 * The builder must not own a step grammar. `GET /api/workflows/capabilities` publishes each step's parameter schema
 * **generated from the server's own zod validator**, so the editor renders whatever that schema says and the server's
 * `POST /api/workflows/validate` is the only judge. This module is that reader: it classifies a schema node into the
 * few shapes a form needs and computes a harmless starting value.
 *
 * It is deliberately not a validator. It cannot tell whether a document is publishable, and it never refuses a value;
 * it only decides which control to draw. A shape it does not understand degrades to a JSON text field, so an
 * unfamiliar schema is editable rather than silently unrepresentable.
 */

export type JsonSchema = Record<string, unknown>;

export interface SchemaField {
  name: string;
  schema: JsonSchema;
  required: boolean;
}

/** One branch of the nested-step union (`foreach.steps.items`): the kind it declares and its parameter schema. */
export interface StepBranch {
  kind: string;
  params: JsonSchema;
}

export type SchemaShape =
  | { kind: "empty" }
  | { kind: "object"; fields: SchemaField[] }
  | { kind: "record"; value: JsonSchema }
  | { kind: "array"; item: JsonSchema; minItems: number; maxItems: number | null }
  | { kind: "enum"; values: string[] }
  | { kind: "string" }
  | { kind: "number"; integer: boolean }
  | { kind: "boolean" }
  | { kind: "union"; branches: JsonSchema[] }
  | { kind: "stepUnion"; branches: StepBranch[] }
  | { kind: "json" };

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function objectOrNull(value: unknown): Record<string, unknown> | null {
  return isJsonObject(value) ? value : null;
}

function numberOf(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.every((entry) => typeof entry === "string") ? (value as string[]) : null;
}

function branchesOf(schema: JsonSchema): JsonSchema[] | null {
  const raw = Array.isArray(schema.oneOf) ? schema.oneOf : schema.anyOf;
  if (!Array.isArray(raw)) return null;
  const branches = raw.map(objectOrNull).filter((entry): entry is JsonSchema => entry !== null);
  return branches.length > 0 ? branches : null;
}

/** Every branch declares `kind` as a constant and carries a `params` object: a nested-step union. */
function stepBranches(branches: JsonSchema[]): StepBranch[] | null {
  const out: StepBranch[] = [];
  for (const branch of branches) {
    const properties = objectOrNull(branch.properties);
    const kind = properties?.kind;
    const params = properties?.params;
    if (!isJsonObject(kind) || typeof kind.const !== "string" || !isJsonObject(params)) return null;
    out.push({ kind: kind.const, params });
  }
  return out;
}

function fieldsOf(properties: Record<string, unknown>, required: unknown): SchemaField[] {
  const requiredSet = new Set(stringList(required) ?? []);
  return Object.entries(properties).map(([name, schema]) => ({
    name,
    schema: isJsonObject(schema) ? schema : {},
    required: requiredSet.has(name),
  }));
}

export function readSchema(schema: JsonSchema | undefined): SchemaShape {
  if (!schema) return { kind: "json" };
  const branches = branchesOf(schema);
  if (branches) {
    const steps = stepBranches(branches);
    return steps ? { kind: "stepUnion", branches: steps } : { kind: "union", branches };
  }
  if (typeof schema.const === "string") return { kind: "enum", values: [schema.const] };
  const values = stringList(schema.enum);
  if (values && values.length > 0) return { kind: "enum", values };

  switch (schema.type) {
    case "object": {
      const properties = objectOrNull(schema.properties);
      if (properties) return { kind: "object", fields: fieldsOf(properties, schema.required) };
      const additional = objectOrNull(schema.additionalProperties);
      if (additional) return { kind: "record", value: additional };
      return { kind: "empty" };
    }
    case "array": {
      const item = objectOrNull(schema.items) ?? {};
      const max = schema.maxItems;
      return {
        kind: "array",
        item,
        minItems: numberOf(schema.minItems, 0),
        maxItems: typeof max === "number" ? max : null,
      };
    }
    case "string":
      return { kind: "string" };
    case "integer":
      return { kind: "number", integer: true };
    case "number":
      return { kind: "number", integer: false };
    case "boolean":
      return { kind: "boolean" };
    default:
      return { kind: "json" };
  }
}

/**
 * A duration encoded as a union of one-property objects (`{seconds}` / `{minutes}` / …).
 *
 * It is worth naming because the grammar's duration is exactly this shape, and a union rendered as four independent
 * objects would let an operator fill two units (which the server rejects as "a duration takes exactly one unit"). The
 * editor draws one amount + one unit instead.
 */
export function durationUnits(schema: JsonSchema): string[] | null {
  const shape = readSchema(schema);
  if (shape.kind !== "union") return null;
  const units: string[] = [];
  for (const branch of shape.branches) {
    const branchShape = readSchema(branch);
    if (branchShape.kind !== "object" || branchShape.fields.length !== 1) return null;
    const [field] = branchShape.fields;
    if (!field || readSchema(field.schema).kind !== "number") return null;
    units.push(field.name);
  }
  return units.length > 0 ? units : null;
}

/**
 * The value a freshly added node starts with.
 *
 * Only **required** object properties are filled, so the added step is the smallest document that can be valid: the
 * operator adds data rather than deleting the placeholders a form generator invented. Numbers start at 1 because every
 * numeric field in this grammar is positive — 0 would be an instant, self-inflicted validation error.
 */
export function defaultValueFor(schema: JsonSchema | undefined): unknown {
  const shape = readSchema(schema);
  switch (shape.kind) {
    case "object": {
      const out: Record<string, unknown> = {};
      for (const field of shape.fields) {
        if (field.required) out[field.name] = defaultValueFor(field.schema);
      }
      return out;
    }
    case "record":
      return {};
    case "array": {
      if (shape.minItems <= 0) return [];
      return Array.from({ length: shape.minItems }, () => defaultValueFor(shape.item));
    }
    case "enum":
      return shape.values[0] ?? "";
    case "string":
      return "";
    case "number":
      return 1;
    case "boolean":
      return false;
    case "union": {
      const units = durationUnits(schema ?? {});
      if (units) return { [units[0] ?? "seconds"]: 1 };
      const [first] = shape.branches;
      return first ? defaultValueFor(first) : null;
    }
    case "stepUnion": {
      const [branch] = shape.branches;
      if (!branch) return null;
      return { id: "step", kind: branch.kind, params: defaultValueFor(branch.params) };
    }
    case "empty":
      return {};
    default:
      return null;
  }
}

/**
 * Coerce a text control's value to the JSON scalar it most likely means.
 *
 * Deliberately conservative: `"01234"` stays a string (a postcode, not a number) while `"12"` becomes 12. Booleans are
 * only `true`/`false`, the JSON spellings. Anything else is the text itself.
 */
export function coerceScalar(text: string): string | number | boolean {
  const trimmed = text.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return text;
}

/** Render a scalar for a text control; objects and arrays are shown as JSON so nothing is hidden. */
export function valueToText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * The operator names the grammar publishes for a switch condition.
 *
 * Found structurally: the operator object is the only schema node whose properties include `exists` (in the switch's
 * `when.additionalProperties` union). The editor offers these, so adding an operator server-side appears in the
 * builder without a client list to keep in step.
 */
export function publishedOperators(schema: JsonSchema | undefined): string[] {
  const found = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const entry of node) walk(entry);
      return;
    }
    if (!isJsonObject(node)) return;
    const properties = isJsonObject(node.properties) ? node.properties : null;
    if (properties && Object.hasOwn(properties, "exists")) {
      for (const key of Object.keys(properties)) found.add(key);
    }
    for (const value of Object.values(node)) walk(value);
  };
  walk(schema);
  return [...found];
}

/** The numeric bounds a schema states, when it states them (a modifier's `attempts` does). */
export function numberBounds(schema: JsonSchema | undefined): {
  min: number | null;
  max: number | null;
} {
  return {
    min: typeof schema?.minimum === "number" ? schema.minimum : null,
    max: typeof schema?.maximum === "number" ? schema.maximum : null,
  };
}

export interface SchemaDescriptionLabels {
  schemaObjectSingleFieldLabel: string;
  schemaObjectFieldsTemplate: string;
  schemaRecordLabel: string;
  schemaListTemplate: string;
  schemaEnumTemplate: string;
  schemaTextLabel: string;
  schemaNumberLabel: string;
  schemaWholeNumberLabel: string;
  schemaBooleanLabel: string;
  schemaDurationTemplate: string;
  schemaUnionLabel: string;
  schemaNestedStepsTemplate: string;
  schemaEmptyObjectLabel: string;
  schemaJsonLabel: string;
}

function fillDescription(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/** A short human label for a schema node, used as the control's hint. */
export function describeSchema(
  schema: JsonSchema | undefined,
  labels: SchemaDescriptionLabels,
): string {
  const shape = readSchema(schema);
  switch (shape.kind) {
    case "object":
      return shape.fields.length === 1
        ? labels.schemaObjectSingleFieldLabel
        : fillDescription(labels.schemaObjectFieldsTemplate, { count: shape.fields.length });
    case "record":
      return labels.schemaRecordLabel;
    case "array":
      return fillDescription(labels.schemaListTemplate, {
        item: describeSchema(shape.item, labels),
      });
    case "enum":
      return fillDescription(labels.schemaEnumTemplate, { values: shape.values.join(" / ") });
    case "string":
      return labels.schemaTextLabel;
    case "number":
      return shape.integer ? labels.schemaWholeNumberLabel : labels.schemaNumberLabel;
    case "boolean":
      return labels.schemaBooleanLabel;
    case "union": {
      const units = durationUnits(schema ?? {});
      return units
        ? fillDescription(labels.schemaDurationTemplate, { units: units.join(" / ") })
        : labels.schemaUnionLabel;
    }
    case "stepUnion":
      return fillDescription(labels.schemaNestedStepsTemplate, {
        kinds: shape.branches.map((branch) => branch.kind).join(" / "),
      });
    case "empty":
      return labels.schemaEmptyObjectLabel;
    default:
      return labels.schemaJsonLabel;
  }
}
