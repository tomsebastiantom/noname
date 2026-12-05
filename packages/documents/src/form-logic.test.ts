import { describe, expect, it } from "vitest";
import {
  describeCondition,
  evaluateForm,
  expressionDepth,
  type FormConditionNode,
  type FormDefinition,
  type FormExpression,
  formatComputedValue,
  pipeAnswers,
  runFormLogicTests,
  validateFormDefinition,
  validateFormLogic,
  visibleAnswers,
} from "./index";

/**
 * RFC-FORM-002 — the one evaluator.
 *
 * Each case below pins a rule the RFC states as a decision rather than a preference:
 * visibility is re-derived from the data, `required` means required-when-visible, a condition may only reference
 * earlier fields (so the graph is acyclic by construction), computation is a closed AST with no `eval`, the first
 * matching ending wins, and an answer to a field that was not shown is rejected.
 */

const intake: FormDefinition = {
  title: "Spring intake",
  fields: [
    {
      key: "name",
      type: "text",
      label: "Name",
      required: true,
      constraints: { minLength: 2 },
    },
    { key: "email", type: "email", label: "Email", required: true },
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
      key: "startDate",
      type: "date",
      label: "Start date",
      visibleIf: { all: [{ field: "topic", operator: "equals", value: "tuition" }] },
      required: true,
    },
    {
      key: "amount",
      type: "number",
      label: "Amount",
      visibleIf: { all: [{ field: "topic", operator: "equals", value: "tuition" }] },
    },
    {
      key: "notes",
      type: "longText",
      label: "Notes",
      requiredIf: { all: [{ field: "topic", operator: "equals", value: "studio" }] },
    },
  ],
};

describe("evaluateForm — visibility is re-derived from the submitted data", () => {
  it("shows only the fields whose condition holds, in declaration order", () => {
    const studio = evaluateForm({ definition: intake, data: { topic: "studio" }, mode: "preview" });
    expect(studio.visible).toEqual(["name", "email", "topic", "notes"]);

    const tuition = evaluateForm({
      definition: intake,
      data: { topic: "tuition" },
      mode: "preview",
    });
    expect(tuition.visible).toEqual(["name", "email", "topic", "startDate", "amount", "notes"]);
  });

  it("rejects an answer to a field that is not visible under the submitted data", () => {
    const result = evaluateForm({
      definition: intake,
      data: { topic: "studio", startDate: "2026-12-01" },
    });
    expect(result.errors).toContainEqual(
      expect.objectContaining({ field: "startDate", code: "hidden_field_answered" }),
    );
  });

  it("drops a hidden answer instead when the form's policy says so", () => {
    const result = evaluateForm({
      definition: { ...intake, settings: { hiddenFieldPolicy: "drop" } },
      data: {
        name: "Ada",
        email: "ada@example.com",
        topic: "studio",
        startDate: "2026-12-01",
        notes: "hello",
      },
    });
    expect(result.errors).toEqual([]);
    // The stored answers are the visible ones: that is what "drop" means.
    expect(
      visibleAnswers(
        { name: "Ada", topic: "studio", startDate: "2026-12-01", notes: "hello" },
        result.visible,
      ),
    ).toEqual({ name: "Ada", topic: "studio", notes: "hello" });
  });

  it("treats a blank string as not answered, exactly like the field validator", () => {
    const result = evaluateForm({ definition: intake, data: { name: "   ", topic: "studio" } });
    expect(result.errors).toContainEqual(
      expect.objectContaining({ field: "name", code: "required" }),
    );
  });
});

describe("evaluateForm — required means required when visible", () => {
  it("does not require a hidden field, even when the field says required", () => {
    const result = evaluateForm({ definition: intake, data: { topic: "studio" } });
    const fields = result.errors.map((error) => error.field);
    // `startDate` is required but hidden under `topic=studio`; `notes` is requiredIf and visible but missing.
    expect(fields).toContain("notes");
    expect(fields).not.toContain("startDate");
  });

  it("requires a visible field whose requiredIf condition holds", () => {
    const result = evaluateForm({
      definition: intake,
      data: { name: "Ada", email: "ada@example.com", topic: "studio" },
    });
    expect(result.errors).toContainEqual(
      expect.objectContaining({ field: "notes", code: "required" }),
    );

    const satisfied = evaluateForm({
      definition: intake,
      data: { name: "Ada", email: "ada@example.com", topic: "studio", notes: "hello" },
    });
    expect(satisfied.errors).toEqual([]);
  });

  it("keeps the consent rule: a consent block on screen must be granted", () => {
    const form: FormDefinition = {
      title: "Newsletter",
      fields: [
        { key: "email", type: "email", label: "Email", required: true },
        {
          key: "consent",
          type: "consent",
          label: "Email me",
          consent: { purpose: "m", version: "v1" },
        },
      ],
    };
    const result = evaluateForm({ definition: form, data: { email: "a@b.co" } });
    expect(result.errors).toContainEqual(
      expect.objectContaining({ field: "consent", code: "required" }),
    );
  });
});

describe("validateFormLogic — the forward-reference rule makes the graph acyclic", () => {
  it("accepts a condition that references an earlier field", () => {
    expect(validateFormLogic(intake)).toEqual({ valid: true, errors: [] });
  });

  it("rejects a condition that references a later field", () => {
    const forward: FormDefinition = {
      title: "x",
      fields: [
        {
          key: "a",
          type: "text",
          label: "A",
          visibleIf: { all: [{ field: "b", operator: "equals", value: "1" }] },
        },
        { key: "b", type: "text", label: "B" },
      ],
    };
    const result = validateFormDefinition(forward);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors).toContainEqual(
      expect.objectContaining({ field: "a", code: "forward_reference" }),
    );
  });

  it("rejects a condition that references itself and one that references nothing", () => {
    const selfReference: FormDefinition = {
      title: "x",
      fields: [
        {
          key: "a",
          type: "text",
          label: "A",
          visibleIf: { all: [{ field: "a", operator: "exists" }] },
        },
      ],
    };
    const self = validateFormDefinition(selfReference);
    expect(self.valid).toBe(false);
    if (self.valid) return;
    expect(self.errors).toContainEqual(expect.objectContaining({ code: "forward_reference" }));

    const unknown = validateFormDefinition({
      title: "x",
      fields: [
        {
          key: "a",
          type: "text",
          label: "A",
          visibleIf: { all: [{ field: "nope", operator: "exists" }] },
        },
      ],
    });
    expect(unknown.valid).toBe(false);
    if (unknown.valid) return;
    expect(unknown.errors).toContainEqual(expect.objectContaining({ code: "unknown_field" }));
  });

  it("enforces the audience limits: depth, node count and clause count", () => {
    let deep: FormConditionNode = { all: [{ field: "a", operator: "exists" }] };
    for (let level = 0; level < 9; level += 1) {
      deep = level % 2 === 0 ? { all: [deep] } : { any: [deep] };
    }
    const result = validateFormLogic({
      fields: [
        { key: "a", type: "text", label: "A" },
        { key: "b", type: "text", label: "B", visibleIf: deep },
      ],
    });
    expect(result.valid).toBe(false);
    expect(result.errors.map((error) => error.code)).toContain("condition_too_deep");

    const tooMany = validateFormLogic({
      fields: [
        { key: "a", type: "text", label: "A" },
        {
          key: "b",
          type: "text",
          label: "B",
          visibleIf: {
            all: Array.from({ length: 33 }, () => ({ field: "a", operator: "exists" as const })),
          },
        },
      ],
    });
    expect(tooMany.valid).toBe(false);
    expect(tooMany.errors.map((error) => error.code)).toContain("invalid_condition");
  });
});

describe("computed values — a closed AST, never code", () => {
  const money: FormDefinition = {
    title: "Tuition",
    fields: [
      { key: "amount", type: "number", label: "Amount" },
      { key: "currency", type: "text", label: "Currency" },
      {
        key: "answer",
        type: "select",
        label: "Answer",
        options: [
          { value: "yes", label: "Yes" },
          { value: "no", label: "No" },
          { value: "maybe", label: "Maybe" },
        ],
      },
      {
        key: "picks",
        type: "multiselect",
        label: "Picks",
        options: [
          { value: "a", label: "A" },
          { value: "b", label: "B" },
          { value: "c", label: "C" },
        ],
      },
      { key: "bonus", type: "number", label: "Bonus" },
      { key: "notes", type: "text", label: "Notes" },
    ],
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
          sum: [
            { map: { field: "answer", table: { yes: 2, no: 0, maybe: 1 } } },
            { field: "bonus" },
          ],
        },
      },
      { key: "withTax", label: "With tax", expression: { mul: [{ field: "deposit" }, 1.2] } },
      { key: "noteLength", label: "Note length", expression: { length: "notes" } },
      { key: "picked", label: "Picked", expression: { count: "picks" } },
    ],
  };

  it("computes arithmetic, aggregates, map tables and rounded values", () => {
    const result = evaluateForm({
      definition: money,
      data: {
        amount: 2400,
        currency: "EUR",
        answer: "yes",
        picks: ["a", "c"],
        bonus: 1,
        notes: " hi ",
      },
    });
    expect(result.computed.deposit).toBe(600);
    expect(result.computed.score).toBe(3);
    // An earlier computed value is referenceable; the forward rule applies here too.
    expect(result.computed.withTax).toBeCloseTo(720, 10);
    expect(result.computed.noteLength).toBe(2);
    expect(result.computed.picked).toBe(2);
  });

  it("omits a value it cannot compute instead of storing a zero", () => {
    const result = evaluateForm({ definition: money, data: { currency: "EUR" } });
    // deposit is absent (amount unanswered); a total that cannot be computed is not a total of zero.
    expect(result.computed.deposit).toBeUndefined();
  });

  it("returns a null ending path when a runtime divisor is zero", () => {
    const form: FormDefinition = {
      title: "x",
      fields: [{ key: "d", type: "number", label: "D" }],
      computed: [
        { key: "ratio", label: "Ratio", expression: { div: [{ const: 10 }, { field: "d" }] } },
      ],
    };
    expect(evaluateForm({ definition: form, data: { d: 0 } }).computed.ratio).toBeUndefined();
    expect(evaluateForm({ definition: form, data: { d: 4 } }).computed.ratio).toBe(2.5);
  });

  it("rejects a literal division by zero, an unknown operator and a too-deep expression at publish", () => {
    const divide = validateFormLogic({
      fields: [{ key: "a", type: "number", label: "A" }],
      computed: [{ key: "x", label: "X", expression: { div: [{ field: "a" }, { const: 0 }] } }],
    });
    expect(divide.valid).toBe(false);
    expect(divide.errors.map((error) => error.code)).toContain("division_by_zero");

    const unknownOperator = validateFormLogic({
      fields: [{ key: "a", type: "number", label: "A" }],
      computed: [
        {
          key: "x",
          label: "X",
          expression: { pow: [{ field: "a" }, 2] } as unknown as FormExpression,
        },
      ],
    });
    expect(unknownOperator.valid).toBe(false);
    expect(unknownOperator.errors.map((error) => error.code)).toContain("invalid_expression");

    let nested: FormExpression = { field: "a" };
    for (let index = 0; index < 11; index += 1) nested = { add: [nested, { const: 1 }] };
    const tooDeep = validateFormLogic({
      fields: [{ key: "a", type: "number", label: "A" }],
      computed: [{ key: "x", label: "X", expression: nested }],
    });
    expect(tooDeep.valid).toBe(false);
    expect(tooDeep.errors.map((error) => error.code)).toContain("expression_too_deep");
    expect(expressionDepth(nested)).toBeGreaterThan(10);
  });

  it("rejects more than 20 computed values and a reference to a later computed value", () => {
    const many = validateFormLogic({
      fields: [{ key: "a", type: "number", label: "A" }],
      computed: Array.from({ length: 21 }, (_, index) => ({
        key: `c${index}`,
        label: `C${index}`,
        expression: { field: "a" },
      })),
    });
    expect(many.valid).toBe(false);
    expect(many.errors.map((error) => error.code)).toContain("too_many_computed");

    const forward = validateFormLogic({
      fields: [{ key: "a", type: "number", label: "A" }],
      computed: [
        { key: "first", label: "First", expression: { field: "second" } },
        { key: "second", label: "Second", expression: { field: "a" } },
      ],
    });
    expect(forward.valid).toBe(false);
    expect(forward.errors.map((error) => error.code)).toContain("unknown_field");
  });

  it("never evaluates a string as code", () => {
    // The evaluator has no path from a definition to `eval`/`Function`: an unknown operator is a value, not a call.
    const result = evaluateForm({
      definition: money,
      data: { amount: 100, picks: [], bonus: 0, notes: "" },
      mode: "preview",
    });
    expect(Object.keys(result.computed).sort()).toEqual([
      "deposit",
      "noteLength",
      "picked",
      "score",
      "withTax",
    ]);
    expect(JSON.stringify(result.computed)).not.toContain("function");
  });
});

describe("steps — presentation with an evaluation consequence", () => {
  const stepped: FormDefinition = {
    title: "Stepped",
    fields: [
      {
        key: "interest",
        type: "select",
        label: "Interest",
        options: [
          { value: "enrol", label: "Enrol" },
          { value: "browse", label: "Browse" },
        ],
      },
      { key: "name", type: "text", label: "Name", required: true },
      { key: "topic", type: "text", label: "Topic", required: true },
      { key: "notes", type: "text", label: "Notes" },
    ],
    steps: [
      { key: "about", title: "About you", fields: ["name"] },
      {
        key: "topic",
        title: "What you need",
        fields: ["topic"],
        visibleIf: { all: [{ field: "interest", operator: "equals", value: "enrol" }] },
      },
      { key: "details", title: "Details", fields: ["notes"] },
    ],
  };

  it("skips a step whose condition is false and reports the next incomplete step", () => {
    const browse = evaluateForm({
      definition: stepped,
      data: { interest: "browse", name: "Ada" },
    });
    expect(browse.visibleSteps).toEqual([0, 2]);
    expect(browse.nextStep).toBeNull();

    const enrol = evaluateForm({ definition: stepped, data: { interest: "enrol", name: "Ada" } });
    expect(enrol.visibleSteps).toEqual([0, 1, 2]);
    expect(enrol.nextStep).toBe(1);
  });

  it("does not require the fields of a skipped step", () => {
    const result = evaluateForm({
      definition: stepped,
      data: { interest: "browse", name: "Ada", topic: "x", notes: "x" },
    });
    // `topic` is required but its step is skipped, so it is a hidden field: not required, and answering it is an error.
    expect(result.errors).toContainEqual(
      expect.objectContaining({ field: "topic", code: "hidden_field_answered" }),
    );
  });

  it("rejects a step that repeats a field, names an unknown field, or disagrees with the field order", () => {
    const repeated = validateFormLogic({
      fields: [
        { key: "a", type: "text", label: "A" },
        { key: "b", type: "text", label: "B" },
      ],
      steps: [
        { key: "one", title: "One", fields: ["a"] },
        { key: "two", title: "Two", fields: ["a", "b"] },
      ],
    });
    expect(repeated.errors.map((error) => error.code)).toContain("step_field_repeated");

    const unknownField = validateFormLogic({
      fields: [{ key: "a", type: "text", label: "A" }],
      steps: [{ key: "one", title: "One", fields: ["nope"] }],
    });
    expect(unknownField.errors.map((error) => error.code)).toContain("step_field_unknown");

    const outOfOrder = validateFormLogic({
      fields: [
        { key: "a", type: "text", label: "A" },
        { key: "b", type: "text", label: "B" },
      ],
      steps: [
        { key: "two", title: "Two", fields: ["b"] },
        { key: "one", title: "One", fields: ["a"] },
      ],
    });
    expect(outOfOrder.errors.map((error) => error.code)).toContain("step_order");
  });

  it("rejects a step condition that reads a field inside the step", () => {
    const result = validateFormLogic({
      fields: [
        { key: "a", type: "text", label: "A" },
        { key: "b", type: "text", label: "B" },
      ],
      steps: [
        {
          key: "s",
          title: "S",
          fields: ["b"],
          visibleIf: { all: [{ field: "b", operator: "exists" }] },
        },
      ],
    });
    expect(result.errors.map((error) => error.code)).toContain("forward_reference");
  });
});

describe("endings — first match wins, the default is last", () => {
  const branched: FormDefinition = {
    title: "Branched",
    fields: [
      {
        key: "topic",
        type: "select",
        label: "Topic",
        options: [
          { value: "studio", label: "Studio" },
          { value: "tuition", label: "Tuition" },
        ],
      },
    ],
    endings: [
      {
        key: "tuition-track",
        title: "Your tuition estimate",
        visibleIf: { all: [{ field: "topic", operator: "equals", value: "tuition" }] },
        redirectPath: "/tuition",
      },
      { key: "thanks", title: "Thank you", default: true },
    ],
  };

  it("stores which ending a respondent reached", () => {
    expect(evaluateForm({ definition: branched, data: { topic: "tuition" } }).ending).toBe(
      "tuition-track",
    );
    expect(evaluateForm({ definition: branched, data: { topic: "studio" } }).ending).toBe("thanks");
    expect(evaluateForm({ definition: branched, data: {} }).ending).toBe("thanks");
  });

  it("rejects endings without exactly one default, or with the default not last", () => {
    const noDefault = validateFormLogic({
      fields: [{ key: "a", type: "text", label: "A" }],
      endings: [
        { key: "only", title: "Only", visibleIf: { all: [{ field: "a", operator: "exists" }] } },
      ],
    });
    expect(noDefault.errors.map((error) => error.code)).toContain("default_ending_required");

    const defaultFirst = validateFormLogic({
      fields: [{ key: "a", type: "text", label: "A" }],
      endings: [
        { key: "fallback", title: "Fallback", default: true },
        { key: "other", title: "Other", visibleIf: { all: [{ field: "a", operator: "exists" }] } },
      ],
    });
    expect(defaultFirst.errors.map((error) => error.code)).toContain("default_ending_not_last");
  });
});

describe("logic test fixtures — the admin table is checked against the definition", () => {
  const withTests: FormDefinition = {
    ...intake,
    endings: [
      {
        key: "tuition",
        title: "Tuition",
        visibleIf: { all: [{ field: "topic", operator: "equals", value: "tuition" }] },
      },
      { key: "thanks", title: "Thanks", default: true },
    ],
    logicTests: [
      {
        name: "studio branch",
        data: { topic: "studio" },
        expect: { visible: ["name", "email", "topic", "notes"], ending: "thanks" },
      },
      {
        name: "tuition branch",
        data: { topic: "tuition" },
        expect: {
          visible: ["name", "email", "topic", "startDate", "amount", "notes"],
          ending: "tuition",
        },
      },
    ],
  };

  it("runs every fixture and reports its own result", () => {
    const results = runFormLogicTests(withTests);
    expect(results.map((result) => [result.name, result.passed])).toEqual([
      ["studio branch", true],
      ["tuition branch", true],
    ]);
    expect(validateFormDefinition(withTests)).toEqual({ valid: true });
  });

  it("blocks publish when a fixture disagrees with the logic", () => {
    const wrong: FormDefinition = {
      ...withTests,
      logicTests: [
        {
          name: "impossible",
          data: { topic: "studio" },
          expect: { visible: ["name"], ending: "tuition" },
        },
      ],
    };
    const result = validateFormDefinition(wrong);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors).toContainEqual(expect.objectContaining({ code: "logic_test_failed" }));
  });
});

describe("presentation helpers", () => {
  it("describes a condition as a sentence, not a tree", () => {
    const node: FormConditionNode = {
      all: [
        { field: "topic", operator: "in", value: ["studio", "tuition"] },
        { field: "startDate", operator: "exists" },
      ],
    };
    expect(describeCondition(node, { topic: "Topic", startDate: "Start date" })).toBe(
      "Topic is one of studio, tuition and Start date is answered",
    );
  });

  it("pipes answered values into copy and renders an unanswered path empty", () => {
    expect(
      pipeAnswers("Thanks ${/form/name}, we'll call you at ${/form/phone}.", {
        name: "Ada",
      }),
    ).toBe("Thanks Ada, we'll call you at .");
  });

  it("formats money with the currency named by another answer", () => {
    expect(
      formatComputedValue(
        600,
        { type: "money", currencyField: "currency" },
        { currency: "EUR" },
        "en",
      ),
    ).toContain("600");
    expect(formatComputedValue(12.345, { type: "number", places: 2 }, {})).toBe("12.35");
  });
});
