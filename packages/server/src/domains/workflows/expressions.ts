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

/** Compile once per execution site; the validator uses the same parser. */
export function compileTransformExpression(expr: string) {
  return jsonata(expr);
}
