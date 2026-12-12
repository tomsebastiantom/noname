import { describe, expect, it } from "vitest";
import { createCommerceStateMachineGuards } from "../capabilities";
import {
  CART_GUARD_CORPUS,
  CART_GUARD_DIVERGENCE_CLASSES,
  CART_GUARD_DROPPED_CLASSES,
  CART_PAYMENT_GUARD_NAME,
  classifyCartGuardCase,
  declaredCartGuardVerdict,
} from "./guard-equivalence";

/**
 * RFC-WORKFLOW-006 §7 step 1 — the **differential** test, beside the predicate.
 *
 * The declaration (`guard-equivalence.ts`) is what the translator ships for the cart's payment guard; this file is the
 * only place both sides run over the same inputs. It exists because the pre-L29 state was a fixture in a server test that
 * could check the declaration was *carried* and *executable* but never *equal* — the predicate and the expression never
 * met.
 *
 * The assertions are asymmetric on purpose: a divergence passes only when the case names a class **and** the direction is
 * the one the class table states. A class whose direction is wrong fails here, before a shadow ever reports it.
 */

const guard = createCommerceStateMachineGuards()[CART_PAYMENT_GUARD_NAME];

function predicateVerdict(
  context: Record<string, unknown>,
  params: Record<string, unknown>,
): boolean {
  return guard({ instance: { context }, params }).passed;
}

function divergenceOf(testCase: (typeof CART_GUARD_CORPUS)[number]) {
  return classifyCartGuardCase(
    testCase,
    declaredCartGuardVerdict(testCase.context, testCase.params),
    predicateVerdict(testCase.context, testCase.params),
  );
}

describe("cart payment guard: declared equivalence vs the predicate (differential)", () => {
  it("has no unexplained mismatch on any recorded case", () => {
    const unexpected = CART_GUARD_CORPUS.flatMap((testCase) => {
      const divergence = divergenceOf(testCase);
      return divergence.kind === "unexpected" ? [testCase.name] : [];
    });

    expect(unexpected).toEqual([]);
  });

  it("attributes every divergence to a named class, and every class has evidence in the corpus", () => {
    const diverged = CART_GUARD_CORPUS.flatMap((testCase) => {
      const divergence = divergenceOf(testCase);
      return divergence.kind === "known-divergence" ? [divergence.class] : [];
    });

    for (const dropped of diverged) {
      expect(Object.keys(CART_GUARD_DIVERGENCE_CLASSES)).toContain(dropped);
    }
    // The list cannot outlive the cases that justify it: a class with no corpus case fails here.
    expect(new Set(diverged)).toEqual(new Set(Object.keys(CART_GUARD_DIVERGENCE_CLASSES)));
  });

  it("names the dropped classes as known false negatives — the permissive direction, derived from the table", () => {
    expect(CART_GUARD_DROPPED_CLASSES).toEqual([
      "malformed-checkout-snapshot",
      "unsafe-integer-amount",
      "snapshot-totals-precedence",
      "invalid-stored-currency",
    ]);
    for (const name of CART_GUARD_DROPPED_CLASSES) {
      expect(CART_GUARD_DIVERGENCE_CLASSES[name].direction).toBe("false-negative");
    }
    // The one approximation that goes the other way is recorded too, and is not called a false negative.
    expect(CART_GUARD_DIVERGENCE_CLASSES["currency-normalisation"].direction).toBe("stricter");
    expect(CART_GUARD_DROPPED_CLASSES).not.toContain("currency-normalisation");
  });

  it("keeps each divergence in the direction its class states", () => {
    for (const testCase of CART_GUARD_CORPUS) {
      const declared = declaredCartGuardVerdict(testCase.context, testCase.params);
      const predicate = predicateVerdict(testCase.context, testCase.params);
      if (declared === predicate) continue;
      const named = testCase.knownDivergence;
      expect(named, `${testCase.name}: an unnamed divergence`).toBeDefined();
      if (!named) continue;
      const expected = CART_GUARD_DIVERGENCE_CLASSES[named].direction;
      expect(declared, `${testCase.name}: declared side`).toBe(expected === "false-negative");
      expect(predicate, `${testCase.name}: predicate side`).toBe(expected !== "false-negative");
    }
  });

  it("runs over a corpus, not one happy path — the counts are part of the evidence", () => {
    expect(CART_GUARD_CORPUS.length).toBe(19);
    expect(CART_GUARD_CORPUS.filter((testCase) => testCase.knownDivergence).length).toBe(8);
    expect(CART_GUARD_CORPUS.filter((testCase) => !testCase.knownDivergence).length).toBe(11);
  });

  it("the declaration is executable in the translator's scope: params under `facts`, context under `input`", () => {
    // The argument contract `translate.ts` gives the expression. (The JSONata side of the same scope is proved in
    // `packages/server/src/domains/workflows/cart-guard-expression.test.ts`.)
    expect(
      declaredCartGuardVerdict(
        { checkoutAmount: 1000, checkoutCurrency: "CAD" },
        { amount: 1000, currency: "cad" },
      ),
    ).toBe(true);
  });
});
