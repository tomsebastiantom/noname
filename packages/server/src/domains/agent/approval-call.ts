import { createHash } from "node:crypto";

/**
 * AR-AA1: the canonical identity of one concrete guarded tool call (RFC I4).
 *
 * A decision is bound to the provider `toolCallId`, the tool, and this canonical hash of the
 * model's **validated** arguments. The hash is what prevents a decision from being reused for a
 * different call: the resumed execution matches a guarded call to its decided item by
 * `(tool, argsHash)`, never by the tool name alone.
 */
export const ARGS_PREVIEW_MAX_BYTES = 2_000;
export const ARGS_PREVIEW_MAX_STRING = 500;

const REDACTED = "[redacted]";

const SECRET_KEY =
  /(token|secret|password|passwd|api[-_]?key|authorization|cookie|credential|session)/i;

/**
 * Deterministic JSON with sorted object keys (JSON.stringify preserves insertion order, and the
 * model is free to order object keys differently across turns). Undefined members are omitted so
 * the hash is stable after Zod parsing strips unknown keys.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (Array.isArray(value)) {
    return `[${value.map((entry) => (entry === undefined ? "null" : canonicalJson(entry))).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return "null";
}

/** `sha256:<hex>` over the canonical argument object. */
export function argsHashOf(args: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalJson(args)).digest("hex")}`;
}

function redactPreviewValue(value: unknown, key: string | null): unknown {
  if (key !== null && SECRET_KEY.test(key)) return REDACTED;
  if (typeof value === "string") {
    return value.length > ARGS_PREVIEW_MAX_STRING
      ? `${value.slice(0, ARGS_PREVIEW_MAX_STRING)}…`
      : value;
  }
  if (Array.isArray(value)) return value.map((entry) => redactPreviewValue(entry, null));
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(record).map(([nestedKey, nestedValue]) => [
        nestedKey,
        redactPreviewValue(nestedValue, nestedKey),
      ]),
    );
  }
  return value;
}

/**
 * A bounded, redacted preview for the human reader. It is **not** the decision identity (the
 * hash is); when the redacted object still exceeds the byte bound the preview is replaced with a
 * truncated marker rather than an unbounded payload.
 */
export function argsPreviewOf(
  args: unknown,
  maxBytes: number = ARGS_PREVIEW_MAX_BYTES,
): Record<string, unknown> {
  const redacted = redactPreviewValue(args, null);
  const record =
    redacted && typeof redacted === "object" && !Array.isArray(redacted)
      ? (redacted as Record<string, unknown>)
      : { value: redacted };
  const serialized = JSON.stringify(record);
  if (Buffer.byteLength(serialized, "utf8") <= maxBytes) return record;
  return {
    truncated: true,
    preview: serialized.slice(0, Math.max(0, maxBytes)),
  };
}
