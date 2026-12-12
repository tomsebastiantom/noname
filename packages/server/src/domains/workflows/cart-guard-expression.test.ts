import { createCommerceStateMachineGuards } from "@noname/verticals/commerce";
import {
  CART_GUARD_CORPUS,
  CART_GUARD_DROPPED_CLASSES,
  CART_GUARD_EQUIVALENCE,
  CART_PAYMENT_GUARD_NAME,
  classifyCartGuardCase,
  declaredCartGuardVerdict,
} from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import { CART_GUARD_EXPR, COMMERCE_GUARD_TRANSLATIONS } from "./compile-test-helpers";
import { compileTransformExpression } from "./expressions";

/**
 * The other half of RFC-WORKFLOW-006 §7 step 1: **the shipped expression is the declaration the vertical records**.
 *
 * The vertical's differential test proves the declaration (its verdict function) against the real predicate. This file
 * closes the remaining gap, which needs an expression engine only this package has:
 *
 * 1. `CART_GUARD_EQUIVALENCE.expr` — the string the translator ships — evaluated by **the runner's own JSONata compiler**
 *    over the vertical's corpus, must produce `declaredCartGuardVerdict`'s answer. If the two drift, this fails; the
 *    transcription cannot become a second source of truth silently.
 * 2. The same evaluation against the **real predicate** must classify identically to the vertical's differential test,
 *    with the same named classes. So "the document is equivalent except for these known false negatives" is a claim this
 *    package verifies against the expression it actually ships, not against a copy of it in a fixture.
 * 3. `COMMERCE_GUARD_TRANSLATIONS` — the translator input the parity and execution suites use — carries that exact string,
 *    which is what makes the parity harness's `checkExpr === declaration.expr` row a statement about the moved
 *    declaration rather than about a fixture.
 *
 * Scope: the translator emits the guard's params as a fact (`facts.guard_awaiting_payment`) and the transition input as
 * `input`, so the expression is evaluated over `{ facts, input }` — the same shape `translate-parity.ts` evaluates the
 * effect and params expressions over.
 */

const expression = compileTransformExpression(CART_GUARD_EQUIVALENCE.expr);

async function shippedVerdict(
  context: Record<string, unknown>,
  params: Record<string, unknown>,
): Promise<boolean> {
  const value = await expression.evaluate({
    facts: { guard_awaiting_payment: params },
    input: { context, params },
  });
  return value === true;
}

/** Does the shipped expression return a boolean for this case (rather than throwing)? P1-7: it must, always. */
async function shippedIsBoolean(
  context: Record<string, unknown>,
  params: Record<string, unknown>,
): Promise<boolean> {
  try {
    const value = await shippedVerdict(context, params);
    return typeof value === "boolean";
  } catch {
    return false;
  }
}

const predicateGuard = createCommerceStateMachineGuards()[CART_PAYMENT_GUARD_NAME];

function predicateVerdict(
  context: Record<string, unknown>,
  params: Record<string, unknown>,
): boolean {
  return predicateGuard({ instance: { context }, params }).passed;
}

describe("the shipped cart guard expression: JSONata vs the declaration and the predicate", () => {
  it("is **total**: a boolean for every recorded shape, never a throw (round 2, P1-7)", async () => {
    // An expression that throws inside the runner fails the *run*, which has a different operational signature from a
    // rejection step — and `$uppercase`/`and` did throw on the non-string currency the engine can store.
    const threw: string[] = [];
    for (const testCase of CART_GUARD_CORPUS) {
      if (!(await shippedIsBoolean(testCase.context, testCase.params))) threw.push(testCase.name);
    }
    const probes: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      [
        "no guard params materialised at all",
        { checkoutAmount: 1000, checkoutCurrency: "CAD" },
        {},
      ],
      ["non-string amount on both sides", { checkoutAmount: true }, { amount: true }],
      [
        "null stored currency",
        { checkoutAmount: 1000, checkoutCurrency: null },
        { amount: 1000, currency: "CAD" },
      ],
      [
        "non-string provider amount",
        { checkoutAmount: 1000, checkoutCurrency: "CAD" },
        { amount: {}, currency: "CAD" },
      ],
    ];
    for (const [name, context, params] of probes) {
      if (!(await shippedIsBoolean(context, params))) threw.push(name);
    }
    expect(threw).toEqual([]);
  });

  it("evaluates to the declaration's verdict on every corpus case — one source of truth, no transcription drift", async () => {
    const drift: string[] = [];
    for (const testCase of CART_GUARD_CORPUS) {
      const shipped = await shippedVerdict(testCase.context, testCase.params);
      const declared = declaredCartGuardVerdict(testCase.context, testCase.params);
      if (shipped !== declared)
        drift.push(`${testCase.name}: shipped ${shipped} vs declared ${declared}`);
    }
    expect(drift).toEqual([]);
  });

  it("classifies identically to the vertical's differential test against the real predicate", async () => {
    const unexpected: string[] = [];
    const classes = new Set<string>();
    for (const testCase of CART_GUARD_CORPUS) {
      const divergence = classifyCartGuardCase(
        testCase,
        await shippedVerdict(testCase.context, testCase.params),
        predicateVerdict(testCase.context, testCase.params),
      );
      if (divergence.kind === "unexpected") {
        unexpected.push(
          `${testCase.name}: shipped ${divergence.declared} vs predicate ${divergence.predicate}`,
        );
      }
      if (divergence.kind === "known-divergence") classes.add(divergence.class);
    }
    expect(unexpected).toEqual([]);
    // The same class set the vertical's test derives, seen from the shipped string.
    expect(classes).toEqual(
      new Set([
        "malformed-checkout-snapshot",
        "unsafe-integer-amount",
        "snapshot-totals-precedence",
        "invalid-stored-currency",
        "currency-normalisation",
        "non-string-stored-currency",
      ]),
    );
  });

  it("confirms the dropped classes are the permissive direction, from the shipped expression", async () => {
    for (const name of CART_GUARD_DROPPED_CLASSES) {
      const testCase = CART_GUARD_CORPUS.find((candidate) => candidate.knownDivergence === name);
      expect(testCase, `${name} has no corpus case`).toBeDefined();
      if (!testCase) continue;
      expect(await shippedVerdict(testCase.context, testCase.params), name).toBe(true);
      expect(predicateVerdict(testCase.context, testCase.params), name).toBe(false);
    }
  });

  it("is the exact string the translator input carries — what the parity harness compares the document against", () => {
    expect(CART_GUARD_EXPR).toBe(CART_GUARD_EQUIVALENCE.expr);
    expect(COMMERCE_GUARD_TRANSLATIONS).toHaveLength(1);
    expect(COMMERCE_GUARD_TRANSLATIONS[0]).toMatchObject({
      guard: CART_PAYMENT_GUARD_NAME,
      kind: "expression",
      unproven: true,
      expr: CART_GUARD_EQUIVALENCE.expr,
    });
  });
});
