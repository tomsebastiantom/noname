/**
 * Canonical JSON (RFC 8785 semantics, restricted to what we emit) — the bytes every signature, digest and
 * tamper-evident chain link in this system is computed over.
 *
 * This lives in the signing package because the package owns **what bytes are signed**, not only the signature
 * over them: two signers and a future verifier must agree on the serialisation, and the only canonicalizer used to
 * sit in a Node-only module the package could not import (SIG-01).
 *
 * Restrictions are deliberate; each one would otherwise fail silently:
 * - plain objects and arrays only — no `Date`, `Map`, class instances (callers pass ISO strings);
 * - no `undefined`, functions, symbols or BigInt;
 * - non-finite numbers rejected (`JSON.stringify(NaN)` would emit `null`);
 * - numbers via ECMAScript number-to-string, which is what RFC 8785 requires (`-0` → `"0"`).
 */
export function canonicalizeJson(value: unknown): string {
  return writeCanonical(value, new Set<object>());
}

function writeCanonical(value: unknown, stack: Set<object>): string {
  if (value === null) return "null";

  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number": {
      if (!Number.isFinite(value)) {
        throw new TypeError(`non-finite number cannot be canonicalised: ${String(value)}`);
      }
      return JSON.stringify(value) as string;
    }
    case "string":
      return JSON.stringify(value) as string;
    case "object":
      break;
    default:
      throw new TypeError(`unsupported value type in canonical JSON: ${typeof value}`);
  }

  const container = value as object;
  if (stack.has(container)) {
    throw new TypeError("circular structure cannot be canonicalised");
  }
  stack.add(container);

  try {
    if (Array.isArray(container)) {
      return `[${container.map((item) => writeCanonical(item, stack)).join(",")}]`;
    }

    const prototype = Object.getPrototypeOf(container);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError(
        `only plain objects can be canonicalised (got ${prototype?.constructor?.name ?? "unknown"}); ` +
          "serialise dates and class instances explicitly",
      );
    }

    const record = container as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${writeCanonical(record[key], stack)}`)
      .join(",")}}`;
  } finally {
    stack.delete(container);
  }
}
