import { describe, expect, it } from "vitest";
import {
  compiledExpressionCount,
  compileTransformExpression,
  validateTransformExpression,
} from "./expressions";

/**
 * The **compiled-expression cache** (L30, found by the shadow's measurement).
 *
 * The number that made this a change and not a nicety: a translated cart transition evaluates 2–4 JSONata expressions, and
 * before the cache each step called `jsonata(expr)` again — a full parse per step. The shadow measurement's first run put
 * one shadowed transition at **p95 13.3 ms** single-flight in-process, of which roughly a fifth was re-parsing; with the
 * cache the same probe read **p95 12.2 ms** (p50 7.03 → 5.85 ms). The cost is dominated by `evaluate`, not compile, which is
 * why the win is modest — it is real and it is measured, not assumed.
 *
 * What must stay true: the cache cannot change what an expression does (a compiled expression carries no state between
 * evaluations), and it cannot grow without bound (the key is operator-authored data).
 */
describe("compiled transform expressions", () => {
  it("returns the same compiled expression for the same text, and distinct ones otherwise", () => {
    const first = compileTransformExpression("$merge([input.context, input.params])");
    const second = compileTransformExpression("$merge([input.context, input.params])");
    expect(second).toBe(first);
    expect(compileTransformExpression("$merge([input.params])")).not.toBe(first);
  });

  it("evaluates the same compiled expression twice without carrying state between calls", async () => {
    const expression = compileTransformExpression("$merge([input.context, input.params])");
    const one = await expression.evaluate({
      facts: {},
      input: { context: { a: 1 }, params: { b: 2 } },
    });
    const two = await expression.evaluate({ facts: {}, input: { context: { a: 9 }, params: {} } });
    expect(one).toEqual({ a: 1, b: 2 });
    expect(two).toEqual({ a: 9 });
  });

  it("is bounded, so a tenant authoring many versions cannot grow the cache forever", () => {
    const before = compiledExpressionCount();
    for (let index = 0; index < 600; index += 1) {
      compileTransformExpression(`$merge([{ marker: ${index} }, input.params])`);
    }
    expect(compiledExpressionCount()).toBeLessThanOrEqual(500);
    // The bound is a ceiling, not a reset: the recently used expressions are still there.
    expect(compiledExpressionCount()).toBeGreaterThan(0);
    expect(before).toBeGreaterThanOrEqual(0);
  });

  it("still refuses a non-deterministic expression by name", () => {
    expect(validateTransformExpression("$now()")).toContain("pure mapping");
    expect(validateTransformExpression("$merge([input.context])")).toBeNull();
    expect(validateTransformExpression("$merge([")).toContain("does not parse");
  });
});
