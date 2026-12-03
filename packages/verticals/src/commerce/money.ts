/**
 * Server-side money values (VER-07).
 *
 * The conversion rule itself lives in `@noname/shared` now — one exponent source (CLDR) and one implementation for both runtimes. What stays here is the
 * domain's value object: an amount in minor units paired with its currency and exponent, so a consumer cannot pick the wrong scalar or pair a currency with a
 * foreign exponent.
 */
export { currencyExponent, fromMinorUnits, normalizeCurrency, toMinorUnits } from "@noname/shared";

export const DEFAULT_CHECKOUT_CURRENCIES = ["CAD", "USD"] as const;

import { currencyExponent, fromMinorUnits, normalizeCurrency, toMinorUnits } from "@noname/shared";

export type Money = {
  readonly amountMinor: number;
  readonly currency: string;
  readonly minorUnitExponent: number;
};

export function money(amountMinor: number, currency: string, exponent?: number): Money {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new Error("Amount must be a non-negative integer in minor units");
  }
  const normalized = normalizeCurrency(currency);
  const minorUnitExponent = exponent ?? currencyExponent(normalized);
  if (!Number.isInteger(minorUnitExponent) || minorUnitExponent < 0 || minorUnitExponent > 3) {
    throw new Error("Invalid currency exponent");
  }
  return { amountMinor, currency: normalized, minorUnitExponent };
}

/** Human-readable decimal form, derived from the value object (never stored beside it). */
export function moneyMajor(value: Money): number {
  return fromMinorUnits(value.amountMinor, value.currency, value.minorUnitExponent);
}

/** Re-exported so existing server call sites keep their import path. */
export { toMinorUnits as toMinorUnitsStrict };
