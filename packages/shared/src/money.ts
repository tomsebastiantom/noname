/**
 * One money rule for every runtime (VER-07).
 *
 * The server and the client each grew a conversion. They were not the same contract, which is why neither could simply import the other:
 *
 *   · the server only ever sees trusted amounts, so a price it cannot represent should **fail loudly** — `toMinorUnits` throws.
 *   · the catalogue stores prices as text, so a value it cannot represent is an ordinary outcome — `tryToMinorUnits` returns `null`.
 *
 * Both live here so there is one exponent source (CLDR through `Intl`, not a hand-kept table that a currency change can stale) and one conversion
 * implementation. The strict/try pairing follows the same shape as zod's `parse` / `safeParse`.
 */

/** Column prefix of the ISO-4217 code, validated and upper-cased. */
export function normalizeCurrency(currency: string): string {
  const normalized = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized)) throw new Error("Currency must be an ISO-4217 code");
  if (!new Set(Intl.supportedValuesOf("currency")).has(normalized)) {
    throw new Error(`Currency ${normalized} is not a recognized ISO-4217 code`);
  }
  return normalized;
}

/** Minor-unit exponent the runtime's CLDR data gives this currency. */
export function currencyExponent(currency: string): number {
  const resolved = new Intl.NumberFormat("en", {
    style: "currency",
    currency: normalizeCurrency(currency),
  }).resolvedOptions();
  const exponent = resolved.maximumFractionDigits ?? 2;
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 3) {
    throw new Error(`Unsupported currency exponent for ${currency}`);
  }
  return exponent;
}

/** Minor units → major units. Exact by construction: an integer over its own power of ten. */
export function fromMinorUnits(amountMinor: number, currency: string, exponent?: number): number {
  if (!Number.isSafeInteger(amountMinor))
    throw new Error("Amount must be an integer in minor units");
  const digits = exponent ?? currencyExponent(currency);
  if (!Number.isInteger(digits) || digits < 0 || digits > 3)
    throw new Error("Invalid currency exponent");
  return amountMinor / 10 ** digits;
}

/** Major units → minor units for trusted input: throws when the price cannot be represented, and says which reason. */
export function toMinorUnits(price: number, currency: string, exponent?: number): number {
  if (!Number.isFinite(price) || price < 0) throw new Error("Price must be a non-negative number");
  const converted = tryToMinorUnits(price, currency, exponent);
  if (converted !== null) return converted;
  // The remaining failure mode is precision: more decimal places than the currency has.
  throw new Error(`Price has more precision than ${currency} allows`);
}

/** Major units → minor units for text that may not be representable: `null` instead of throwing. */
export function tryToMinorUnits(
  price: number | string,
  currency: string,
  exponent?: number,
): number | null {
  if (typeof price === "number" && (!Number.isFinite(price) || price < 0)) return null;
  const digits = exponent ?? currencyExponent(currency);
  if (!Number.isInteger(digits) || digits < 0 || digits > 3) return null;
  const text = typeof price === "number" ? price.toString() : price.trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > digits) return null;
  const value = Number(`${whole}${fraction.padEnd(digits, "0")}`);
  return Number.isSafeInteger(value) ? value : null;
}
