/**
 * JSON-safe cloning used before any payload is hashed, inlined or offloaded.
 *
 * Trace input is arbitrary caller data: circular references, BigInt and non-finite numbers must
 * never break the agent run just because it is being traced. The walker makes the value safe and
 * bounded in depth; a `redactKey` callback lets the payload policy replace sensitive fields.
 */

export const TRACE_REDACTED_MARKER = "[REDACTED]";
export const TRACE_MAX_DEPTH_MARKER = "[MaxDepth]";
export const TRACE_CIRCULAR_MARKER = "[Circular]";

export interface JsonSafeOptions {
  /** Maximum object/array nesting; deeper values become {@link TRACE_MAX_DEPTH_MARKER}. */
  maxDepth?: number;
  /** Return true for keys whose value must be replaced with {@link TRACE_REDACTED_MARKER}. */
  redactKey?: (key: string) => boolean;
}

const DEFAULT_MAX_DEPTH = 12;

function walk(
  value: unknown,
  depth: number,
  maxDepth: number,
  ancestors: WeakSet<object>,
  redactKey: ((key: string) => boolean) | undefined,
): unknown {
  if (value === null || value === undefined) return null;
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return value;
  if (kind === "number") return Number.isFinite(value) ? value : null;
  if (kind === "bigint") return (value as bigint).toString();
  if (kind === "function" || kind === "symbol") return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (depth >= maxDepth) return TRACE_MAX_DEPTH_MARKER;
  if (ancestors.has(value as object)) return TRACE_CIRCULAR_MARKER;

  if (Array.isArray(value)) {
    ancestors.add(value);
    const items = value.map((item) => walk(item, depth + 1, maxDepth, ancestors, redactKey));
    ancestors.delete(value);
    return items;
  }

  if (value instanceof Map) {
    ancestors.add(value);
    const mapped: Record<string, unknown> = Object.create(null);
    for (const [entryKey, entryValue] of value) {
      const key = String(entryKey);
      mapped[key] = redactKey?.(key)
        ? TRACE_REDACTED_MARKER
        : walk(entryValue, depth + 1, maxDepth, ancestors, redactKey);
    }
    ancestors.delete(value);
    return mapped;
  }

  if (value instanceof Set) {
    ancestors.add(value);
    const items = [...value].map((item) => walk(item, depth + 1, maxDepth, ancestors, redactKey));
    ancestors.delete(value);
    return items;
  }

  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = Object.create(null);
  ancestors.add(source);
  for (const key of Object.keys(source)) {
    out[key] = redactKey?.(key)
      ? TRACE_REDACTED_MARKER
      : walk(source[key], depth + 1, maxDepth, ancestors, redactKey);
  }
  ancestors.delete(source);
  return out;
}

export function toJsonSafe(value: unknown, options: JsonSafeOptions = {}): unknown {
  return walk(
    value,
    0,
    options.maxDepth ?? DEFAULT_MAX_DEPTH,
    new WeakSet<object>(),
    options.redactKey,
  );
}

/** JSON text for a safe value; `undefined` and non-JSON primitives become `"null"`. */
export function stringifyJsonSafe(value: unknown, options: JsonSafeOptions = {}): string {
  const text = JSON.stringify(toJsonSafe(value, options));
  return text === undefined ? "null" : text;
}
