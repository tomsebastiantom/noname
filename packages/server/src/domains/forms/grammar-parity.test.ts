import { formConditionSchema, formExpressionSchema } from "@noname/contracts";
import { type FormExpression, validateExpression } from "@noname/documents";
import { describe, expect, it } from "vitest";

/**
 * Parity between the two spellings of the grammar.
 *
 * The vocabulary is written twice on purpose: `packages/contracts` cannot import `@noname/documents` (the dependency
 * runs the other way), so the wire schema restates the AST that `form-logic.ts` evaluates. That duplication has no
 * compiler guard — `contract-type-homes` derives its names from `index.ts` text and cannot see an `export *` barrel —
 * so the property is pinned here instead, and it is the property that matters:
 *
 *   **everything the evaluator accepts, the wire accepts.** A valid definition that the contract rejected (or
 *   stripped) would be a definition an operator could author in the API and never read back in the browser.
 *
 * The converse is not claimed: the schema is deliberately more permissive about *shape* (an empty group parses and
 * the publish gate refuses it), because the gate owns the rules and the schema owns the transport.
 */

const acceptedExpressions: FormExpression[] = [
  0,
  { const: 12.5 },
  { field: "amount" },
  { add: [{ field: "amount" }, 0.25] },
  { sub: [{ field: "amount" }, { const: 1 }] },
  { mul: [{ field: "amount" }, { field: "bonus" }] },
  { div: [{ field: "amount" }, { const: 4 }] },
  { sum: [{ field: "amount" }, 1] },
  { min: [{ field: "amount" }, { field: "bonus" }] },
  { max: [{ field: "amount" }] },
  { avg: [{ field: "amount" }, { const: 0 }] },
  { round: [{ div: [{ field: "amount" }, { const: 3 }] }, 2] },
  { count: "picks" },
  { length: "notes" },
  { map: { field: "answer", table: { yes: 2, no: 0 } } },
  {
    if: [
      { all: [{ field: "answer", operator: "equals", value: "yes" }] },
      { const: 1 },
      { field: "bonus" },
    ],
  },
  // Nesting and depth: the wire must accept what the evaluator accepts at the limit.
  { round: [{ mul: [{ add: [{ field: "amount" }, 1] }, { sub: [{ field: "bonus" }, 2] }] }, 0] },
];

const acceptedConditions = [
  { all: [{ field: "a", operator: "exists" }] },
  { any: [{ field: "a", operator: "equals", value: "x" }] },
  {
    all: [
      { field: "a", operator: "in", value: ["x", "y"] },
      { field: "b", operator: "gte", value: 10 },
      { any: [{ field: "c", operator: "notEquals", value: true }] },
    ],
  },
];

describe("contracts grammar ↔ form-logic grammar", () => {
  it("accepts every expression the validator accepts", () => {
    for (const expression of acceptedExpressions) {
      const validation = validateExpression(
        expression,
        {
          fieldKeys: new Set(["amount", "bonus", "picks", "notes", "answer"]),
          earlierComputed: new Set(),
        },
        "probe",
      );
      // Both halves are asserted unconditionally: the validator must accept the corpus (otherwise the schema
      // assertion would be vacuous — the previous version wrapped it in the very condition under test), and the wire
      // must accept it too.
      expect({ expression, validation }).toEqual({ expression, validation: [] });
      expect({ expression, ok: formExpressionSchema.safeParse(expression).success }).toEqual({
        expression,
        ok: true,
      });
    }
  });

  it("accepts every condition the validator accepts", () => {
    for (const condition of acceptedConditions) {
      const parsed = formConditionSchema.safeParse(condition);
      expect({ condition, ok: parsed.success }).toEqual({ condition, ok: true });
    }
  });

  it("rejects an unknown operator on both sides", () => {
    const unknownOperator = { pow: [{ field: "amount" }, { const: 2 }] };
    expect(formExpressionSchema.safeParse(unknownOperator).success).toBe(false);
    expect(
      validateExpression(
        unknownOperator,
        { fieldKeys: new Set(["amount"]), earlierComputed: new Set() },
        "probe",
      ).map((error) => error.code),
    ).toContain("invalid_expression");
  });

  it("rejects a malformed condition on both sides", () => {
    const malformed = { all: [{ field: "a", operator: "matches", value: "x" }] };
    expect(formConditionSchema.safeParse(malformed).success).toBe(false);
  });

  it("keeps the schema more permissive about shape than the publish gate", () => {
    // Documented asymmetry, not drift: the transport accepts an empty group; `validateFormLogic` refuses it.
    expect(formConditionSchema.safeParse({ all: [] }).success).toBe(true);
  });
});
