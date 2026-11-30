import { z } from "zod";
import { currencyExponent, normalizeCurrency } from "./money";

/**
 * The checkout snapshot — one schema, one parser, one type.
 *
 * A persisted snapshot was validated three ways with three different rules: one required `schemaVersion === 1` and a
 * `capturedAt`, one made `capturedAt` optional, and one checked neither and defaulted the exponent at its call site.
 * The rules disagreed, so `detailCompleteness` depended on which path looked, and the snapshot is the financial
 * record (VER-06).
 */
export const CHECKOUT_SNAPSHOT_SCHEMA_VERSION = 1;

export const checkoutLineSchema = z.record(z.string(), z.unknown());

export const checkoutSnapshotSchema = z
  .object({
    schemaVersion: z.literal(CHECKOUT_SNAPSHOT_SCHEMA_VERSION),
    currency: z.string(),
    minorUnitExponent: z.number().int().min(0).max(3),
    totalMinor: z.number().int().nonnegative(),
    lines: z.array(checkoutLineSchema),
    /** When the operator's price snapshot was taken; absent on snapshots written before it was recorded. */
    capturedAt: z.string().optional(),
  })
  .strict();

export type CheckoutSnapshot = z.infer<typeof checkoutSnapshotSchema>;

export type CheckoutSnapshotRead =
  | { ok: true; snapshot: CheckoutSnapshot }
  | { ok: false; reason: "absent" | "invalid" };

/**
 * Parse a stored snapshot.
 *
 * `strict` is deliberate: a field the writer adds is a contract change, and silently accepting it is how the three
 * validators drifted apart in the first place.
 */
export function readCheckoutSnapshot(value: unknown): CheckoutSnapshotRead {
  if (value === undefined || value === null) return { ok: false, reason: "absent" };

  const parsed = checkoutSnapshotSchema.safeParse(value);
  if (!parsed.success) return { ok: false, reason: "invalid" };

  // The currency is normalized here, once, instead of by every reader.
  let currency: string;
  try {
    currency = normalizeCurrency(parsed.data.currency);
  } catch {
    return { ok: false, reason: "invalid" };
  }

  return { ok: true, snapshot: { ...parsed.data, currency } };
}

/** The snapshot to persist: exponent derived from the currency rather than passed in by each caller. */
export function buildCheckoutSnapshot(input: {
  currency: string;
  totalMinor: number;
  lines: Array<Record<string, unknown>>;
  capturedAt?: string;
}): CheckoutSnapshot {
  const currency = normalizeCurrency(input.currency);
  return {
    schemaVersion: CHECKOUT_SNAPSHOT_SCHEMA_VERSION,
    currency,
    minorUnitExponent: currencyExponent(currency),
    totalMinor: input.totalMinor,
    lines: input.lines,
    capturedAt: input.capturedAt ?? new Date().toISOString(),
  };
}
