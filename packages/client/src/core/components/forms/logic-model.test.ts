import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type {
  FormAdminFieldDto,
  FormConditionDto,
  FormDefinitionDto,
  FormEndingDto,
} from "@noname/contracts";
import { describe, expect, it } from "vitest";
import {
  addEndingToDraft,
  addStepToDraft,
  blankComputed,
  blankEnding,
  blankStep,
  computedChoices,
  conditionClauses,
  conditionMode,
  defaultClause,
  describeFieldCondition,
  draftDefinition,
  draftProblems,
  earlierFields,
  LOGIC_LABELS,
  type LogicDraft,
  moveFieldInDraft,
  operatorsForField,
  parseClauseValue,
  promoteDefault,
  recordExpectation,
  removeFieldInDraft,
  renameFieldKeyInDraft,
  resolveLabels,
  runCases,
  saveBody,
  sortStepFields,
  withClauses,
} from "./logic-model";

/**
 * The logic builder's rules — the decisions behind its clicks.
 *
 * Each assertion is a constraint the builder must make true *before* the operator sees an error: only earlier
 * fields are offered, an empty condition is never sent, a new row arrives valid, and the ending default is only
 * moved when moving it leaves a savable draft.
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

  it("never coerces a non-numeric entry to zero", () => {
    // A silent zero turns a typo into a rule nobody wrote ("amount is greater than 0").
    expect(parseClauseValue(fields.number, "gt", "ten")).toBe("ten");
    expect(parseClauseValue(fields.number, "in", "1, two")).toEqual([1, "two"]);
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

/**
 * The composition the operator actually performs — clicks in sequence, not single helpers.
 *
 * These are the tests the previous round was missing: `blankStep`/`blankEnding` were correct in isolation while
 * *appending* them produced `default_ending_not_last` and `step_order`. Each case below runs the real UI sequence and
 * asserts the resulting draft is savable.
 */
describe("the panel's click sequences produce savable drafts", () => {
  function draftOf(partial: Partial<LogicDraft> = {}): LogicDraft {
    return {
      id: "form-1",
      title: "Intake",
      description: "",
      fields: fieldList,
      settings: {},
      steps: [],
      endings: [],
      computed: [],
      logicTests: [],
      ...partial,
    };
  }

  it("adds a second ending before the default", () => {
    const withDefault = addEndingToDraft(draftOf()).draft;
    expect(withDefault.endings.map((ending) => ending.default)).toEqual([true]);

    const second = addEndingToDraft(withDefault).draft;
    expect(second.endings).toHaveLength(2);
    expect(second.endings[1]?.default).toBe(true);
    expect(draftProblems(draftDefinition(second))).toEqual([]);
  });

  it("adds a step after fields are assigned, in field order", () => {
    const assigned = draftOf({
      steps: [{ key: "one", title: "One", fields: ["name", "topic"] }],
    });
    const added = addStepToDraft(assigned);
    expect(added.problem).toBeNull();
    expect(added.draft.steps.map((step) => step.key)).toEqual(["one", "step_2"]);
    expect(added.draft.steps[1]?.fields).toEqual(["amount"]);
    expect(draftProblems(draftDefinition(added.draft))).toEqual([]);
  });

  it("inserts a new step where its field belongs, not at the end", () => {
    // Step `two` owns the last field; the free field sits before it, so appending would break `step_order`.
    const laterFirst = draftOf({
      steps: [{ key: "two", title: "Two", fields: ["amount"] }],
    });
    const added = addStepToDraft(laterFirst);
    expect(added.problem).toBeNull();
    expect(added.draft.steps.map((step) => step.key)).toEqual(["step_2", "two"]);
    expect(draftProblems(draftDefinition(added.draft))).toEqual([]);
  });

  it("refuses to create a step when no field is free", () => {
    const allAssigned = draftOf({
      steps: [{ key: "one", title: "One", fields: fieldList.map((field) => field.key) }],
    });
    const added = addStepToDraft(allAssigned);
    expect(added.problem).toContain("already belongs");
    expect(added.draft.steps).toHaveLength(1);
  });

  it("keeps the steps valid when a question is moved past another step's question", () => {
    const draft = draftOf({
      steps: [
        { key: "about", title: "About", fields: ["name"] },
        { key: "money", title: "Money", fields: ["topic"] },
      ],
    });
    // Move `name` below `topic`: the two steps swap order, and each step's own list stays sorted.
    const moved = moveFieldInDraft(draft, 0, 1);
    expect(moved.problem).toBeNull();
    expect(moved.draft.fields.map((field) => field.key)).toEqual([
      "topic",
      "name",
      "amount",
      "agree",
    ]);
    expect(moved.draft.steps.map((step) => step.key)).toEqual(["money", "about"]);
    expect(draftProblems(draftDefinition(moved.draft))).toEqual([]);
  });

  // --- multi-field steps: where "sort the steps" is not enough ---------------------------------------------

  /** `one=[name,topic]`, `two=[amount,agree]` — the shape that exposes interleaving. */
  function twoSpans(): LogicDraft {
    return draftOf({
      steps: [
        { key: "one", title: "One", fields: ["name", "topic"] },
        { key: "two", title: "Two", fields: ["amount", "agree"] },
      ],
    });
  }

  it("refuses a move that interleaves two multi-field steps", () => {
    // `topic` moved below `amount` would make the spans overlap: one={name,topic}, two={amount,agree} with
    // fields [name, amount, topic, agree] — no ordering of the step list satisfies the validator.
    const moved = moveFieldInDraft(twoSpans(), 1, 1);
    expect(moved.problem).toContain("interleave");
    // The refusal is a no-op: the draft is untouched, so Save still works.
    expect(moved.draft).toEqual(twoSpans());
    expect(draftProblems(draftDefinition(moved.draft))).toEqual([]);
  });

  it("accepts a move that keeps multi-field spans ordered", () => {
    // `agree` moved above `amount`: two's own list re-sorts to [agree, amount], spans stay disjoint and ordered.
    const moved = moveFieldInDraft(twoSpans(), 3, -1);
    expect(moved.problem).toBeNull();
    expect(moved.draft.steps.map((step) => [step.key, step.fields])).toEqual([
      ["one", ["name", "topic"]],
      ["two", ["agree", "amount"]],
    ]);
    expect(draftProblems(draftDefinition(moved.draft))).toEqual([]);
  });

  it("refuses a move above the question its own condition reads (P1-2)", () => {
    // Valid before the move: `topic` is conditional on `name`, which is declared above it. Moving `topic` up breaks
    // the forward-reference rule, so the gate refuses and the draft stays as it was.
    const conditional: LogicDraft = {
      ...twoSpans(),
      fields: fieldList.map((field, index) =>
        index === 1
          ? {
              ...field,
              visibleIf: { all: [{ field: "name", operator: "exists" }] },
            }
          : field,
      ),
    };
    expect(draftProblems(draftDefinition(conditional))).toEqual([]);
    const moved = moveFieldInDraft(conditional, 1, -1);
    expect(moved.problem).toContain("declared later");
    expect(moved.draft).toEqual(conditional);
    expect(draftProblems(draftDefinition(moved.draft))).toEqual([]);
  });

  it("refuses a new step for a free field that straddles another step's span", () => {
    // A step may own a non-adjacent subset (`one=[name, amount]`), so a free field can sit *between* its questions.
    const straddled = draftOf({
      steps: [{ key: "one", title: "One", fields: ["name", "amount"] }],
    });
    const added = addStepToDraft(straddled);
    expect(added.problem).toContain("sits between");
    expect(added.draft.steps).toHaveLength(1);
  });

  it("prunes a removed field from its step, dropping a step left empty", () => {
    const draft = draftOf({
      steps: [
        { key: "one", title: "One", fields: ["name"] },
        { key: "two", title: "Two", fields: ["topic", "amount"] },
      ],
    });
    const removed = removeFieldInDraft(draft, 0);
    expect(removed.problem).toBeNull();
    expect(removed.draft.fields.map((field) => field.key)).toEqual(["topic", "amount", "agree"]);
    // `one` lost its only question: keeping an empty step would be `invalid_step` for an action the operator took.
    expect(removed.draft.steps.map((step) => step.key)).toEqual(["two"]);
    expect(draftProblems(draftDefinition(removed.draft))).toEqual([]);

    const pruned = removeFieldInDraft(draft, 1);
    expect(pruned.draft.steps[1]?.fields).toEqual(["amount"]);
    expect(draftProblems(draftDefinition(pruned.draft))).toEqual([]);
  });

  it("refuses to remove a field that logic still reads, instead of silently pruning the reference", () => {
    // Deleting a question a condition depends on would change what the form decides. The gate refuses and names the
    // reference; the operator removes the clause first (a decision, not a repair).
    const referenced: LogicDraft = {
      ...twoSpans(),
      fields: fieldList.map((field, index) =>
        index === 1
          ? {
              ...field,
              requiredIf: { all: [{ field: "name", operator: "exists" }] },
            }
          : field,
      ),
    };
    const removed = removeFieldInDraft(referenced, 0);
    expect(removed.problem).toContain("unknown field");
    expect(removed.draft).toEqual(referenced);
  });

  it("rewrites every reference when a field key is renamed", () => {
    const draft = draftOf({
      fields: fieldList,
      steps: [{ key: "one", title: "One", fields: ["name", "topic"] }],
      computed: [{ key: "length", label: "Length", expression: { length: "name" } }],
      endings: [
        {
          key: "go",
          title: "Go",
          visibleIf: { all: [{ field: "name", operator: "exists" }] },
        },
        { key: "thanks", title: "Thanks", default: true },
      ],
      logicTests: [
        {
          name: "answered",
          data: { name: "Ada" },
          expect: {
            visible: ["name", "topic", "amount", "agree"],
            ending: "go",
          },
        },
      ],
    });
    const renamed = renameFieldKeyInDraft(draft, 0, "fullName");
    expect(renamed.problem).toBeNull();
    const next = renamed.draft;
    expect(next.fields[0]?.key).toBe("fullName");
    expect(next.steps[0]?.fields).toEqual(["fullName", "topic"]);
    expect(next.computed[0]?.expression).toEqual({ length: "fullName" });
    expect(next.endings[0]?.visibleIf).toEqual({
      all: [{ field: "fullName", operator: "exists" }],
    });
    // The recorded fixture follows the key in both its answers and its expectation, so it does not become stale.
    expect(next.logicTests[0]?.data).toEqual({ fullName: "Ada" });
    expect(next.logicTests[0]?.expect.visible).toEqual(["fullName", "topic", "amount", "agree"]);
    expect(draftProblems(draftDefinition(next))).toEqual([]);
  });

  it("rewrites both operands of a binary computed expression on rename (P1-1)", () => {
    // The editor offers a field operand on either side of every binary operator; renaming only the left one leaves
    // the right one dangling and the draft invalid.
    for (const operator of ["add", "sub", "mul", "div"] as const) {
      const draft: LogicDraft = {
        ...draftOf({
          computed: [
            {
              key: "total",
              label: "Total",
              expression: { [operator]: [{ field: "name" }, { field: "topic" }] } as never,
            },
          ],
        }),
      };
      const renamed = renameFieldKeyInDraft(draft, 1, "subject");
      expect({ operator, problem: renamed.problem }).toEqual({ operator, problem: null });
      expect({ operator, expression: renamed.draft.computed[0]?.expression }).toEqual({
        operator,
        expression: { [operator]: [{ field: "name" }, { field: "subject" }] },
      });
      expect(draftProblems(draftDefinition(renamed.draft))).toEqual([]);
    }
  });

  it("refuses a rename onto an existing key", () => {
    const renamed = renameFieldKeyInDraft(twoSpans(), 0, "topic");
    expect(renamed.problem).toContain("already a question");
    expect(renamed.draft).toEqual(twoSpans());
  });

  it("holds the invariant: from a valid draft, every action yields a valid draft or a refusal", () => {
    // The property the builder exists for, on a fixture that carries every construct the gate must judge: a
    // condition, a computed value, however many steps, a recorded fixture and two endings. Each entry is one click;
    // the accepted path must be savable, the refused path must explain itself and leave the draft untouched.
    const start: LogicDraft = {
      ...twoSpans(),
      computed: [{ key: "total", label: "Total", expression: { add: [{ field: "name" }, 1] } }],
      endings: [
        {
          key: "go",
          title: "Go",
          visibleIf: { all: [{ field: "topic", operator: "exists" }] },
        },
        { key: "thanks", title: "Thanks", default: true },
      ],
      // Recorded from the definition itself, so the fixture describes what the form actually does and the gate can
      // treat a stale expectation as the invalid draft it is.
      logicTests: [],
    };
    start.logicTests = [recordExpectation(start, "start", { name: "Ada" })];
    expect(draftProblems(draftDefinition(start))).toEqual([]);
    const actions: { name: string; run: () => { draft: LogicDraft; problem: string | null } }[] = [
      { name: "add step", run: () => addStepToDraft(start) },
      { name: "move down", run: () => moveFieldInDraft(start, 1, 1) },
      { name: "move up", run: () => moveFieldInDraft(start, 3, -1) },
      { name: "remove field", run: () => removeFieldInDraft(start, 3) },
      { name: "rename field", run: () => renameFieldKeyInDraft(start, 0, "fullName") },
      { name: "add ending", run: () => addEndingToDraft(start) },
    ];
    for (const action of actions) {
      const result = action.run();
      if (result.problem) {
        expect({ name: action.name, same: result.draft }).toEqual({
          name: action.name,
          same: start,
        });
        continue;
      }
      expect({ name: action.name, problems: draftProblems(draftDefinition(result.draft)) }).toEqual(
        { name: action.name, problems: [] },
      );
    }
  });
});

describe("a form with no endings is savable (P0)", () => {
  it("accepts an empty endings list — the container is optional, like an absent one", () => {
    // The admin normalises an untouched draft to `endings: []` (and that is also how "delete every ending" is
    // expressed). Refusing it made every legacy form unsavable the moment the editor opened.
    const draft: FormDefinitionDto = {
      title: "Legacy",
      fields: [{ key: "email", type: "email", label: "Email" }],
      steps: [],
      endings: [],
      computed: [],
      logicTests: [],
      settings: {},
    };
    expect(draftProblems(draft)).toEqual([]);
    expect(
      saveBody({
        ...draft,
        id: "form-1",
        description: "",
        settings: draft.settings ?? {},
        steps: draft.steps ?? [],
        endings: draft.endings ?? [],
        computed: draft.computed ?? [],
        logicTests: draft.logicTests ?? [],
      }),
    ).toMatchObject({
      endings: [],
      steps: [],
      computed: [],
      logicTests: [],
    });
  });
});

describe("the save/publish body names the form it writes (DEF-WB-2)", () => {
  const draft: LogicDraft = {
    id: "form-1",
    title: "Spring workshop",
    description: "",
    fields: [
      { key: "name", type: "text", label: "Name" },
      { key: "email", type: "email", label: "Email" },
    ],
    settings: {},
    steps: [],
    endings: [],
    computed: [],
    logicTests: [],
  };

  it("includes the draft's id, so the handler can address PUT /api/forms/:id and publish", () => {
    const body = saveBody(draft);
    expect(body.id).toBe("form-1");
    // Everything beside the id is exactly the definition: the id is the one extra field, not a renamed section.
    const { id: _id, ...definition } = body;
    expect(definition).toEqual(draftDefinition(draft));
  });

  it("keeps the id through a builder transition — the draft is the one object every click spreads", () => {
    // The regression dropped the id when `draftBody` became this builder; a transition must not become the next way
    // to lose it.
    const reordered = moveFieldInDraft(draft, 1, -1);
    expect(reordered.problem).toBeNull();
    expect(saveBody(reordered.draft).id).toBe("form-1");
  });
});

describe("new rows arrive valid", () => {
  it("gives a new step a field, not an empty list the server would refuse", () => {
    const step = blankStep([{ key: "one", title: "One", fields: ["name"] }], fieldList);
    expect(step.fields).toEqual(["topic"]);
  });

  it("gives a second ending a starter condition — only the fallback may be unconditional", () => {
    const first = blankEnding([], fieldList);
    expect(first.default).toBe(true);

    const second = blankEnding([{ key: "thanks", title: "Thanks", default: true }], fieldList);
    expect(second.default).toBeUndefined();
    expect(second.visibleIf).toBeDefined();
  });

  it("keeps step fields in declaration order when a field is removed and re-added", () => {
    expect(sortStepFields(["amount", "name", "topic"], fieldList)).toEqual([
      "name",
      "topic",
      "amount",
    ]);
  });
});

describe("promoting the default", () => {
  const endings: FormEndingDto[] = [
    {
      key: "tuition",
      title: "Tuition",
      visibleIf: { all: [{ field: "topic", operator: "equals", value: "tuition" }] },
    },
    {
      key: "enrol",
      title: "Enrol",
      visibleIf: { all: [{ field: "topic", operator: "equals", value: "studio" }] },
    },
    { key: "thanks", title: "Thanks", default: true },
  ];

  it("moves a conditional ending to the end and makes it the default", () => {
    const promoted = promoteDefault(endings, "tuition", fieldList);
    expect(promoted.problem).toBeNull();
    expect(promoted.endings.map((ending) => ending.key)).toEqual(["enrol", "thanks", "tuition"]);
    expect(promoted.endings[2]?.default).toBe(true);
    // The default never takes a condition...
    expect(promoted.endings[2]?.visibleIf).toBeUndefined();
    // ...and the demoted fallback is given a starter condition rather than left unconditional, which would make it
    // an ending that always matches — the draft the server refuses.
    expect(promoted.endings[1]?.visibleIf).toBeDefined();
    expect(
      draftProblems({
        title: "Intake",
        fields: fieldList,
        endings: promoted.endings,
      } as never),
    ).toEqual([]);
  });

  it("explains the promotion it cannot make", () => {
    const promoted = promoteDefault(endings, "tuition", []);
    expect(promoted.problem).toContain("cannot become the fallback");
    expect(promoted.endings).toHaveLength(3);
  });
});

describe("draftProblems is the server's own validator", () => {
  it("lists nothing for a savable draft", () => {
    const draft: FormDefinitionDto = {
      title: "Intake",
      fields: [{ key: "email", type: "email", label: "Email" }],
      endings: [{ key: "thanks", title: "Thanks", default: true }],
    };
    expect(draftProblems(draft)).toEqual([]);
  });

  it("lists the reason Save is disabled, in the server's words", () => {
    const draft: FormDefinitionDto = {
      title: "Intake",
      fields: [{ key: "email", type: "email", label: "Email" }],
      steps: [{ key: "empty", title: "Empty", fields: [] }],
    };
    expect(draftProblems(draft)).toContainEqual(expect.stringContaining("empty"));
  });
});

describe("outcome bands", () => {
  it("offers computed values as condition choices for endings", () => {
    expect(
      computedChoices([{ key: "score", label: "Score", expression: { const: 1 } }]).map(
        (choice) => [choice.key, choice.type],
      ),
    ).toEqual([["score", "number"]]);
  });
});

describe("labels are props, never literals", () => {
  it("merges overrides over the defaults, including the operator maps", () => {
    const labels = resolveLabels({ addCondition: "Add a rule", operators: { equals: "=" } });
    expect(labels.addCondition).toBe("Add a rule");
    expect(labels.operators.equals).toBe("=");
    // An untouched operator keeps its default.
    expect(labels.operators.gte).toBe("is at least");
  });

  it("the editor renders no default label literal of its own", () => {
    // The merge test above cannot see a copy that was hardcoded in the TSX instead of read from `labels`, so the
    // source is scanned: every default string must appear only in the defaults table, never in the component.
    const editor = readFileSync(
      fileURLToPath(new URL("./logic-editor.tsx", import.meta.url)),
      "utf8",
    );
    const literals = [
      ...Object.values(LOGIC_LABELS).filter((value): value is string => typeof value === "string"),
      ...Object.values(LOGIC_LABELS.operators),
      ...Object.values(LOGIC_LABELS.expressions),
      // A single lowercase word is an AST/operator key and appears in the component as logic, not as copy
      // (`"round"`, `"sum"`, `"true"`); everything else is user-visible text.
    ].filter((value) => !/^[a-z]+$/.test(value));
    const leaked = literals.filter(
      (value) => editor.includes(`"${value}"`) || editor.includes(`>${value}<`),
    );
    expect(leaked).toEqual([]);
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

    // Change the branch and the recorded case no longer describes the form.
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
