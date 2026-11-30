/**
 * Cart arithmetic, out of the components (EXT-12).
 *
 * Both cart surfaces computed the total inline with
 * `sum + (row.product?.price ?? 0) * row.item.quantity` — unrounded floating-point money, silently treating an
 * unpriced product as free, and untestable because it lived inside a React component.
 *
 * The catalogue price is a major-unit decimal (`12.50`), so the total is accumulated in minor units with the currency's
 * own exponent before being presented as major units.
 */
export type PricedCartItem = {
  productId: string;
  quantity: number;
};

export type CartProductPrice = {
  price: number | string | null | undefined;
  currency?: string | null;
};

export type CartTotal = {
  /** Major units, ready to format. */
  total: number;
  /** Minor units, exact. */
  totalMinor: number;
  /** Lines whose product has no usable price — excluded from the total, reported so the UI can say so. */
  unpriced: string[];
};

const CURRENCY_EXPONENT: Record<string, number> = {
  // The currencies the checkout path supports (see `money.ts` in the verticals); anything else is 2.
};

export function currencyExponent(currency: string): number {
  return CURRENCY_EXPONENT[currency.toUpperCase()] ?? 2;
}

/** `12.50` → 1250; `12.499` and non-numeric input are rejected rather than rounded silently. */
export function toMinorUnits(price: number | string, currency: string): number | null {
  const exponent = currencyExponent(currency);
  const text = typeof price === "number" ? price.toString() : price.trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) return null;

  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > exponent) return null;

  const minor = `${whole}${fraction.padEnd(exponent, "0")}`;
  const value = Number(minor);
  return Number.isSafeInteger(value) ? value : null;
}

export function cartTotal(
  items: readonly PricedCartItem[],
  priceOf: (productId: string) => CartProductPrice | null | undefined,
  currency: string,
): CartTotal {
  const normalized = currency.toUpperCase();
  const exponent = currencyExponent(normalized);
  let totalMinor = 0;
  const unpriced: string[] = [];

  for (const item of items) {
    const product = priceOf(item.productId);
    const price = product?.price;
    if (price === null || price === undefined || price === "") {
      unpriced.push(item.productId);
      continue;
    }

    const unitMinor = toMinorUnits(price, normalized);
    if (unitMinor === null) {
      // A price that cannot be represented exactly is not silently rounded into the total.
      unpriced.push(item.productId);
      continue;
    }

    totalMinor += unitMinor * item.quantity;
  }

  return {
    totalMinor,
    total: totalMinor / 10 ** exponent,
    unpriced,
  };
}
