import type {
  FormAdminFieldDto,
  FormConditionDto,
  FormDefinitionDto,
  FormEndingDto,
} from "@noname/contracts";
import { describe, expect, it } from "vitest";
import {
  blankComputed,
  conditionClauses,
  conditionMode,
  defaultClause,
  describeFieldCondition,
  earlierFields,
  operatorsForField,
  parseClauseValue,
  recordExpectation,
  runCases,
  withClauses,
  withDefaultLast,
} from "./logic-model";

/**
 * The logic builder's rules — the decisions behind its clicks.
 *
 * Each assertion is a constraint the builder must make true *before* the operator sees an error: only earlier
 * fields are offered, an empty condition is never sent, and the ending default is moved by the click that selects it.
 */

const fieldList: FormAdminFieldDto[] = [
  { key: "name", type: "text", label: "Name" },
  {
    key: "topic",
    type: "select",
    label: "Topic",
    options: [
      { value: "studio", label: "Studio" },
      { value: "tuition", label: "Tuition" },
    ],
  },
  { key: "amount", type: "number", label: "Amount" },
  { key: "agree", type: "checkbox", label: "Agree" },
];

/** Positional access with the assertion the list itself guarantees (tsconfig has `noUncheckedIndexedAccess`). */
const fields = {
  text: fieldList[0] as FormAdminFieldDto,
  select: fieldList[1] as FormAdminFieldDto,
  number: fieldList[2] as FormAdminFieldDto,
  checkbox: fieldList[3] as FormAdminFieldDto,
};

describe("the field picker only offers earlier fields", () => {
  it("excludes the field itself and every field after it", () => {
    expect(earlierFields(fieldList, 2).map((field) => field.key)).toEqual(["name", "topic"]);
    expect(earlierFields(fieldList, 0)).toEqual([]);
    // The first field cannot be conditional, which is the forward-reference rule felt as a UI constraint.
    expect(earlierFields(fieldList, -1)).toEqual([]);
  });
});

describe("operators per field type", () => {
  it("offers membership only where there are options", () => {
    expect(operatorsForField(fields.select)).toContain("in");
    expect(operatorsForField(fields.text)).not.toContain("in");
  });

  it("offers comparisons only for numbers and dates", () => {
    expect(operatorsForField(fields.number)).toEqual(
      expect.arrayContaining(["gt", "gte", "lt", "lte"]),
    );
    expect(operatorsForField(fields.text)).not.toContain("gt");
  });

  it("always offers equals, notEquals and exists", () => {
    expect(operatorsForField(undefined)).toEqual(["equals", "notEquals", "exists"]);
  });
});

describe("clauses", () => {
  it("never builds an empty group, which the server would reject", () => {
    expect(withClauses("all", [])).toBeUndefined();
    expect(withClauses("any", [{ field: "topic", operator: "exists" }])).toEqual({
      any: [{ field: "topic", operator: "exists" }],
    });
  });

  it("reads the mode and the clauses back out of either shape", () => {
    const condition: FormConditionDto = { any: [{ field: "topic", operator: "exists" }] };
    expect(conditionMode(condition)).toBe("any");
    expect(conditionClauses(condition)).toHaveLength(1);
    expect(conditionMode({ all: [{ field: "topic", operator: "exists" }] })).toBe("all");
  });

  it("defaults a clause to a value the field's type can compare", () => {
    expect(defaultClause(fields.select)).toEqual({
      field: "topic",
      operator: "equals",
      value: "studio",
    });
    expect(defaultClause(fields.number)).toEqual({ field: "amount", operator: "equals", value: 0 });
    expect(defaultClause(fields.checkbox)).toEqual({
      field: "agree",
      operator: "equals",
      value: true,
    });
  });

  it("parses typed values, including a membership list", () => {
    expect(parseClauseValue(fields.select, "in", "studio, tuition")).toEqual(["studio", "tuition"]);
    expect(parseClauseValue(fields.number, "gt", "10")).toBe(10);
    expect(parseClauseValue(fields.checkbox, "equals", "false")).toBe(false);
    expect(parseClauseValue(fields.text, "exists", "ignored")).toBeUndefined();
  });

  it("describes a condition as a sentence an operator can read", () => {
    expect(
      describeFieldCondition(
        { all: [{ field: "topic", operator: "equals", value: "tuition" }] },
        fieldList,
      ),
    ).toBe("Topic is tuition");
  });
});

describe("endings", () => {
  const endings: FormEndingDto[] = [
    {
      key: "tuition",
      title: "Tuition",
      visibleIf: { all: [{ field: "topic", operator: "equals", value: "tuition" }] },
    },
    { key: "thanks", title: "Thanks", default: true },
  ];

  it("moves the chosen default to the end and clears the other defaults", () => {
    const next = withDefaultLast(endings, "tuition");
    expect(next.map((ending) => ending.key)).toEqual(["thanks", "tuition"]);
    expect(next[1]?.default).toBe(true);
    expect(next[0]?.default).toBeUndefined();
    // The default never takes a condition.
    expect(next[1]?.visibleIf).toBeUndefined();
  });
});

describe("test cases record what the form does", () => {
  const definition: FormDefinitionDto = {
    title: "Intake",
    fields: [
      { key: "email", type: "email", label: "Email" },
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
        visibleIf: { all: [{ field: "topic", operator: "equals", value: "tuition" }] },
      },
    ],
    endings: [
      {
        key: "tuition",
        title: "Tuition",
        visibleIf: { all: [{ field: "topic", operator: "equals", value: "tuition" }] },
      },
      { key: "thanks", title: "Thanks", default: true },
    ],
    computed: [
      { key: "deposit", label: "Deposit", expression: { mul: [{ field: "amount" }, 0.25] } },
    ],
  };

  it("records the visible set and the ending the evaluator produces", () => {
    const fixture = recordExpectation(definition, "tuition branch", {
      topic: "tuition",
      amount: 2400,
    });
    expect(fixture.expect.visible).toEqual(["email", "topic", "amount"]);
    expect(fixture.expect.ending).toBe("tuition");
    expect(fixture.expect.computed).toEqual({ deposit: 600 });
  });

  it("passes immediately, and fails once the logic it recorded changes", () => {
    const withCase: FormDefinitionDto = {
      ...definition,
      logicTests: [recordExpectation(definition, "studio branch", { topic: "studio" })],
    };
    expect(runCases(withCase).map((entry) => entry.passed)).toEqual([true]);

    // Change the branch (the deposit now needs a number) and the recorded case no longer describes the form.
    const edited: FormDefinitionDto = {
      ...withCase,
      endings: [
        {
          key: "tuition",
          title: "Tuition",
          visibleIf: { all: [{ field: "topic", operator: "equals", value: "studio" }] },
        },
        { key: "thanks", title: "Thanks", default: true },
      ],
    };
    const [result] = runCases(edited);
    expect(result?.passed).toBe(false);
    expect(result?.expected.ending).toBe("thanks");
    expect(result?.actual.ending).toBe("tuition");
  });
});

describe("blank computed values", () => {
  it("starts from a numeric answer and a unique key", () => {
    const blank = blankComputed([{ key: "total_1", label: "T", expression: 0 }], fieldList);
    expect(blank.key).toBe("total_2");
    expect(blank.expression).toEqual({ field: "amount" });
  });
});
