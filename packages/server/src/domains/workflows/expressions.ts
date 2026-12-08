import jsonata from "jsonata";

/**
 * Transform expressions are JSONata — pure, total, no I/O (RFC-WORKFLOW-001 §12).
 *
 * The determinism denylist is deliberate: an audit record replays facts, so a transform that reads the
 * clock or a random source would make the same run unreproducible. `$eval` is refused outright rather
 * than sandboxed.
 *
 * This lives beside the contract, not inside it: the document grammar validates an expression, the runner
 * compiles one, and neither should make the published contract import an expression engine.
 */
const NON_DETERMINISTIC = /\$(now|millis|random|eval|env)\s*\(/;

export function validateTransformExpression(expr: string): string | null {
  if (NON_DETERMINISTIC.test(expr)) {
    return "The expression calls $now/$millis/$random/$eval/$env; a transform must be a pure mapping.";
  }
  try {
    jsonata(expr);
    return null;
  } catch (cause) {
    return `The JSONata expression does not parse: ${cause instanceof Error ? cause.message : String(cause)}`;
  }
}

/**
 * Compiled expressions, keyed by the expression **text**.
 *
 * A step's expression is a string in an immutable document version, and JSONata's cost is in the **parse**: `evaluate`
 * builds a fresh frame per call, so one compiled expression can be evaluated any number of times, but compiling one costs
 * milliseconds. Before this cache, every transform step compiled its own expression again — and the shadow measurement
 * (RFC-WORKFLOW-006 §7 step 4, L30) showed what that meant for the inline model: **p95 217 ms per translated cart
 * transition**, an order of magnitude over the cutover's budget, of which ~99% was re-parsing 2–4 expressions per run.
 *
 * The cache is bounded because the key is data an operator can author: a tenant with many workflow versions would otherwise
 * keep one compiled AST per distinct expression for the life of the process. Eviction is insertion-order (a Map iterates in
 * insertion order), which is the cheapest thing that stays bounded; an expression evicted while in use is still referenced by
 * its caller and simply recompiles next time.
 *
 * **Why this is safe, stated rather than assumed:** `jsonata(expr)` returns an expression object whose `evaluate(input,
 * bindings)` builds its own execution frame, so evaluating the same object twice cannot carry state across calls. Nothing in
 * this codebase calls `.assign()` (which *would* mutate shared bindings), and `$error` throws per invocation.
 */
const MAX_COMPILED_EXPRESSIONS = 500;
const compiled = new Map<string, ReturnType<typeof jsonata>>();

/** Compile once per execution site; the validator uses the same parser. */
export function compileTransformExpression(expr: string): ReturnType<typeof jsonata> {
  const cached = compiled.get(expr);
  if (cached) {
    // Refresh the insertion order so the hot expressions are the last to be evicted.
    compiled.delete(expr);
    compiled.set(expr, cached);
    return cached;
  }
  const expression = jsonata(expr);
  compiled.set(expr, expression);
  if (compiled.size > MAX_COMPILED_EXPRESSIONS) {
    const oldest = compiled.keys().next().value;
    if (oldest !== undefined) compiled.delete(oldest);
  }
  return expression;
}

/** How many expressions are compiled and cached — read by the measurement harness and its test. */
export function compiledExpressionCount(): number {
  return compiled.size;
}
