import { createHash } from "node:crypto";

/**
 * Canonical JSON (RFC 8785 semantics, restricted to what we emit) — the bytes every digest in this system
 * is computed over.
 *
 * Lives in `shared` because two domains now depend on identical bytes: release attestations and the
 * tamper-evident audit chain. If those two ever disagree about serialisation, both records become
 * unverifiable in exactly the situation they exist for.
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

/** SHA-256 of the UTF-8 bytes of `text`, lowercase hex. */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Domain-scoped digest over a canonical structure. The caller supplies the domain and a verifier must use
 * the same string — that is what keeps a digest of one kind from being passed off as another.
 */
export function digestOf(value: unknown, domain: string): string {
  return sha256Hex(domain + canonicalizeJson(value));
}
