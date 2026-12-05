import { describe, expect, it } from "vitest";
import {
  type FormDefinitionDto,
  formDefinitionSchema,
  formFieldSchema,
  renderFormResultSchema,
  submitFormResultSchema,
} from "./forms";

/**
 * The forms wire shapes (CON-01), including the logic half of RFC-FORM-002.
 *
 * These are not the grammar — the server's `validateFormLogic` is — but a client must never read a definition it
 * cannot type, and a definition the schema silently strips is a logic section that vanishes on the next save.
 */

const definition: FormDefinitionDto = {
  title: "Spring intake",
  fields: [
    { key: "name", type: "text", label: "Name", required: true },
    {
      key: "topic",
      type: "select",
      label: "Topic",
      options: [
        { value: "studio", label: "Studio" },
        { value: "tuition", label: "Tuition" },
      ],
    },
    {
      key: "amount",
      type: "number",
      label: "Amount",
      visibleIf: {
        all: [
          { field: "topic", operator: "equals", value: "tuition" },
          {
            any: [
              { field: "name", operator: "exists" },
              { field: "name", operator: "notEquals", value: "" },
            ],
          },
        ],
      },
      requiredIf: { all: [{ field: "topic", operator: "in", value: ["tuition"] }] },
    },
  ],
  settings: { hiddenFieldPolicy: "reject" },
  computed: [
    {
      key: "deposit",
      label: "Deposit",
      expression: { mul: [{ field: "amount" }, 0.25] },
      format: { type: "money", currencyField: "currency" },
      showToRespondent: true,
    },
    {
      key: "score",
      label: "Score",
      expression: {
        if: [
          { all: [{ field: "topic", operator: "equals", value: "tuition" }] },
          { round: [{ sum: [{ const: 2 }, 1] }, 0] },
          { avg: [{ field: "amount" }, { const: 0 }] },
        ],
      },
    },
  ],
  steps: [
    { key: "about", title: "About", fields: ["name"] },
    {
      key: "money",
      title: "Money",
      fields: ["topic", "amount"],
      visibleIf: { all: [{ field: "name", operator: "exists" }] },
    },
  ],
  endings: [
    {
      key: "tuition-track",
      title: "Your tuition estimate",
      body: "Thanks ${/form/name}",
      visibleIf: { all: [{ field: "topic", operator: "equals", value: "tuition" }] },
      redirectPath: "/tuition",
    },
    { key: "thanks", title: "Thank you", default: true },
  ],
  logicTests: [
    {
      name: "studio branch",
      data: { topic: "studio" },
      expect: { visible: ["name", "topic"], ending: "thanks", computed: {} },
    },
  ],
};

describe("the form definition wire shape", () => {
  it("carries the logic sections through instead of stripping them", () => {
    const parsed = formDefinitionSchema.parse(definition);
    expect(parsed.steps).toHaveLength(2);
    expect(parsed.endings).toHaveLength(2);
    expect(parsed.computed).toHaveLength(2);
    expect(parsed.logicTests).toHaveLength(1);
    expect(parsed.fields[2]?.visibleIf).toEqual(definition.fields[2]?.visibleIf);
    expect(parsed.settings?.hiddenFieldPolicy).toBe("reject");
  });

  it("keeps a nested condition and a nested expression intact", () => {
    const parsed = formDefinitionSchema.parse(definition);
    expect(parsed.computed?.[1]?.expression).toEqual(definition.computed?.[1]?.expression);
  });

  it("rejects an unknown condition operator", () => {
    const broken = {
      ...definition,
      fields: [
        {
          key: "a",
          type: "text",
          label: "A",
          visibleIf: { all: [{ field: "a", operator: "matches", value: "x" }] },
        },
      ],
    };
    expect(formDefinitionSchema.safeParse(broken).success).toBe(false);
  });

  it("rejects an unknown expression operator", () => {
    const broken = {
      ...definition,
      computed: [{ key: "x", label: "X", expression: { pow: [{ field: "amount" }, 2] } }],
    };
    expect(formDefinitionSchema.safeParse(broken).success).toBe(false);
  });

  it("keeps the field-level conditions on a single field", () => {
    const parsed = formFieldSchema.parse(definition.fields[2]);
    expect(parsed.visibleIf).toBeDefined();
    expect(parsed.requiredIf).toEqual({
      all: [{ field: "topic", operator: "in", value: ["tuition"] }],
    });
  });
});

describe("the anonymous capability responses", () => {
  it("accepts an open form and a submit result with the server's derivation", () => {
    expect(
      renderFormResultSchema.safeParse({
        closed: false,
        form: { formId: "f1", version: 3, definition },
        capture: {
          partial: { enabled: false, notice: null, retentionDays: 30 },
          captcha: null,
        },
      }).success,
    ).toBe(true);
    expect(
      submitFormResultSchema.safeParse({
        submissionId: "s1",
        status: "submitted",
        ending: "tuition-track",
        computed: { deposit: 600 },
      }).success,
    ).toBe(true);
  });

  it("accepts a closed form", () => {
    expect(renderFormResultSchema.safeParse({ closed: true, message: "Closed" }).success).toBe(
      true,
    );
  });

  it("rejects a submit result that lost the authoritative ending", () => {
    // A response missing `ending`/`computed` is a server that predates this contract: fail in the browser rather
    // than show a success screen with a client-side guess.
    expect(
      submitFormResultSchema.safeParse({ submissionId: "s1", status: "submitted" }).success,
    ).toBe(false);
  });
});
