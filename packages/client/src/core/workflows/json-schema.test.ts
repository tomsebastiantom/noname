import { layoutEntry } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import {
  coerceScalar,
  defaultValueFor,
  describeSchema,
  durationUnits,
  numberBounds,
  publishedOperators,
  readSchema,
  type SchemaDescriptionLabels,
  valueToText,
} from "./json-schema";

const LABELS = (() => {
  const spec = layoutEntry("admin_workflows")?.spec as
    | { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> }
    | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "WorkflowsAdmin",
  );
  return (panel?.props ?? {}) as unknown as SchemaDescriptionLabels;
})();

/**
 * The reader is driven by the manifest the server derives from its validator. These fixtures are the shapes
 * `GET /api/workflows/capabilities` actually serves at `13b0ca44` (zod's JSON Schema output, abbreviated), so a change
 * in what the server publishes is visible here as a change of control.
 */

const SEND = {
  type: "object",
  properties: {
    trigger: { type: "string", pattern: "^[a-z][a-z0-9_.-]{1,127}$" },
    channel: { type: "string", enum: ["email", "sms", "push", "inbox"] },
    to: { type: "string", maxLength: 128, pattern: "^[a-z][a-zA-Z0-9_]*" },
    variables: {
      type: "object",
      propertyNames: { type: "string", minLength: 1, maxLength: 64 },
      additionalProperties: {
        anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }],
      },
    },
  },
  required: ["trigger"],
  additionalProperties: false,
};

const WAIT = {
  anyOf: [
    {
      type: "object",
      properties: { seconds: { type: "integer", exclusiveMinimum: 0 } },
      required: ["seconds"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { minutes: { type: "integer", exclusiveMinimum: 0 } },
      required: ["minutes"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { hours: { type: "integer", exclusiveMinimum: 0 } },
      required: ["hours"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { days: { type: "integer", exclusiveMinimum: 0, maximum: 30 } },
      required: ["days"],
      additionalProperties: false,
    },
  ],
};

const SWITCH = {
  minItems: 1,
  maxItems: 20,
  type: "array",
  items: {
    type: "object",
    properties: {
      when: {
        type: "object",
        propertyNames: { type: "string" },
        additionalProperties: {
          anyOf: [
            { anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }] },
            { type: "array", items: { anyOf: [{ type: "string" }, { type: "number" }] } },
            {
              type: "object",
              properties: { equals: {}, exists: { type: "boolean" }, gte: { type: "number" } },
              additionalProperties: false,
            },
          ],
        },
      },
      goto: { type: "string", pattern: "^[a-z][a-z0-9_-]{0,63}$" },
    },
    required: ["goto"],
    additionalProperties: false,
  },
};

const FOREACH = {
  type: "object",
  properties: {
    over: { type: "string" },
    steps: {
      minItems: 1,
      maxItems: 10,
      type: "array",
      items: {
        oneOf: [
          {
            type: "object",
            properties: {
              id: { type: "string" },
              kind: { type: "string", const: "send" },
              params: SEND,
            },
            required: ["id", "kind", "params"],
          },
          {
            type: "object",
            properties: {
              id: { type: "string" },
              kind: { type: "string", const: "wait" },
              params: WAIT,
            },
            required: ["id", "kind", "params"],
          },
        ],
      },
    },
  },
  required: ["over", "steps"],
  additionalProperties: false,
};

describe("capability JSON Schema reader", () => {
  it("reads an object as named fields with required flags", () => {
    const shape = readSchema(SEND);
    expect(shape.kind).toBe("object");
    if (shape.kind !== "object") return;
    expect(shape.fields.map((field) => `${field.name}:${field.required}`)).toEqual([
      "trigger:true",
      "channel:false",
      "to:false",
      "variables:false",
    ]);
  });

  it("reads a schema map as a key/value record", () => {
    const shape = readSchema(SEND.properties.variables);
    expect(shape.kind).toBe("record");
  });

  it("reads an enum and a const", () => {
    expect(readSchema(SEND.properties.channel)).toEqual({
      kind: "enum",
      values: ["email", "sms", "push", "inbox"],
    });
    expect(readSchema({ type: "string", const: "csv" })).toEqual({
      kind: "enum",
      values: ["csv"],
    });
  });

  it("names a duration union and its units", () => {
    expect(durationUnits(WAIT)).toEqual(["seconds", "minutes", "hours", "days"]);
    expect(describeSchema(WAIT, LABELS)).toBe("duration (seconds / minutes / hours / days)");
  });

  it("reads the switch parameters as an array of cases", () => {
    const shape = readSchema(SWITCH);
    expect(shape.kind).toBe("array");
    if (shape.kind !== "array") return;
    expect(shape.minItems).toBe(1);
    expect(shape.maxItems).toBe(20);
    expect(readSchema(shape.item).kind).toBe("object");
  });

  it("reads a nested-step union from the foreach schema", () => {
    const steps = FOREACH.properties.steps;
    const shape = readSchema(steps);
    expect(shape.kind).toBe("array");
    if (shape.kind !== "array") return;
    const items = readSchema(shape.item);
    expect(items.kind).toBe("stepUnion");
    if (items.kind !== "stepUnion") return;
    expect(items.branches.map((branch) => branch.kind)).toEqual(["send", "wait"]);
  });

  it("starts a new step with only the required fields", () => {
    expect(defaultValueFor(SEND)).toEqual({ trigger: "" });
    // The duration starts as a legal one-unit object, not an empty one.
    expect(defaultValueFor(WAIT)).toEqual({ seconds: 1 });
    expect(defaultValueFor({ type: "string", enum: ["email", "sms"] })).toBe("email");
    expect(defaultValueFor({ type: "integer" })).toBe(1);
    expect(defaultValueFor({ type: "array", minItems: 1, items: { type: "string" } })).toEqual([
      "",
    ]);
    expect(defaultValueFor({ type: "array", items: { type: "string" } })).toEqual([]);
    expect(defaultValueFor({ type: "object", additionalProperties: { type: "string" } })).toEqual(
      {},
    );
  });

  it("starts a nested step from the union's first branch", () => {
    const shape = readSchema(FOREACH.properties.steps);
    if (shape.kind !== "array") throw new Error("expected an array");
    expect(defaultValueFor(shape.item)).toEqual({
      id: "step",
      kind: "send",
      params: { trigger: "" },
    });
  });

  it("reads the operator names the switch schema publishes", () => {
    expect(publishedOperators(SWITCH)).toEqual(["equals", "exists", "gte"]);
    expect(publishedOperators(SEND)).toEqual([]);
    expect(publishedOperators(undefined)).toEqual([]);
  });

  it("reads numeric bounds a modifier publishes", () => {
    expect(numberBounds({ type: "integer", minimum: 1, maximum: 5 })).toEqual({ min: 1, max: 5 });
    expect(numberBounds({ type: "integer" })).toEqual({ min: null, max: null });
    expect(numberBounds(undefined)).toEqual({ min: null, max: null });
  });

  it("coerces only unambiguous scalars (a postcode stays text)", () => {
    expect(coerceScalar("12")).toBe(12);
    expect(coerceScalar("-1.5")).toBe(-1.5);
    expect(coerceScalar("true")).toBe(true);
    expect(coerceScalar("01234")).toBe("01234");
    expect(coerceScalar("sam@example.com")).toBe("sam@example.com");
  });

  it("renders objects as JSON so nothing is hidden", () => {
    expect(valueToText({ a: 1 })).toBe('{"a":1}');
    expect(valueToText(null)).toBe("");
    expect(valueToText(false)).toBe("false");
  });
});
