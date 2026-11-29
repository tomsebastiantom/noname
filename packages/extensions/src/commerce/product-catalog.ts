/**
 * Product facts cached for rendering (title, price, image) — a browser-lifetime cache.
 *
 * It was an unbounded Map: a long-lived tab that browses a large catalogue grew it without limit. It is now a
 * bounded LRU (500 entries): a hit refreshes recency, a new key evicts the least recently used one. Sizing it
 * is a trade between memory and re-fetching, not correctness.
 */
const MAX_CACHED_PRODUCTS = 500;

const products = new Map<
  string,
  { title: string; price: number; currency?: string; image?: string | null }
>();

export function cacheProduct(product: {
  productId: string;
  title: string;
  price: number;
  currency?: string;
  image?: string | null;
}): void {
  // Re-insert so the entry becomes the most recently used one.
  products.delete(product.productId);
  products.set(product.productId, product);
  while (products.size > MAX_CACHED_PRODUCTS) {
    const oldest = products.keys().next().value;
    if (oldest === undefined) break;
    products.delete(oldest);
  }
}

export function getCachedProduct(productId: string) {
  const entry = products.get(productId);
  if (entry === undefined) return undefined;
  // Touch: reading a product keeps it resident.
  products.delete(productId);
  products.set(productId, entry);
  return entry;
}

/** Test seam: the cache is module-scope by design (one per tab). */
export function clearProductCache(): void {
  products.clear();
}

export function cachedProductCount(): number {
  return products.size;
}

export function formatProductPrice(price: number, currency: string, locale?: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay: "code",
  }).format(price);
}

export function formatMinorAmount(
  amountMinor: number,
  currency: string,
  exponent?: number,
  locale?: string,
): string {
  if (!Number.isSafeInteger(amountMinor)) return "—";
  const minorUnitExponent =
    exponent ??
    new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits ??
    2;
  if (!Number.isInteger(minorUnitExponent) || minorUnitExponent < 0 || minorUnitExponent > 3) {
    return "—";
  }
  return formatProductPrice(amountMinor / 10 ** minorUnitExponent, currency, locale);
}
