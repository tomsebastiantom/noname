/**
 * Money conversion for the commerce UI.
 *
 * There were two client-side conversions: `formatMinorAmount` re-derived the exponent with `Intl` and divided inline,
 * while the cart totals accumulated in minor units with its own copy. One module, one rule, so a displayed total and a
 * computed total cannot disagree (VER-07).
 *
 * The server's `@noname/verticals/commerce/money` is the same rule; the two cannot share a module until the extension
 * package may depend on it (decision §36 family — blocked on adding a workspace dependency).
 */

const CURRENCY_EXPONENT: Record<string, number> = {
  // CLDR's zero-decimal currencies; everything else is 2 unless the caller supplies an exponent.
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  UYI: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  // Three-decimal currencies.
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
};

export function currencyExponent(currency: string): number {
  const normalized = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized)) throw new Error("Currency must be an ISO-4217 code");
  return CURRENCY_EXPONENT[normalized] ?? 2;
}

/** Major units (`12.50`, or the string the catalogue stores) → minor units, or null when it cannot be represented. */
export function toMinorUnits(
  price: number | string,
  currency: string,
  exponent?: number,
): number | null {
  const digits = exponent ?? currencyExponent(currency);
  const text = typeof price === "number" ? price.toString() : price.trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) return null;

  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > digits) return null;

  const value = Number(`${whole}${fraction.padEnd(digits, "0")}`);
  return Number.isSafeInteger(value) ? value : null;
}

/** Minor units → major units. Exact by construction: an integer divided by its own power of ten. */
export function fromMinorUnits(amountMinor: number, currency: string, exponent?: number): number {
  if (!Number.isSafeInteger(amountMinor))
    throw new Error("Amount must be an integer in minor units");
  return amountMinor / 10 ** (exponent ?? currencyExponent(currency));
}
